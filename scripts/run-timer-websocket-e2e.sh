#!/usr/bin/env bash
set -euo pipefail

# Disposable real-stack timer WebSocket acceptance runner. The browser reaches
# the app through the production proxy config (deployment/Caddyfile.cloudflare),
# so a proxy that stops routing /ws/* to the API fails here before deployment.
# It never targets the persistent development project and removes only this
# generated Compose project's containers and volumes on exit.
cd "$(dirname "${BASH_SOURCE[0]}")/.."
project="knowledge-base-timer-ws-smoke-${BASHPID:-$$}-$(date +%s%N)"
commit="$(git rev-parse HEAD)"
# Uncommon, unassigned host port, distinct from the smoke (26080/26090) and
# board E2E (26180) stacks so they can run at the same time.
port="${TIMER_E2E_PROXY_PORT:-26290}"
cors_origin="${CORS_ORIGINS:-http://localhost:5177}"
artifact_dir="${TIMER_E2E_ARTIFACT_DIR:-$PWD/harden-tests/local-artifacts/timer-ws-$(date +%s%N)}"
compose=(docker compose -p "$project" -f compose/docker-compose.yml -f compose/docker-compose.smoke.yml)
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  export SMOKE_BUILD_CACHE_SCOPE=timer-e2e
  compose+=(-f compose/docker-compose.smoke-gha-cache.yml)
fi
cleanup() {
  local exit_status=$?
  trap - EXIT
  if (( exit_status != 0 )); then
    mkdir -p "$artifact_dir"
    printf 'Runner exit status: %s\nCompose project: %s\nCommit: %s\n' "$exit_status" "$project" "$commit" > "$artifact_dir/runner-failure.txt"
    "${compose[@]}" ps --all > "$artifact_dir/compose-ps.txt" 2>&1 || true
    "${compose[@]}" logs --no-color > "$artifact_dir/stack.log" 2>&1 || true
  fi
  "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  exit "$exit_status"
}
trap cleanup EXIT

export COMPOSE_PROJECT_NAME="$project"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-Timer-e2e-$(date +%s%N)}"
export JWT_SECRET="${JWT_SECRET:-timer-e2e-jwt-secret-$(date +%s%N)}"
export PROXY_CLOUDFLARE_PORT="$port"
runner_started_ms="$(date +%s%3N)"
phase_started_ms="$runner_started_ms"
"${compose[@]}" up -d --build db api web proxy-cloudflare >/dev/null
build_start_ms="$(( $(date +%s%3N) - phase_started_ms ))"
phase_started_ms="$(date +%s%3N)"
for attempt in {1..720}; do
  api_status="$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 "http://localhost:${port}/api/v1/auth/me" || true)"
  if [[ "$api_status" == "401" ]] && curl -fsS --connect-timeout 2 --max-time 5 "http://localhost:${port}/" | grep -q 'id="app"'; then
    break
  fi
  if [[ "$attempt" == 720 ]]; then
    echo "Timer WebSocket E2E stack did not become ready (last API status: ${api_status:-none})" >&2
    exit 1
  fi
  sleep 0.25
done
readiness_ms="$(( $(date +%s%3N) - phase_started_ms ))"
phase_started_ms="$(date +%s%3N)"

mcp_status="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' \
  --connect-timeout 2 --max-time 5 \
  --request POST "http://localhost:${port}/mcp" \
  --header 'Content-Type: application/json' \
  --header 'Accept: application/json, text/event-stream' \
  --data-binary '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"proxy-smoke-test","version":"1.0"}}}')"
if [[ "$mcp_status" != "401" ]]; then
  echo "MCP route did not reach the authenticated API through the Cloudflare proxy (HTTP ${mcp_status})." >&2
  exit 1
fi
echo 'MCP route reaches the API and requires its bearer token.'

AUTH_RATE_LIMIT_JWT_SECRET="$JWT_SECRET" AUTH_RATE_LIMIT_CORS_ORIGIN="${cors_origin%%,*}" node scripts/check-auth-rate-limit-proxy.mjs "http://localhost:${port}"
AUTH_RATE_LIMIT_E2E_BASE_URL="http://localhost:${port}" BROWSER_ENGINE=chromium BROWSER_PROFILE=desktop npm run test:auth:rate-limit:e2e --prefix frontend
AUTH_RATE_LIMIT_E2E_BASE_URL="http://localhost:${port}" BROWSER_ENGINE=chromium BROWSER_PROFILE=iphone npm run test:auth:rate-limit:e2e --prefix frontend
node scripts/check-timer-websocket.mjs "http://localhost:${port}" --round-trip
mkdir -p "$artifact_dir"
printf 'Commit: %s\nBrowser engine: %s\nBrowser profile: %s\n' "$commit" "${BROWSER_ENGINE:-chromium}" "${BROWSER_PROFILE:-default}" > "$artifact_dir/run-metadata.txt"
test_log="$(mktemp)"
set +e
TIMER_E2E_BASE_URL="http://localhost:${port}" TIMER_E2E_ARTIFACT_DIR="$artifact_dir" npm run test:timer:e2e --prefix frontend > "$test_log" 2>&1
test_status=$?
set -e
cat "$test_log"
if [[ "$test_status" != 0 ]]; then
  mv "$test_log" "$artifact_dir/command.log"
  "${compose[@]}" logs --no-color > "$artifact_dir/stack.log" 2>&1 || true
  exit "$test_status"
fi
rm -f "$test_log"
acceptance_ms="$(( $(date +%s%3N) - phase_started_ms ))"
printf 'E2E timing (ms): build+startup=%s readiness=%s acceptance=%s total=%s\n' \
  "$build_start_ms" "$readiness_ms" "$acceptance_ms" "$(( $(date +%s%3N) - runner_started_ms ))"
