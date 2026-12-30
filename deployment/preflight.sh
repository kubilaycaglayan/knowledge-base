#!/usr/bin/env bash
set -euo pipefail

fail() { printf 'Deployment preflight failed: %s\n' "$1" >&2; exit 1; }

[[ "${COMPOSE_PROJECT_NAME:-}" == 'knowledge-base-production' ]] || fail 'COMPOSE_PROJECT_NAME must be knowledge-base-production'

missing_env=0
for env_name in DOMAIN JWT_SECRET POSTGRES_PASSWORD CLOUDFLARE_TUNNEL_TOKEN KNOW_API_BASE BACKUP_DB_URL BACKUP_DB_CONFIRM; do
  if [[ -z "${!env_name:-}" ]]; then
    printf '⚠️ Missing required production environment value: %s\n' "$env_name" >&2
    missing_env=1
  fi
done
(( missing_env == 0 )) || fail 'one or more required production environment values are missing'

[[ "$DOMAIN" =~ ^[A-Za-z0-9.-]+$ ]] || fail 'DOMAIN must be a hostname without a scheme, path, or port'
[[ "$DOMAIN" != 'localhost' && "$DOMAIN" != 'example.com' ]] || fail 'DOMAIN must be the real production hostname'
[[ "$KNOW_API_BASE" == "https://${DOMAIN}/api/v1" ]] || fail 'KNOW_API_BASE must exactly match https://${DOMAIN}/api/v1'
(( ${#JWT_SECRET} >= 32 )) || fail 'JWT_SECRET must be at least 32 characters'
[[ "$POSTGRES_PASSWORD" != replace-with-* && -n "$POSTGRES_PASSWORD" ]] || fail 'POSTGRES_PASSWORD must be replaced with a real value'
if [[ "${OPENAI_OAUTH_ENABLED:-false}" == 'true' ]]; then
  [[ -n "${OPENAI_OAUTH_CLIENT_SECRET:-}" ]] || fail 'OPENAI_OAUTH_CLIENT_SECRET is required when OpenAI OAuth is enabled'
  (( ${#OPENAI_OAUTH_CLIENT_SECRET} >= 32 )) || fail 'OPENAI_OAUTH_CLIENT_SECRET must be at least 32 characters'
  [[ -n "${OPENAI_OAUTH_CLIENT_ID:-}" ]] || fail 'OPENAI_OAUTH_CLIENT_ID is required when OpenAI OAuth is enabled'
  [[ -n "${OPENAI_DOMAIN_CHALLENGE:-}" ]] || fail 'OPENAI_DOMAIN_CHALLENGE is required when OpenAI OAuth is enabled'
  [[ "${OPENAI_OAUTH_ISSUER:-}" == "https://${DOMAIN}" ]] || fail 'OPENAI_OAUTH_ISSUER must match https://${DOMAIN}'
  [[ -n "${OPENAI_OAUTH_REDIRECT_URIS:-}" && "${OPENAI_OAUTH_REDIRECT_URIS}" != *[[:space:]]* ]] \
    || fail 'OPENAI_OAUTH_REDIRECT_URIS must contain the exact comma-separated callback URLs without whitespace'
  IFS=',' read -r -a openai_redirect_uris <<< "$OPENAI_OAUTH_REDIRECT_URIS"
  for openai_redirect_uri in "${openai_redirect_uris[@]}"; do
    [[ "$openai_redirect_uri" == https://chatgpt.com/* ]] \
      || fail 'every OPENAI_OAUTH_REDIRECT_URIS entry must be an exact HTTPS chatgpt.com callback URL'
  done
fi
[[ "$CLOUDFLARE_TUNNEL_TOKEN" != replace-with-* && -n "$CLOUDFLARE_TUNNEL_TOKEN" ]] || fail 'CLOUDFLARE_TUNNEL_TOKEN must be replaced with the real tunnel token'
for backup_db_url_name in BACKUP_DB_URL; do
  backup_db_url="${!backup_db_url_name}"
  [[ "$backup_db_url" == postgresql://* || "$backup_db_url" == postgres://* ]] || fail "$backup_db_url_name must be a PostgreSQL URL"
  [[ "$backup_db_url" != *[[:space:]]* && "$backup_db_url" != *$'\n'* && "$backup_db_url" != *$'\r'* ]] || fail "$backup_db_url_name must not contain whitespace or line breaks"
done
# The post-deploy timer WebSocket check runs on this host with Node's
# built-in WebSocket; fail before any container is replaced.
node -e 'process.exit(typeof WebSocket === "function" ? 0 : 1)' 2>/dev/null \
  || fail 'Node.js 22 or newer is required for the post-deploy timer WebSocket check'
if [[ -n "${TIMER_WS_EMAIL:-}" || -n "${TIMER_WS_PASSWORD:-}" ]]; then
  [[ -n "${TIMER_WS_EMAIL:-}" && -n "${TIMER_WS_PASSWORD:-}" ]] \
    || fail 'TIMER_WS_EMAIL and TIMER_WS_PASSWORD must be set together'
fi
[[ "$BACKUP_DB_CONFIRM" == 1 ]] || fail 'BACKUP_DB_CONFIRM must be 1 to authorize the confirmed backup database target'
case "$BACKUP_DB_URL" in
  */[A-Za-z0-9_-]*|*/[A-Za-z0-9_-]*\?*) ;;
  *) fail 'BACKUP_DB_URL must include a database name in its path' ;;
esac
case ",${CORS_ORIGINS:-}," in
  *,"https://${DOMAIN}",*) ;;
  *) fail "CORS_ORIGINS must include https://${DOMAIN}" ;;
esac

command -v docker >/dev/null 2>&1 || fail 'Docker is not installed or not on PATH'
command -v npm >/dev/null 2>&1 || fail 'npm is required to build the production extension'
docker info >/dev/null 2>&1 || fail 'Docker daemon is not available'
command -v getent >/dev/null 2>&1 || fail 'getent is required to verify DNS resolution'
getent hosts "$DOMAIN" >/dev/null || fail "DOMAIN does not resolve: $DOMAIN"

docker volume inspect knowledge-base_know-db >/dev/null 2>&1 || fail 'Production database volume knowledge-base_know-db does not exist'
docker compose --project-name knowledge-base-production -f compose/docker-compose.yml -f compose/docker-compose.production.yml -f compose/docker-compose.cloudflare.yml config >/dev/null || fail 'Docker Compose production configuration is invalid'
docker run --rm -v "$PWD/deployment/Caddyfile.cloudflare:/etc/caddy/Caddyfile:ro" caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile >/dev/null || fail 'Caddy configuration is invalid'

printf 'Deployment preflight passed for %s.\n' "$DOMAIN"
