#!/usr/bin/env bash
set -Eeuo pipefail
# Many checks are silent (grep -q, [[ … ]]); name the one that failed so a
# failure is never just a bare non-zero exit.
trap 'echo "Smoke test failed at line ${LINENO}: ${BASH_COMMAND}" >&2' ERR

: "${JWT_SECRET:?Set JWT_SECRET to a random value before running smoke tests}"
: "${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD to the password used by the database volume}"
if (( ${#JWT_SECRET} < 32 )); then
  echo "JWT_SECRET must be at least 32 characters" >&2
  exit 1
fi
grep -Fq 'codex mcp add knowledge-base' docs/mcp.md
grep -Fq '[mcp_servers."knowledge-base"]' docs/mcp.md
grep -Fq 'Default MCP server name: knowledge-base' codex-plugin/README.md
if [[ -z "${COMPOSE_PROJECT_NAME:-}" ]]; then
  smoke_pid="${BASHPID:-$$}"
  export COMPOSE_PROJECT_NAME="knowledge-base-smoke-${smoke_pid}-$(date +%s%N)"
elif [[ "$COMPOSE_PROJECT_NAME" != *smoke* ]]; then
  echo "COMPOSE_PROJECT_NAME must contain 'smoke' so cleanup cannot target a persistent stack" >&2
  exit 1
fi
: "${DB_DEV_PORT:=26432}"
: "${API_DEV_PORT:=26081}"
export DB_DEV_PORT API_DEV_PORT
export OPENAI_OAUTH_ENABLED=true
export OPENAI_OAUTH_ISSUER=http://api:8080
export OPENAI_OAUTH_CLIENT_ID=knowledge-base-openai-smoke
export OPENAI_OAUTH_CLIENT_SECRET=local-smoke-openai-client-secret-not-for-production
export OPENAI_OAUTH_REDIRECT_URIS=https://chatgpt.com/connector_platform_oauth_redirect
export OPENAI_DOMAIN_CHALLENGE=knowledge-base-openai-smoke-challenge
export SESSION_COOKIE_SECURE=true
if [[ "${SMOKE_FULL_STACK:-0}" == "1" ]]; then
  : "${PROXY_DEV_PORT:=26000}"
  : "${PROXY_HTTP_PORT:=26080}"
  : "${PROXY_HTTPS_PORT:=26443}"
  : "${PROXY_CLOUDFLARE_PORT:=26090}"
  export PROXY_DEV_PORT PROXY_HTTP_PORT PROXY_HTTPS_PORT PROXY_CLOUDFLARE_PORT
fi

compose_files=(-f compose/docker-compose.yml -f compose/docker-compose.smoke.yml)
if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
  export SMOKE_BUILD_CACHE_SCOPE=smoke
  compose_files+=(-f compose/docker-compose.smoke-gha-cache.yml)
elif [[ -n "${SMOKE_BUILD_CACHE_DIR:-}" ]]; then
  SMOKE_BUILD_CACHE_DIR="$(realpath -m "$SMOKE_BUILD_CACHE_DIR")"
  export SMOKE_BUILD_CACHE_DIR
  compose_files+=(-f compose/docker-compose.smoke-local-cache.yml)
  [[ -f "$SMOKE_BUILD_CACHE_DIR/api/index.json" ]] && compose_files+=(-f compose/docker-compose.smoke-local-api-cache-from.yml)
  [[ -f "$SMOKE_BUILD_CACHE_DIR/web/index.json" ]] && compose_files+=(-f compose/docker-compose.smoke-local-web-cache-from.yml)
fi
compose() { docker compose "${compose_files[@]}" "$@"; }

backup_dir=""
restore_db=""
migration_db=""
buildx_builder=""
cleanup() {
  if [[ -n "$restore_db" ]]; then
    compose exec -T db dropdb --if-exists -U "${POSTGRES_USER:-know}" "$restore_db" >/dev/null 2>&1 || true
  fi
  if [[ -n "$migration_db" ]]; then
    compose exec -T db dropdb --if-exists -U "${POSTGRES_USER:-know}" "$migration_db" >/dev/null 2>&1 || true
  fi
  # The project name is generated or explicitly smoke-scoped above. Remove
  # only its Compose-managed volumes; external volumes are never removed.
  # SMOKE_KEEP_STACK=1 leaves the running stack for the caller to test further
  # and remove (scripts/test-run-all.sh does both).
  if [[ "${SMOKE_KEEP_STACK:-0}" != "1" ]]; then
    compose down --volumes --remove-orphans --rmi local >/dev/null 2>&1 || true
  fi
  if [[ -n "$buildx_builder" ]]; then
    # Temporary smoke builders must not leave their intermediate BuildKit
    # records in the Docker engine after the test stack is removed.
    docker buildx prune --builder "$buildx_builder" --all --force >/dev/null 2>&1 || true
    docker buildx rm --force "$buildx_builder" >/dev/null 2>&1 || true
  fi
  if [[ -n "$backup_dir" && -d "$backup_dir" ]]; then
    rm -rf "$backup_dir"
  fi
}
trap cleanup EXIT

services=(db api)
content_json=(--header='Content-Type: application/json')
if [[ "${SMOKE_FULL_STACK:-0}" == "1" ]]; then
  services+=(web proxy proxy-cloudflare)
fi
if [[ "${SMOKE_SKIP_BUILD:-0}" == "1" ]]; then
  # The caller (scripts/test-run-all.sh) already built the test-only images
  # from this tree; reuse them instead of rebuilding in a temporary builder.
  for image in knowledge-base-api:test-only knowledge-base-web:test-only; do
    if ! docker image inspect "$image" >/dev/null 2>&1; then
      echo "SMOKE_SKIP_BUILD=1 needs the prebuilt image $image" >&2
      exit 1
    fi
  done
  smoke_started_ms="$(date +%s%3N)"
  phase_started_ms="$smoke_started_ms"
  compose up -d "${services[@]}" --no-build >/dev/null
else
  smoke_pid="${BASHPID:-$$}"
  buildx_builder="knowledge-base-smoke-${COMPOSE_PROJECT_NAME:-knowledge-base}-${smoke_pid}-$(date +%s%N)"
  if ! docker buildx create --name "$buildx_builder" --driver docker-container --driver-opt network=host >/dev/null 2>&1; then
    echo "Smoke tests require Docker Buildx so their build cache can be cleaned safely" >&2
    exit 1
  fi
  export BUILDX_BUILDER="$buildx_builder"
  smoke_started_ms="$(date +%s%3N)"
  phase_started_ms="$smoke_started_ms"
  compose up -d "${services[@]}" --build >/dev/null
fi
image_startup_ms="$(( $(date +%s%3N) - phase_started_ms ))"
phase_started_ms="$(date +%s%3N)"
# A fresh disposable database applies all Flyway migrations before the
# actuator endpoint becomes healthy; allow that cold-start path to complete.
for attempt in {1..1440}; do
  if compose exec -T api wget -qO- http://localhost:8080/actuator/health | grep -q '"status":"UP"'; then
    break
  fi
  sleep 0.25
done
readiness_ms="$(( $(date +%s%3N) - phase_started_ms ))"
phase_started_ms="$(date +%s%3N)"
compose exec -T api wget -qO- http://localhost:8080/v3/api-docs | node scripts/check-ototest-source-drift.mjs --openapi-stdin
allowed_cors="$(
  compose exec -T api wget -S -O /dev/null \
    --method=OPTIONS \
    --header='Origin: http://localhost:5177' \
    --header='Access-Control-Request-Method: GET' \
    http://localhost:8080/api/v1/paths 2>&1 || true
)"
printf '%s' "$allowed_cors" | grep -qi 'access-control-allow-origin: http://localhost:5177'
blocked_cors="$(
  compose exec -T api wget -S -O /dev/null \
    --method=OPTIONS \
    --header='Origin: https://untrusted.example' \
    --header='Access-Control-Request-Method: GET' \
    http://localhost:8080/api/v1/paths 2>&1 || true
)"
if printf '%s' "$blocked_cors" | grep -qi 'access-control-allow-origin:'; then
  echo "untrusted CORS origin was allowed" >&2
  exit 1
fi

migration_db="migration_check_$(date +%s%N)"
compose exec -T db createdb -U "${POSTGRES_USER:-know}" "$migration_db"
{
  for migration in backend/src/main/resources/db/migration/V{1..9}__*.sql; do cat "$migration"; done
  cat <<'SQL'
insert into app_user (id, email, password_hash, display_name)
values ('00000000-0000-4000-8000-000000000001', 'legacy-import@example.com', 'hash', 'Legacy');
insert into path (id, user_id, name)
values ('00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000001', 'Legacy path');
insert into time_entry (id, user_id, path_id, started_at, ended_at, duration_seconds, description, source, created_at)
values
  (
    '00000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    '2026-08-25T09:00:00Z',
    '2026-08-25T10:00:00Z',
    3600,
    'Legacy import A',
    'IMPORT',
    '2026-08-25T23:50:41Z'
  ),
  (
    '00000000-0000-4000-8000-000000000004',
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    '2026-08-25T11:00:00Z',
    '2026-08-25T12:00:00Z',
    3600,
    'Legacy import B',
    'IMPORT',
    '2026-08-25T23:52:41Z'
  );
insert into activity (id, user_id, path_id, type, title, detail, occurred_at)
values
  (
    '00000000-0000-4000-8000-000000000005',
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    'TIME_TRACKED',
    'Imported Clockify session',
    'Legacy import A',
    '2026-08-25T09:00:00Z'
  ),
  (
    '00000000-0000-4000-8000-000000000006',
    '00000000-0000-4000-8000-000000000001',
    '00000000-0000-4000-8000-000000000002',
    'TIME_TRACKED',
    'Imported Clockify session',
    'Legacy import B',
    '2026-08-25T11:00:00Z'
  );
SQL
  cat backend/src/main/resources/db/migration/V10__backfill_clockify_import_batches.sql
  for migration in backend/src/main/resources/db/migration/V{11..16}__*.sql; do cat "$migration"; done
} | compose exec -T db psql -v ON_ERROR_STOP=1 -U "${POSTGRES_USER:-know}" -d "$migration_db" >/dev/null
legacy_batch_count="$(
  compose exec -T db psql -At -U "${POSTGRES_USER:-know}" -d "$migration_db" \
    -c "select count(*) from import_batch where user_id='00000000-0000-4000-8000-000000000001';"
)"
[[ "$legacy_batch_count" == "2" ]]
legacy_entry_count="$(
  compose exec -T db psql -At -U "${POSTGRES_USER:-know}" -d "$migration_db" \
    -c "select count(*) from time_entry where source='IMPORT' and import_batch_id is not null;"
)"
[[ "$legacy_entry_count" == "2" ]]
legacy_activity_count="$(
  compose exec -T db psql -At -U "${POSTGRES_USER:-know}" -d "$migration_db" \
    -c "select count(*) from item_event where title='Imported Clockify session' and import_batch_id is not null;"
)"
[[ "$legacy_activity_count" == "2" ]]
[[ "$(compose exec -T db psql -At -U "${POSTGRES_USER:-know}" -d "$migration_db" -c "select to_regclass('public.activity');")" == "" ]]

if [[ "${SMOKE_FULL_STACK:-0}" == "1" ]]; then
  for attempt in {1..240}; do
    if curl -kfsS --connect-timeout 2 --max-time 5 "https://localhost:${PROXY_HTTPS_PORT}"/ | grep 'id="app"' >/dev/null; then
      break
    fi
    if [[ "$attempt" == 240 ]]; then
      echo "web proxy did not become ready" >&2
      exit 1
    fi
    sleep 0.25
  done
  proxy_headers="$(curl -kfsSI --connect-timeout 2 --max-time 5 "https://localhost:${PROXY_HTTPS_PORT}"/)"
  printf '%s' "$proxy_headers" | grep -qi '^x-content-type-options: nosniff'
  printf '%s' "$proxy_headers" | grep -qi '^x-frame-options: DENY'
  printf '%s' "$proxy_headers" | grep -qi '^content-security-policy:'
  printf '%s' "$proxy_headers" | grep -qi '^permissions-policy:'
  proxy_challenge="$(curl -kfsS --connect-timeout 2 --max-time 5 "https://localhost:${PROXY_HTTPS_PORT}/.well-known/openai-apps-challenge")"
  [[ "$proxy_challenge" == "$OPENAI_DOMAIN_CHALLENGE" ]]
  curl -kfsS --connect-timeout 2 --max-time 5 "https://localhost:${PROXY_HTTPS_PORT}/connect/openai/login" \
    | grep '<h1>Sign in</h1>' >/dev/null
  proxy_login_headers="$(curl -kfsS -D - -o /dev/null --connect-timeout 2 --max-time 5 \
    "https://localhost:${PROXY_HTTPS_PORT}/connect/openai/login")"
  printf '%s' "$proxy_login_headers" | grep -Eqi '^set-cookie: SESSION=.*; secure'
  printf '%s' "$proxy_login_headers" | grep -Eqi '^set-cookie: SESSION=.*; httponly'
  printf '%s' "$proxy_login_headers" | grep -Eqi '^set-cookie: SESSION=.*; samesite=lax'
  proxy_authorize_status="$(curl -ksS --connect-timeout 2 --max-time 5 -o /dev/null -w '%{http_code}' "https://localhost:${PROXY_HTTPS_PORT}/oauth2/authorize")"
  [[ "$proxy_authorize_status" == "400" ]]
  proxy_oauth_redirect="$(curl -ksS --connect-timeout 2 --max-time 5 -o /dev/null -w '%{redirect_url}' --get \
    "https://localhost:${PROXY_HTTPS_PORT}/oauth2/authorize" \
    --data-urlencode 'response_type=code' \
    --data-urlencode "client_id=${OPENAI_OAUTH_CLIENT_ID}" \
    --data-urlencode "redirect_uri=${OPENAI_OAUTH_REDIRECT_URIS}" \
    --data-urlencode "resource=${OPENAI_OAUTH_ISSUER}/mcp" \
    --data-urlencode 'scope=kb:notes:read' \
    --data-urlencode 'state=https-redirect-smoke' \
    --data-urlencode 'code_challenge=abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG' \
    --data-urlencode 'code_challenge_method=S256')"
  [[ "$proxy_oauth_redirect" == "https://localhost:${PROXY_HTTPS_PORT}/connect/openai/login" ]]
  # The theme bootstrap must be served as JavaScript through the deployed proxy.
  curl -kfsS --connect-timeout 2 --max-time 5 "https://localhost:${PROXY_HTTPS_PORT}/theme.js" \
    | grep 'knowledge-base-theme' >/dev/null
  curl -kfsSI -X OPTIONS \
    -H 'Origin: http://localhost:5177' \
    -H 'Access-Control-Request-Method: GET' \
    "https://localhost:${PROXY_HTTPS_PORT}"/api/v1/paths \
    | grep -i '^access-control-allow-origin: http://localhost:5177' >/dev/null
  if curl -kfsSI -X OPTIONS \
    -H 'Origin: https://untrusted.example' \
    -H 'Access-Control-Request-Method: GET' \
    "https://localhost:${PROXY_HTTPS_PORT}"/api/v1/paths \
    | grep -i '^access-control-allow-origin:' >/dev/null; then
    echo "untrusted CORS origin was allowed" >&2
    exit 1
  fi
  proxy_email="proxy-$(date +%s%N)@example.com"
  curl -kfsSL -H 'Content-Type: application/json' \
    --data "{\"email\":\"$proxy_email\",\"password\":\"correct-horse-battery\"}" \
    "https://localhost:${PROXY_HTTPS_PORT}/api/v1/auth/register" \
    | grep '"token"' >/dev/null
  # Verify the production Cloudflare origin proxy routes the OpenAI OAuth
  # endpoints to the API instead of falling through to the web application's
  # SPA response. Cloudflare terminates public TLS before this origin.
  cloudflare_proxy="http://localhost:${PROXY_CLOUDFLARE_PORT}"
  cloudflare_challenge="$(curl -fsS --connect-timeout 2 --max-time 5 \
    "${cloudflare_proxy}/.well-known/openai-apps-challenge")"
  [[ "$cloudflare_challenge" == "$OPENAI_DOMAIN_CHALLENGE" ]]
  curl -fsS --connect-timeout 2 --max-time 5 \
    "${cloudflare_proxy}/.well-known/oauth-authorization-server" | grep 'http://api:8080' >/dev/null
  curl -fsS --connect-timeout 2 --max-time 5 \
    "${cloudflare_proxy}/.well-known/oauth-protected-resource" | grep 'authorization_servers' >/dev/null
  curl -fsS --connect-timeout 2 --max-time 5 \
    "${cloudflare_proxy}/.well-known/oauth-protected-resource/mcp" | grep 'authorization_servers' >/dev/null
  curl -fsS --connect-timeout 2 --max-time 5 \
    "${cloudflare_proxy}/connect/openai/login" | grep '<h1>Sign in</h1>' >/dev/null
  cloudflare_authorize_status="$(curl -sS --connect-timeout 2 --max-time 5 -o /dev/null -w '%{http_code}' \
    "${cloudflare_proxy}/oauth2/authorize")"
  [[ "$cloudflare_authorize_status" == "400" ]]
  cloudflare_mcp_payload='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"smoke","version":"1"}}}'
  cloudflare_mcp_status="$(curl -sS --connect-timeout 2 --max-time 5 -o /dev/null -w '%{http_code}' \
    -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
    --data "$cloudflare_mcp_payload" "${cloudflare_proxy}/mcp")"
  [[ "$cloudflare_mcp_status" == "401" ]]
  curl -sS --connect-timeout 2 --max-time 5 -D - -o /dev/null \
    -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
    --data "$cloudflare_mcp_payload" "${cloudflare_proxy}/mcp" \
    | grep -Ei '^www-authenticate: Bearer resource_metadata="http://api:8080/\.well-known/oauth-protected-resource"' >/dev/null
  # The timer WebSocket must reach the API through both the local proxy and
  # the production (Cloudflare) proxy config: a proxy that serves the web app
  # for /ws/* instead leaves every client polling /timers/current.
  for proxy_port in "$PROXY_HTTP_PORT" "$PROXY_CLOUDFLARE_PORT"; do
    for attempt in {1..240}; do
      if curl -fsS --connect-timeout 2 --max-time 5 "http://localhost:${proxy_port}/" | grep 'id="app"' >/dev/null; then
        break
      fi
      if [[ "$attempt" == 240 ]]; then
        echo "proxy on port ${proxy_port} did not become ready" >&2
        exit 1
      fi
      sleep 0.25
    done
    node scripts/check-timer-websocket.mjs "http://localhost:${proxy_port}" --round-trip
  done
fi

api() { compose exec -T api wget -qO- "$@"; }
email="smoke-$(date +%s%N)@example.com"
auth="$(api "${content_json[@]}" --post-data="{\"email\":\"$email\",\"password\":\"correct-horse-battery\"}" http://localhost:8080/api/v1/auth/register)"
token="$(printf '%s' "$auth" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
[[ -n "$token" ]]
header=(--header="Authorization: Bearer $token")
mcp_created="$(api "${header[@]}" "${content_json[@]}" --post-data='{"name":"Smoke MCP","categories":["notes","reports"],"expiry":"one_week"}' http://localhost:8080/api/v1/mcp-tokens)"
mcp_secret="$(printf '%s' "$mcp_created" | sed -n 's/.*"secret":"\([^"]*\)".*/\1/p')"
[[ -n "$mcp_secret" ]]
mcp_header=(--header="Authorization: Bearer $mcp_secret")
if api "${mcp_header[@]}" http://localhost:8080/api/v1/notes >/dev/null; then
  echo "MCP token was accepted by a REST endpoint" >&2
  exit 1
fi
mcp_tools="$(api "${mcp_header[@]}" "${content_json[@]}" --post-data='{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' http://localhost:8080/mcp)"
[[ "$mcp_tools" == *'notes_list'* && "$mcp_tools" == *'note_get'* && "$mcp_tools" == *'report_read'* && "$mcp_tools" != *'logs_list'* ]]
if [[ "${SMOKE_FULL_STACK:-0}" == "1" ]]; then
  curl -kfsS --connect-timeout 2 --max-time 5 -H "Authorization: Bearer $mcp_secret" \
    -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' \
    "https://localhost:${PROXY_HTTPS_PORT}/mcp" | grep 'notes_list' >/dev/null
fi

# A deployment must accept a token issued by the previous API container.
oauth_signing_kid_before="$(api http://localhost:8080/oauth2/jwks | sed -n 's/.*"kid":"\([^"]*\)".*/\1/p')"
[[ -n "$oauth_signing_kid_before" ]]
compose up -d --no-deps --force-recreate api
for attempt in {1..480}; do
  if api http://localhost:8080/actuator/health 2>/dev/null | grep -q '"status":"UP"'; then
    break
  fi
  if [[ "$attempt" == 480 ]]; then
    echo 'Recreated API did not become healthy' >&2
    exit 1
  fi
  sleep 0.25
done
api "${header[@]}" http://localhost:8080/api/v1/auth/me | grep -Fq "$email"
oauth_signing_kid_after="$(api http://localhost:8080/oauth2/jwks | sed -n 's/.*"kid":"\([^"]*\)".*/\1/p')"
[[ "$oauth_signing_kid_after" == "$oauth_signing_kid_before" ]]
docker run --rm --network "${COMPOSE_PROJECT_NAME}_default" \
  -v "$PWD/scripts:/app/scripts:ro" -w /app/scripts \
  -e OPENAI_OAUTH_ENABLED -e OPENAI_OAUTH_ISSUER -e OPENAI_OAUTH_CLIENT_ID \
  -e OPENAI_OAUTH_CLIENT_SECRET -e OPENAI_OAUTH_REDIRECT_URIS \
  -e OPENAI_DOMAIN_CHALLENGE -e API_DEV_PORT \
  node:22-alpine node openai-oauth.e2e.mjs
oauth_api_logs="$(compose logs api)"
[[ "$oauth_api_logs" == *'OAuth request method=GET path=/.well-known/oauth-authorization-server status=200'* ]]
[[ "$oauth_api_logs" == *'OAuth request method=POST path=/oauth2/token status=200 grantType=refresh_token'* ]]
[[ "$oauth_api_logs" == *'OAuth request method=POST path=/oauth2/revoke status=200 grantType=- tokenTypeHint=refresh_token'* ]]
[[ "$oauth_api_logs" == *'OAuth refresh token replay detected; revoking authorization'* ]]
[[ "$oauth_api_logs" == *'MCP OAuth bearer rejected reason=access_token_invalidated'* ]]
# Servlet error dispatches must not turn a valid session into a 401.
missing_response="$(compose exec -T api wget -S -O /dev/null "${header[@]}" \
  http://localhost:8080/api/v1/session-continuity-missing-route 2>&1 || true)"
printf '%s' "$missing_response" | grep -q 'HTTP/1.1 404'
api "${header[@]}" http://localhost:8080/api/v1/auth/me | grep -Fq "$email"
if [[ "${SMOKE_FULL_STACK:-0}" == "1" ]]; then
  curl -kfsS --retry 15 --retry-connrefused --retry-delay 2 \
    -H "Authorization: Bearer $token" \
    "https://localhost:${PROXY_HTTPS_PORT}/api/v1/auth/me" | grep -F "$email" >/dev/null
fi
api http://localhost:8080/api/v1/auth/google/config | grep -q '"clientId"'
if api "${content_json[@]}" --post-data='{"idToken":"not-a-real-google-token"}' \
  http://localhost:8080/api/v1/auth/google >/dev/null; then
  echo "invalid Google identity token was accepted" >&2
  exit 1
fi
if api "${content_json[@]}" \
  --post-data="{\"email\":\"${email^^}\",\"password\":\"correct-horse-battery\"}" \
  http://localhost:8080/api/v1/auth/register >/dev/null; then
  echo "case-variant email was accepted" >&2
  exit 1
fi

path="$(api "${header[@]}" "${content_json[@]}" --post-data='{"name":"Smoke path"}' http://localhost:8080/api/v1/paths)"
path_id="$(printf '%s' "$path" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
other_path="$(api "${header[@]}" "${content_json[@]}" --post-data='{"name":"Other smoke path"}' http://localhost:8080/api/v1/paths)"
other_path_id="$(printf '%s' "$other_path" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
# A newly pinned path joins the end of the pinned paths.
api "${header[@]}" "${content_json[@]}" --post-data='{"pinned":true}' "http://localhost:8080/api/v1/paths/$other_path_id/pin" >/dev/null
api "${header[@]}" "${content_json[@]}" --post-data='{"pinned":true}' "http://localhost:8080/api/v1/paths/$path_id/pin" >/dev/null
[[ "$(api "${header[@]}" http://localhost:8080/api/v1/paths | grep -o '"name":"[^"]*smoke path"\|"name":"Smoke path"' | head -2 | tr '\n' ' ')" == '"name":"Other smoke path" "name":"Smoke path" ' ]]
# Every path owns a board from birth.
path_boards="$(api "${header[@]}" http://localhost:8080/api/v1/boards)"
if [[ "$path_boards" != *"\"pathId\":\"$path_id\""* ]]; then
  echo "path board was not created for $path_id" >&2
  exit 1
fi
# The All boards view merges tab boards' columns by name; a card placed in a
# column its board lacks creates that column (V49 adds per-user column sorts).
path_board_id="$(printf '%s' "$path_boards" | grep -o "{[^{}]*\"pathId\":\"$path_id\"[^{}]*}" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
[[ -n "$path_board_id" ]]
api "${header[@]}" http://localhost:8080/api/v1/boards/all/columns | grep -q '"name":"Backlog"'
api "${header[@]}" "${content_json[@]}" \
  --post-data='{"columnName":"Smoke review","title":"Smoke all-boards card","priority":"LOW"}' \
  "http://localhost:8080/api/v1/boards/$path_board_id/cards/in-column" | grep -q '"statusCreated":true'
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data='{"name":"Smoke review","cardSort":"PRIORITY_LAST"}' \
  http://localhost:8080/api/v1/boards/all/columns/sort | grep -q '"cardSort":"PRIORITY_LAST"'
api "${header[@]}" "http://localhost:8080/api/v1/boards/all/columns/cards/page?name=Smoke%20review&cursor=-1&limit=20" \
  | grep -q 'Smoke all-boards card'
import_start="$(date -u -d '20 minutes ago' +%Y-%m-%dT%H:%M:%SZ)"
import_end="$(date -u -d '10 minutes ago' +%Y-%m-%dT%H:%M:%SZ)"
clockify_payload="$(
  printf '{"timeentries":[{"_id":"clockify-smoke-1",'
  printf '"description":"Imported smoke session",'
  printf '"projectName":"Imported Clockify path",'
  printf '"timeInterval":{"start":"%s","end":"%s"}}]}' "$import_start" "$import_end"
)"
clockify_import="$(
  api "${header[@]}" "${content_json[@]}" \
    --post-data="$clockify_payload" \
    http://localhost:8080/api/v1/imports/clockify
)"
printf '%s' "$clockify_import" | grep -q '"imported":1'
printf '%s' "$clockify_import" | grep -q '"createdPaths":1'
clockify_batch_id="$(printf '%s' "$clockify_import" | sed -n 's/.*"batchId":"\([^"]*\)".*/\1/p')"
[[ -n "$clockify_batch_id" ]]
api "${header[@]}" http://localhost:8080/api/v1/imports/clockify/batches | grep -q "$clockify_batch_id"
api "${header[@]}" "${content_json[@]}" \
  --post-data="$clockify_payload" \
  http://localhost:8080/api/v1/imports/clockify \
  | grep -q '"skipped":1'
api "${header[@]}" --method=DELETE "http://localhost:8080/api/v1/imports/clockify/batches/$clockify_batch_id" | grep -q '"deletedEntries":1'
if api "${header[@]}" http://localhost:8080/api/v1/time-entries | grep -q 'Imported smoke session'; then
  echo "Clockify import undo did not remove imported time entries" >&2
  exit 1
fi
other_auth="$(api "${content_json[@]}" --post-data="{\"email\":\"other-$email\",\"password\":\"correct-horse-battery\"}" http://localhost:8080/api/v1/auth/register)"
other_token="$(printf '%s' "$other_auth" | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')"
other_header=(--header="Authorization: Bearer $other_token")
owner_mcp_id="$(printf '%s' "$mcp_created" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
[[ -n "$owner_mcp_id" ]]
if api http://localhost:8080/api/v1/mcp-tokens >/dev/null; then
  echo "MCP token management accepted an anonymous request" >&2
  exit 1
fi
other_tokens="$(api "${other_header[@]}" http://localhost:8080/api/v1/mcp-tokens)"
[[ "$other_tokens" != *"$owner_mcp_id"* ]]
api "${other_header[@]}" --method=DELETE "http://localhost:8080/api/v1/mcp-tokens/$owner_mcp_id" >/dev/null
api "${mcp_header[@]}" "${content_json[@]}" --post-data='{"jsonrpc":"2.0","id":7,"method":"tools/list","params":{}}' http://localhost:8080/mcp | grep -q 'notes_list'
if api "${other_header[@]}" "http://localhost:8080/api/v1/paths/$path_id" >/dev/null; then
  echo "cross-user path access was allowed" >&2
  exit 1
fi
note_payload="$(printf '{"pathId":"%s","title":"Smoke note","content":"{\\\"type\\\":\\\"doc\\\",\\\"content\\\":[{\\\"type\\\":\\\"paragraph\\\",\\\"content\\\":[{\\\"type\\\":\\\"text\\\",\\\"text\\\":\\\"Persisted knowledge\\\"}]}]}","contentText":"Persisted knowledge","tags":["Smoke"]}' "$path_id")"
note="$(api "${header[@]}" "${content_json[@]}" --post-data="$note_payload" http://localhost:8080/api/v1/notes)"
note_id="$(printf '%s' "$note" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
[[ -n "$note_id" ]]
other_mcp_created="$(api "${other_header[@]}" "${content_json[@]}" --post-data='{"name":"Other account MCP isolation","categories":["notes"],"expiry":"fifteen_minutes"}' http://localhost:8080/api/v1/mcp-tokens)"
other_mcp_secret="$(printf '%s' "$other_mcp_created" | sed -n 's/.*"secret":"\([^"]*\)".*/\1/p')"
[[ -n "$other_mcp_secret" ]]
other_mcp_header=(--header="Authorization: Bearer $other_mcp_secret")
foreign_note_request="{\"jsonrpc\":\"2.0\",\"id\":6,\"method\":\"tools/call\",\"params\":{\"name\":\"note_get\",\"arguments\":{\"noteId\":\"$note_id\"}}}"
foreign_note_response="$(api "${other_mcp_header[@]}" "${content_json[@]}" --post-data="$foreign_note_request" http://localhost:8080/mcp)"
MCP_RESPONSE="$foreign_note_response" node -e 'const response=JSON.parse(process.env.MCP_RESPONSE); if (!response.error || response.result || JSON.stringify(response).includes("Persisted knowledge")) process.exit(1);'
if api "${header[@]}" "${content_json[@]}" --post-data="$foreign_note_request" http://localhost:8080/mcp >/dev/null; then
  echo "Account JWT was accepted as an MCP credential" >&2
  exit 1
fi
mcp_note="$(api "${mcp_header[@]}" "${content_json[@]}" --post-data='{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"notes_list","arguments":{"page":0,"size":10}}}' http://localhost:8080/mcp)"
MCP_RESPONSE="$mcp_note" node -e 'const result=JSON.parse(process.env.MCP_RESPONSE); const data=JSON.parse(result.result.content[0].text); if (!data.items.some(item=>item.title==="Smoke note" && item.retained===true && item.archived===false) || data.items.some(item=>"content" in item || "contentText" in item)) process.exit(1);'
mcp_note_detail="$(api "${mcp_header[@]}" "${content_json[@]}" --post-data="{\"jsonrpc\":\"2.0\",\"id\":5,\"method\":\"tools/call\",\"params\":{\"name\":\"note_get\",\"arguments\":{\"noteId\":\"$note_id\"}}}" http://localhost:8080/mcp)"
MCP_RESPONSE="$mcp_note_detail" node -e 'const result=JSON.parse(process.env.MCP_RESPONSE); if (result.error) throw new Error(JSON.stringify(result.error)); const data=JSON.parse(result.result.content[0].text); if (data.contentText!=="Persisted knowledge" || "content" in data) process.exit(1);'
mcp_report="$(api "${mcp_header[@]}" "${content_json[@]}" --post-data='{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"report_read","arguments":{"startDate":"2024-01-01","endDate":"2024-03-31"}}}' http://localhost:8080/mcp)"
MCP_RESPONSE="$mcp_report" node -e 'const result=JSON.parse(process.env.MCP_RESPONSE); if (result.error) throw new Error(JSON.stringify(result.error)); const data=JSON.parse(result.result.content[0].text); if (!("totalSeconds" in data) || "days" in data || "sankey" in data) process.exit(1);'
mcp_report_days="$(api "${mcp_header[@]}" "${content_json[@]}" --post-data='{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"report_read","arguments":{"startDate":"2024-01-01","endDate":"2024-03-31","includeDays":true,"daysPage":1,"daysSize":1000}}}' http://localhost:8080/mcp)"
MCP_RESPONSE="$mcp_report_days" node -e 'const result=JSON.parse(process.env.MCP_RESPONSE); if (result.error) throw new Error(JSON.stringify(result.error)); const data=JSON.parse(result.result.content[0].text); if (data.days.length!==31 || data.daysPage!==1 || data.daysPageSize!==31 || data.totalDays!==91 || data.sankey!==undefined) process.exit(1);'
# A label created by tagging a note shows everywhere except the Calendar.
api "${header[@]}" http://localhost:8080/api/v1/labels \
  | grep -o '"name":"Smoke"[^]]*]' \
  | grep -q '"scopes":\["NOTE","TIME_ENTRY","LOG","BOARD"\]'
api "${header[@]}" http://localhost:8080/api/v1/notes?page=0\&size=20\&q=Smoke | grep -q 'Smoke note'
# Each body line carries its own edit time; adding a line keeps the untouched line's time.
first_line_edit="$(api "${header[@]}" "http://localhost:8080/api/v1/notes/$note_id" | sed -n 's/.*"lineEdits":\["\([^"]*\)".*/\1/p')"
[[ -n "$first_line_edit" ]]
line_edits="$(api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data='{"title":"Smoke note","content":"{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"Persisted knowledge\"}]},{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"Second line\"}]}]}","contentText":"Persisted knowledge\nSecond line","tags":["Smoke"]}' \
  "http://localhost:8080/api/v1/notes/$note_id" | grep -o '"lineEdits":\[[^]]*\]')"
[[ "$(printf '%s' "$line_edits" | grep -o '"[^"]*Z"' | wc -l)" -eq 2 ]]
printf '%s' "$line_edits" | grep -q "^\"lineEdits\":\[\"$first_line_edit\","
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data='{"title":"Edited smoke note","content":"{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"Updated knowledge\"}]}]}","contentText":"Updated knowledge","tags":["Smoke"]}' \
  "http://localhost:8080/api/v1/notes/$note_id" \
  | grep -q 'Updated knowledge'
# Exercise PostgreSQL indexes with a full-length, hard-to-compress body.
long_note_text="$(node -e 'const {createHash}=require("node:crypto"); let text="Updated knowledge "; for (let i=0; text.length<20000; i++) text+=createHash("sha256").update(String(i)).digest("hex"); process.stdout.write(text.slice(0,20000));')"
long_note_payload="$(KB_SMOKE_NOTE_BODY="$long_note_text" node -e 'const text=process.env.KB_SMOKE_NOTE_BODY; const content=JSON.stringify({type:"doc",content:[{type:"paragraph",content:[{type:"text",text}]}]}); process.stdout.write(JSON.stringify({title:"Edited smoke note",content,contentText:text,tags:["Smoke"]}));')"
check_long_note() {
  KB_SMOKE_NOTE_BODY="$long_note_text" node -e 'let input=""; process.stdin.setEncoding("utf8"); process.stdin.on("data", chunk => input+=chunk); process.stdin.on("end", () => { if (JSON.parse(input).contentText !== process.env.KB_SMOKE_NOTE_BODY) process.exitCode=1; });'
}
api "${header[@]}" "${content_json[@]}" --method=PUT --body-data="$long_note_payload" \
  "http://localhost:8080/api/v1/notes/$note_id" | check_long_note
api "${header[@]}" "http://localhost:8080/api/v1/notes/$note_id" | check_long_note
unset long_note_text long_note_payload
api "${header[@]}" --method=DELETE "http://localhost:8080/api/v1/notes/$note_id" >/dev/null
api "${header[@]}" --post-data='' "${content_json[@]}" "http://localhost:8080/api/v1/notes/$note_id/restore" >/dev/null
api "${header[@]}" --method=DELETE "http://localhost:8080/api/v1/mcp-tokens/$(printf '%s' "$mcp_created" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')" >/dev/null
if api "${mcp_header[@]}" "${content_json[@]}" --post-data='{"jsonrpc":"2.0","id":3,"method":"tools/list","params":{}}' http://localhost:8080/mcp >/dev/null; then
  echo "revoked MCP token was accepted" >&2
  exit 1
fi
if api "${other_header[@]}" "http://localhost:8080/api/v1/notes/$note_id" >/dev/null; then
  echo "cross-user note access was allowed" >&2
  exit 1
fi
log_time="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
log="$(api "${header[@]}" "${content_json[@]}" --post-data="{\"body\":\"Smoke log\",\"occurredAt\":\"$log_time\"}" http://localhost:8080/api/v1/logs)"
log_id="$(printf '%s' "$log" | sed -n 's/.*"id":"\([^\"]*\)".*/\1/p')"
[[ -n "$log_id" ]]
api "${header[@]}" http://localhost:8080/api/v1/logs | grep -q 'Smoke log'
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"body\":\"Edited smoke log\",\"occurredAt\":\"$log_time\"}" \
  "http://localhost:8080/api/v1/logs/$log_id" | grep -q 'Edited smoke log'
if api "${other_header[@]}" "http://localhost:8080/api/v1/logs/$log_id" >/dev/null; then
  echo "cross-user log access was allowed" >&2
  exit 1
fi
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"pathId\":\"$path_id\",\"labelIds\":[],\"description\":\"Shared tracker draft\"}" \
  http://localhost:8080/api/v1/timers/draft | grep -q 'Shared tracker draft'
api "${header[@]}" http://localhost:8080/api/v1/timers/draft | grep -q 'Shared tracker draft'
if api "${other_header[@]}" http://localhost:8080/api/v1/timers/draft | grep -q 'Shared tracker draft'; then
  echo "cross-user tracker draft access was allowed" >&2
  exit 1
fi
if api "${other_header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"pathId\":\"$path_id\",\"labelIds\":[],\"description\":\"Invalid foreign path\"}" \
  http://localhost:8080/api/v1/timers/draft >/dev/null; then
  echo "cross-user tracker draft path assignment was allowed" >&2
  exit 1
fi
discarded_timer="$(api "${header[@]}" "${content_json[@]}" --post-data='{"labelIds":[],"description":"Discarded quick timer"}' http://localhost:8080/api/v1/timers)"
if api "${header[@]}" http://localhost:8080/api/v1/timers/draft | grep -q 'Shared tracker draft'; then
  echo "starting a timer did not clear the idle draft" >&2
  exit 1
fi
if api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data='{"labelIds":[],"description":"Conflicting idle draft"}' \
  http://localhost:8080/api/v1/timers/draft >/dev/null; then
  echo "idle draft write accepted while timer was running" >&2
  exit 1
fi
discarded_timer_id="$(printf '%s' "$discarded_timer" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
api "${header[@]}" --post-data='' "${content_json[@]}" "http://localhost:8080/api/v1/timers/$discarded_timer_id/stop" >/dev/null
api "${header[@]}" http://localhost:8080/api/v1/timers/draft | grep -q 'Discarded quick timer'
if api "${header[@]}" "http://localhost:8080/api/v1/time-entries?page=0&size=50" | grep -q 'Discarded quick timer'; then
  echo "timer under two seconds was recorded" >&2
  exit 1
fi
running_timer="$(api "${header[@]}" "${content_json[@]}" --post-data="{\"pathId\":\"$path_id\",\"labelIds\":[],\"description\":\"Smoke session\"}" http://localhost:8080/api/v1/timers)"
timer_id="$(printf '%s' "$running_timer" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
timer_start="$(date -u -d '30 seconds ago' +%Y-%m-%dT%H:%M:%SZ)"
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"pathId\":\"$path_id\",\"labelIds\":[],\"startedAt\":\"$timer_start\",\"description\":\"Reconfigured smoke session\"}" \
  "http://localhost:8080/api/v1/timers/$timer_id" \
  | grep -q 'Reconfigured smoke session'
if api "${header[@]}" "${content_json[@]}" \
  --post-data="{\"pathId\":\"$path_id\",\"labelIds\":[],\"description\":\"duplicate smoke timer\"}" \
  http://localhost:8080/api/v1/timers >/dev/null; then
  echo "duplicate timer was allowed" >&2
  exit 1
fi
api "${header[@]}" http://localhost:8080/api/v1/timers/current | grep -q '"running":true'
# Pausing records the running segment; resuming continues the session from its
# total, and finishing ends it while paused.
paused_draft="$(api "${header[@]}" --post-data='' "${content_json[@]}" http://localhost:8080/api/v1/timers/pause)"
printf '%s' "$paused_draft" | grep -q '"pausedSeconds":[1-9]'
printf '%s' "$paused_draft" | grep -q 'Reconfigured smoke session'
if [[ -n "$(api "${header[@]}" http://localhost:8080/api/v1/timers/current)" ]]; then
  echo "paused session is still running" >&2
  exit 1
fi
api "${header[@]}" --post-data='' "${content_json[@]}" http://localhost:8080/api/v1/timers/resume \
  | grep -q '"carriedSeconds":[1-9]'
api "${header[@]}" http://localhost:8080/api/v1/timers/current | grep -q 'Reconfigured smoke session'
api "${header[@]}" --post-data='' "${content_json[@]}" http://localhost:8080/api/v1/timers/pause >/dev/null
api "${header[@]}" --post-data='' "${content_json[@]}" http://localhost:8080/api/v1/timers/finish \
  | grep -q '"pausedSeconds":null'
api "${header[@]}" "${content_json[@]}" \
  --post-data="{\"pathId\":\"$path_id\",\"labelIds\":[],\"description\":\"cancelled smoke timer\"}" \
  http://localhost:8080/api/v1/timers >/dev/null
api "${header[@]}" --post-data='' "${content_json[@]}" http://localhost:8080/api/v1/timers/cancel >/dev/null
if [[ -n "$(api "${header[@]}" http://localhost:8080/api/v1/timers/current)" ]]; then
  echo "timer cancellation failed" >&2
  exit 1
fi
smoke_date="$(date -u +%Y-%m-%d)"
calendar_label="$(api "${header[@]}" "${content_json[@]}" --post-data='{"name":"Smoke leave","color":"#2878D5","scopes":["CALENDAR","TIME_ENTRY"]}' http://localhost:8080/api/v1/labels)"
calendar_label_id="$(printf '%s' "$calendar_label" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
# LABEL-04: duplicate creation must not replace the existing label's scopes/color.
labels_before_duplicate="$(api "${header[@]}" http://localhost:8080/api/v1/labels)"
if api "${header[@]}" "${content_json[@]}" \
  --post-data='{"name":" smoke LEAVE ","color":"#FF0000","scopes":["LOG"]}' \
  http://localhost:8080/api/v1/labels >/dev/null; then
  echo "duplicate label creation was allowed" >&2
  exit 1
fi
[[ "$(api "${header[@]}" http://localhost:8080/api/v1/labels)" == "$labels_before_duplicate" ]]
calendar_day="$(api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"note\":\"Calendar smoke record\",\"labels\":[{\"labelId\":\"$calendar_label_id\",\"portion\":1.0}]}" \
  "http://localhost:8080/api/v1/calendar/days/$smoke_date")"
[[ "$calendar_day" == *'Calendar smoke record'* ]]
api "${header[@]}" "http://localhost:8080/api/v1/calendar/days?startDate=$smoke_date&endDate=$smoke_date" | grep -q 'Smoke leave'
calendar_range_end="$(date -u -d "$smoke_date + 1 day" +%Y-%m-%d)"
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"labels\":[{\"labelId\":\"$calendar_label_id\",\"portion\":0}]}" \
  "http://localhost:8080/api/v1/calendar/days/$smoke_date" | grep -q 'Smoke leave'
no_marker_report="$(api "${header[@]}" "http://localhost:8080/api/v1/reports?startDate=$smoke_date&endDate=$smoke_date")"
[[ "$no_marker_report" != *'Smoke leave'* ]]
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"startDate\":\"$smoke_date\",\"endDate\":\"$calendar_range_end\",\"labels\":[{\"labelId\":\"$calendar_label_id\",\"portion\":1.0}]}" \
  http://localhost:8080/api/v1/calendar/days/range | grep -q "$calendar_range_end"
# A calendar day accepts a label hidden from Calendar without changing its scopes.
hidden_label_id="$(api "${header[@]}" http://localhost:8080/api/v1/labels \
  | grep -o '"id":"[^"]*","name":"Smoke"' | sed -n 's/"id":"\([^"]*\)".*/\1/p')"
[[ -n "$hidden_label_id" ]]
hidden_label_date="$(date -u -d "$smoke_date + 3 days" +%Y-%m-%d)"
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"labels\":[{\"labelId\":\"$hidden_label_id\"}]}" \
  "http://localhost:8080/api/v1/calendar/days/$hidden_label_date" | grep -q "$hidden_label_id"
api "${header[@]}" http://localhost:8080/api/v1/labels \
  | grep -o '"name":"Smoke"[^]]*]' \
  | grep -q '"scopes":\["NOTE","TIME_ENTRY","LOG","BOARD"\]'
# A Calendar label used on a day can still be hidden from Calendar; the day keeps it.
hide_label="$(api "${header[@]}" "${content_json[@]}" --post-data='{"name":"Smoke hide","scopes":["CALENDAR","NOTE"]}' http://localhost:8080/api/v1/labels)"
hide_label_id="$(printf '%s' "$hide_label" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"labels\":[{\"labelId\":\"$hide_label_id\"}]}" \
  "http://localhost:8080/api/v1/calendar/days/$hidden_label_date" | grep -q "$hide_label_id"
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data='{"name":"Smoke hide","scopes":["NOTE"]}' \
  "http://localhost:8080/api/v1/labels/$hide_label_id" | grep -q '"scopes":\["NOTE"\]'
api "${header[@]}" "http://localhost:8080/api/v1/calendar/days?startDate=$hidden_label_date&endDate=$hidden_label_date" \
  | grep -q "$hide_label_id"
manual_start="$(date -u -d '2 hours ago' +%Y-%m-%dT%H:00:00Z)"
manual_end="$(date -u -d '75 minutes ago' +%Y-%m-%dT%H:%M:%SZ)"
manual="$(
  api "${header[@]}" "${content_json[@]}" \
    --post-data="{\"pathId\":\"$path_id\",\"labelIds\":[\"$calendar_label_id\"],\"startedAt\":\"$manual_start\",\"endedAt\":\"$manual_end\",\"description\":\"Editable session\"}" \
    http://localhost:8080/api/v1/time-entries
)"
time_id="$(printf '%s' "$manual" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p')"
# Label history runs its usage queries on PostgreSQL (docs/label-history-acceptance-checklist.md).
label_history="$(api "${header[@]}" "http://localhost:8080/api/v1/labels/$calendar_label_id/history?zone=Europe/Istanbul")"
[[ "$label_history" == *'"sessions":1'* && "$label_history" == *'"calendarDays":2'* && "$label_history" == *'"firstUsedAt":"'* ]]
label_records="$(api "${header[@]}" "http://localhost:8080/api/v1/labels/$calendar_label_id/history/records?kind=sessions&page=0")"
[[ "$label_records" == *"\"id\":\"$time_id\""* && "$label_records" == *'"title":"Editable session"'* && "$label_records" == *'"hasMore":false'* ]]
label_dates="$(api "${header[@]}" "http://localhost:8080/api/v1/labels/$calendar_label_id/history/records?kind=dates&page=0")"
[[ "$label_dates" == *'"items":[{'* && "$label_dates" == *'"hasMore":false'* ]]
edited_start="$(date -u -d '105 minutes ago' +%Y-%m-%dT%H:%M:%SZ)"
edited_end="$(date -u -d '60 minutes ago' +%Y-%m-%dT%H:%M:%SZ)"
api "${header[@]}" "${content_json[@]}" --method=PUT \
  --body-data="{\"pathId\":\"$path_id\",\"labelIds\":[\"$calendar_label_id\"],\"startedAt\":\"$edited_start\",\"endedAt\":\"$edited_end\",\"description\":\"Edited session\"}" \
  "http://localhost:8080/api/v1/time-entries/$time_id" \
  | grep -q '"durationSeconds":2700'
api "${header[@]}" "http://localhost:8080/api/v1/time-entries" | grep -q 'Edited session'
month_start="$(date -u +%Y-%m-01T10:00:00Z)"
month_end="$(date -u -d "$month_start + 10 minutes" +%Y-%m-%dT%H:%M:%SZ)"
api "${header[@]}" "${content_json[@]}" \
  --post-data="{\"pathId\":\"$path_id\",\"labelIds\":[\"$calendar_label_id\"],\"startedAt\":\"$month_start\",\"endedAt\":\"$month_end\",\"description\":\"Earlier current-month session\"}" \
  http://localhost:8080/api/v1/time-entries >/dev/null
summary="$(api "${header[@]}" "http://localhost:8080/api/v1/paths/$path_id/summary")"
printf '%s' "$summary" | grep -q 'Smoke path'
summary_seconds="$(printf '%s' "$summary" | sed -n 's/.*"trackedSeconds":\([0-9]*\).*/\1/p')"
(( summary_seconds >= 2700 ))
paths_order="$(api "${header[@]}" http://localhost:8080/api/v1/paths)"
printf '%s' "$paths_order" | grep -q 'Smoke path'
printf '%s' "$paths_order" | grep -q 'Other smoke path'
# Global search runs on PostgreSQL's pg_trgm here: grouped results, matches
# through a label, near-miss spellings, and parameter validation.
search="$(api "${header[@]}" 'http://localhost:8080/api/v1/search?q=Smoke%20path')"
[[ "$search" == *'"type":"PATH"'* && "$search" == *'"title":"Smoke path"'* && "$search" == *'"fuzzy":false'* ]]
search="$(api "${header[@]}" 'http://localhost:8080/api/v1/search?q=Updated%20knowledge&types=NOTE')"
[[ "$search" == *'"title":"Edited smoke note"'* && "$search" != *'"type":"PATH"'* ]]
search="$(api "${header[@]}" 'http://localhost:8080/api/v1/search?q=leave&types=SESSION')"
[[ "$search" == *'Edited session'* && "$search" == *'"via":"LABEL"'* ]]
search="$(api "${header[@]}" 'http://localhost:8080/api/v1/search?q=sesion&types=SESSION')"
[[ "$search" == *'"fuzzy":true'* && "$search" == *'Edited session'* ]]
if api "${header[@]}" 'http://localhost:8080/api/v1/search?q=Smoke&limit=0' >/dev/null 2>&1; then
  echo "search accepted an invalid limit" >&2
  exit 1
fi
api "${header[@]}" 'http://localhost:8080/api/v1/activities?from=2020-01-01T00:00:00Z&to=2030-01-01T00:00:00Z' | grep -q 'Smoke note'
statistics="$(api "${header[@]}" http://localhost:8080/api/v1/statistics)"
month_seconds="$(printf '%s' "$statistics" | sed -n 's/.*"monthSeconds":\([0-9]*\).*/\1/p')"
(( month_seconds >= 3300 ))
report_start="$(date -u -d "$smoke_date - 2 years" +%Y-%m-%d)"
report="$(api "${header[@]}" "http://localhost:8080/api/v1/reports?startDate=$report_start&endDate=$smoke_date&aggregation=QUARTER&pathId=$path_id&labelId=$calendar_label_id")"
[[ "$report" == *'"period":"CUSTOM"'* ]]
[[ "$report" == *'"granularity":"QUARTER"'* ]]
[[ "$report" == *'"days"'* ]]
[[ "$report" == *'"paths"'* ]]
[[ "$report" == *'"calendarLabels"'* ]]
[[ "$report" == *'Smoke leave'* ]]
# Merging moves all session history to the target and soft-deletes the source.
api "${header[@]}" "${content_json[@]}" \
  --post-data="{\"targetPathId\":\"$other_path_id\"}" \
  "http://localhost:8080/api/v1/paths/$path_id/merge" >/dev/null
if api "${header[@]}" "http://localhost:8080/api/v1/paths/$path_id" >/dev/null; then
  echo "merged source path is still readable" >&2
  exit 1
fi
api "${header[@]}" "http://localhost:8080/api/v1/time-entries" | grep -q "\"pathId\":\"$other_path_id\""
merged_summary="$(api "${header[@]}" "http://localhost:8080/api/v1/paths/$other_path_id/summary")"
merged_seconds="$(printf '%s' "$merged_summary" | sed -n 's/.*"trackedSeconds":\([0-9]*\).*/\1/p')"
(( merged_seconds >= 3300 ))
if [[ "${SMOKE_BACKUP_RESTORE:-0}" == "1" ]]; then
  backup_dir="$(mktemp -d)"
  backup_file="$backup_dir/knowledge-base.sql"
  # Back up this disposable stack, never the production project.
  BACKUP_COMPOSE_PROJECT="$COMPOSE_PROJECT_NAME" ./deployment/backup.sh "$backup_file" >/dev/null
  restore_db="restore_check_$(date +%s%N)"
  compose exec -T db createdb -U "${POSTGRES_USER:-know}" "$restore_db"
  compose exec -T db psql -v ON_ERROR_STOP=1 \
    -U "${POSTGRES_USER:-know}" \
    -d "$restore_db" < "$backup_file" >/dev/null
  restored_count="$(
    compose exec -T db psql -At -U "${POSTGRES_USER:-know}" -d "$restore_db" \
      -c "select count(*) from app_user where email='$email';"
  )"
  [[ "$restored_count" == "1" ]]
fi
echo "Smoke test passed"
checks_ms="$(( $(date +%s%3N) - phase_started_ms ))"
printf 'Smoke timing (ms): image+startup=%s API readiness=%s checks=%s total=%s\n' \
  "$image_startup_ms" "$readiness_ms" "$checks_ms" "$(( $(date +%s%3N) - smoke_started_ms ))"
