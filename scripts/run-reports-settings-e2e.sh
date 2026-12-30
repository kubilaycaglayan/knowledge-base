#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

project="knowledge-base-reports-settings-e2e-${BASHPID:-$$}-$(date +%s%N)"
password="Reports-settings-e2e-$(date +%s%N)"
email="reports-settings-e2e-$(date +%s%N)@example.com"
port="${REPORTS_SETTINGS_E2E_PROXY_PORT:-27181}"
compose=(docker compose -p "$project" -f compose/docker-compose.yml -f compose/docker-compose.smoke.yml)
cleanup() { "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT

export COMPOSE_PROJECT_NAME="$project"
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-$password}"
export REPORTS_SETTINGS_E2E_DB_NAME="${POSTGRES_DB:-know}"
export REPORTS_SETTINGS_E2E_DB_USER="${POSTGRES_USER:-know}"
export JWT_SECRET="${JWT_SECRET:-reports-settings-e2e-jwt-secret-$(date +%s%N)}"
export PROXY_HTTP_PORT="$port"
"${compose[@]}" up -d --build db api web proxy >/dev/null
for attempt in {1..90}; do
  api_status="$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 2 --max-time 5 "http://localhost:${port}/api/v1/auth/me" 2>/dev/null || true)"
  if [[ "$api_status" == "401" ]] && curl -fsS --connect-timeout 2 --max-time 5 "http://localhost:${port}/" | grep -q 'id="app"'; then break; fi
  if [[ "$attempt" == 90 ]]; then echo "Reports/Settings E2E stack did not become ready (last API status: ${api_status:-none})" >&2; exit 1; fi
  sleep 2
done

if [[ -n "${OTOTEST_TEST_NAME_PATTERN:-}" ]]; then
  (
    cd frontend
    REPORTS_SETTINGS_E2E_BASE_URL="http://localhost:${port}" \
    REPORTS_SETTINGS_E2E_EMAIL="$email" \
    REPORTS_SETTINGS_E2E_PASSWORD="$password" \
    OTOTEST_THEME_SCREENSHOT_DIR="${OTOTEST_THEME_SCREENSHOT_DIR:-}" \
      node --test --test-concurrency=1 --test-name-pattern="$OTOTEST_TEST_NAME_PATTERN" \
      scripts/reports-settings.real-stack.acceptance.test.mjs
  )
else
  REPORTS_SETTINGS_E2E_BASE_URL="http://localhost:${port}" REPORTS_SETTINGS_E2E_EMAIL="$email" REPORTS_SETTINGS_E2E_PASSWORD="$password" OTOTEST_THEME_SCREENSHOT_DIR="${OTOTEST_THEME_SCREENSHOT_DIR:-}" \
    npm run test:reports-settings:e2e --prefix frontend
fi
