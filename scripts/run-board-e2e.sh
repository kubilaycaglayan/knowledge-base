#!/usr/bin/env bash
set -euo pipefail

# Disposable real-stack board acceptance runner. It never targets the
# persistent development project and removes only this generated Compose
# project's containers and volumes on exit.
project="knowledge-base-board-smoke-${BASHPID:-$$}-$(date +%s%N)"
password="Board-e2e-$(date +%s%N)"
email="board-e2e-$(date +%s%N)@example.com"
# Uncommon, unassigned host port, distinct from the smoke stack's 26080 so both
# disposable stacks can run at the same time without colliding.
port="${BOARD_E2E_PROXY_PORT:-26180}"
compose=(docker compose -p "$project" -f compose/docker-compose.yml -f compose/docker-compose.smoke.yml)
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  export SMOKE_BUILD_CACHE_SCOPE=board-e2e
  compose+=(-f compose/docker-compose.smoke-gha-cache.yml)
fi
cleanup() { "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT

export COMPOSE_PROJECT_NAME="$project"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-$password}"
export JWT_SECRET="${JWT_SECRET:-board-e2e-jwt-secret-$(date +%s%N)}"
export PROXY_HTTP_PORT="$port"
runner_started_ms="$(date +%s%3N)"
phase_started_ms="$runner_started_ms"
"${compose[@]}" up -d --build db api web proxy >/dev/null
build_start_ms="$(( $(date +%s%3N) - phase_started_ms ))"
phase_started_ms="$(date +%s%3N)"
for attempt in {1..480}; do
  if curl -fsS --connect-timeout 2 --max-time 5 "http://localhost:${port}/" | grep -q 'id="app"'; then
    break
  fi
  if [[ "$attempt" == 480 ]]; then
    echo "Board E2E stack did not become ready" >&2
    exit 1
  fi
  sleep 0.25
done
for attempt in {1..480}; do
  api_status="$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 "http://localhost:${port}/api/v1/auth/me" || true)"
  if [[ "$api_status" == "401" || "$api_status" == "405" ]]; then
    break
  fi
  if [[ "$attempt" == 480 ]]; then
    echo "Board E2E API did not become ready (last status: ${api_status:-none})" >&2
    exit 1
  fi
  sleep 0.25
done
readiness_ms="$(( $(date +%s%3N) - phase_started_ms ))"
phase_started_ms="$(date +%s%3N)"

if [[ -n "${BOARD_E2E_ARTIFACT_DIR:-}" ]]; then
  mkdir -p "$BOARD_E2E_ARTIFACT_DIR"
  {
    printf 'Commit: '
    git rev-parse HEAD
    printf 'Images: '
    docker image inspect knowledge-base-api:test-only knowledge-base-web:test-only --format '{{.RepoTags}} {{.Id}}'
    printf 'Database: '
    "${compose[@]}" exec -T db pg_config --version
  } > "$BOARD_E2E_ARTIFACT_DIR/run-metadata.txt"
  set +e
  BOARD_E2E_BASE_URL="http://localhost:${port}" BOARD_E2E_EMAIL="$email" BOARD_E2E_PASSWORD="$password" \
    npm run test:board:e2e --prefix frontend 2>&1 | tee "$BOARD_E2E_ARTIFACT_DIR/command.log"
  test_status=${PIPESTATUS[0]}
  set -e
  if [[ "$test_status" != 0 ]]; then
    "${compose[@]}" logs --no-color > "$BOARD_E2E_ARTIFACT_DIR/stack.log" 2>&1 || true
    exit "$test_status"
  fi
else
  BOARD_E2E_BASE_URL="http://localhost:${port}" BOARD_E2E_EMAIL="$email" BOARD_E2E_PASSWORD="$password" \
    npm run test:board:e2e --prefix frontend
fi
acceptance_ms="$(( $(date +%s%3N) - phase_started_ms ))"
printf 'E2E timing (ms): build+startup=%s readiness=%s acceptance=%s total=%s\n' \
  "$build_start_ms" "$readiness_ms" "$acceptance_ms" "$(( $(date +%s%3N) - runner_started_ms ))"
