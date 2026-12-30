# Deployment

## Automatic production deployment

`scripts/watch-main-and-deploy.sh` checks the public GitHub API every five
minutes for a successful `verify` run on the current `main` commit. It fetches
and checks out that exact commit in a dedicated production checkout, then runs
`scripts/production-web-deploy.sh` on this host. This works with the host's
outbound-only Cloudflare Tunnel setup and avoids exposing a self-hosted runner
to workflows from this public repository. A local lock prevents overlapping
deploys; successful deployments are recorded so an unchanged commit is not
deployed again. The normal preflight, health checks, WebSocket probe, image
pruning, and production volumes remain in effect.

Use the `kb-deploy` helper on the production host to inspect the watcher.
To deploy the current branch head, run `kb-deploy redeploy` from anywhere
inside that branch's checkout. It runs the normal production deployment script
from that checkout and refuses to overlap an automatic deployment.
Running `kb-deploy` starts a live view of watcher and deploy-script logs;
`kb-deploy status` shows the timer and deployed commit, and `kb-deploy last`
shows recent log entries. Add a number to `last` to choose how many entries to
show, for example `kb-deploy last 200`.

The production checkout can be the `main` branch in a separate worktree. To
configure it without touching an interactive checkout, create a `main`
worktree and share the existing production backups directory and environment
file:

```bash
git worktree add /home/ubuntu/knowledge-base-production main
ln -s /home/ubuntu/dev/vibe/knowledge-base/backups /home/ubuntu/knowledge-base-production/backups
install -m 600 /home/ubuntu/dev/vibe/knowledge-base/.env.production /home/ubuntu/knowledge-base-production/.env.production
install -D -m 700 scripts/watch-main-and-deploy.sh /home/ubuntu/.local/bin/knowledge-base-watch-main
mkdir -p ~/.config/systemd/user
cp /home/ubuntu/knowledge-base-production/deployment/systemd/knowledge-base-deploy-watch.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now knowledge-base-deploy-watch.timer
sudo loginctl enable-linger ubuntu
```

The linger setting keeps the user timer running after logout and across reboots.
No GitHub secrets, inbound SSH rule, or production credential is needed in
GitHub. Check the watcher with `systemctl --user status
knowledge-base-deploy-watch.timer` and `journalctl --user -u
knowledge-base-deploy-watch.service`.

The Cloudflare production proxy CSP permits the Cloudflare Web Analytics beacon and its telemetry endpoint.

Sign-in survives API/container recreation: tokens are signed with the persistent
`JWT_SECRET` in `.env.production`, not a per-process key. Keep that value and the
public origin stable across deployments; rotating the key invalidates existing
tokens, and browser storage is specific to an origin. Back up the environment
securely alongside database backups. Tokens retain their existing 30-day expiry;
deployment does not reset it. Ordinary API errors and temporary deployment
outages preserve the browser session. Both smoke modes recreate the API and
verify the original token still reads the signed-in account afterward.

Production deployment defaults to API host port `18082`, PostgreSQL host port `15433`, and non-tunneled proxy port `19080`; each deployment reports the selected ports. It reads `KNOW_API_BASE` from `.env.production` (defaulting to `https://${DOMAIN}/api/v1`) and validates that it matches the production domain. Web/API deployment does not build or package the Chrome extension.

Copy `.env.example` to the untracked `.env.production` file and populate real production secrets; the production deployment scripts load `.env.production` automatically and refuse to run when it is missing. Production preflight logs a `⚠️` warning for each missing required environment value before stopping the deployment. Private configuration reminders may be kept in a local untracked `secrets` file alongside `.env.example`; never commit `.env.production`, `.env.development`, `secrets`, passwords, signing material, private hostnames, or user data.

For production, use Cloudflare Tunnel so the Ubuntu server makes only outbound connections and the router needs no inbound port rules. Add `blaqc.space` to Cloudflare, use Cloudflare nameservers (full setup), and publish `knowledgebase.blaqc.space` through a named tunnel to `http://proxy:80`. Copy the tunnel token into the untracked `.env.production` as `CLOUDFLARE_TUNNEL_TOKEN`; never commit it. For a normal web/API deployment, run `./scripts/production-web-deploy.sh`; the script fixes the Compose project name to `knowledge-base-production` instead of accepting an inherited value. This runs preflight, builds with cache, updates the services in place, and waits for API, proxy, and tunnel health. Both production scripts tag the API and web images with the 12-character git commit they were built from (plus `-dirty-<UTC timestamp>` when the working tree has uncommitted changes), run the containers from that tag, and also point `latest` at the same build, so `docker ps` shows which commit is deployed and earlier builds stay available as `knowledge-base-api:<commit>` / `knowledge-base-web:<commit>`. The smoke and board E2E stacks build `knowledge-base-api:test-only` / `knowledge-base-web:test-only` instead, so test runs never move production tags. After a successful deployment, `scripts/prune-production-images.sh` removes all but the newest five commit-tagged builds per image (set `KEEP_IMAGE_BUILDS` to change the count); it never touches `latest`, `test-only`, or other named tags, and keeps any image a container still uses. Use `./scripts/production-web-deploy-no-cache.sh` only when a deliberate no-cache rebuild is wanted. Development uses a separate, fixed `knowledge-base-dev` Compose project and database volume. Production uses `compose/docker-compose.production.yml` and `compose/docker-compose.cloudflare.yml`; the production database volume is external and cannot be removed by Compose. The preflight rejects an incorrect project name, placeholder secrets, local/example domains, missing production CORS origin, missing tunnel token, missing production database volume, unresolved DNS, invalid Compose interpolation, and invalid Caddy configuration. Cloudflare terminates public HTTPS; the local Caddy origin listens only on the private Docker network. The base Compose file binds convenience and test ports to loopback; the Cloudflare overlay removes all host port bindings from the production proxy. The production web build uses the same-origin `/api/v1` proxy by default. PostgreSQL, the API, Caddy, and the tunnel origin remain private.

The timer WebSocket (`/ws/timers`) must reach the API through every proxy; a proxy that serves the web app for `/ws/*` leaves every client polling `/timers/current`. Three checks guard this. The full-stack smoke test runs a second proxy with the production `Caddyfile.cloudflare` and runs `scripts/check-timer-websocket.mjs --round-trip` through both proxies. Both production deploy scripts finish with `scripts/verify-production-timer-websocket.sh`, which opens a socket at `https://${DOMAIN}` through Cloudflare and fails the deployment unless the API itself answers (an invalid sign-in must be closed with code 1008; no account is needed). If `.env.production` sets `TIMER_WS_EMAIL` and `TIMER_WS_PASSWORD` for a dedicated probe account, the deploy check also requires live timer snapshots and an idle socket that survives `TIMER_WS_IDLE_SECONDS` (default 110 seconds, past Cloudflare's idle cutoff). Preflight requires Node.js 22 or newer on the host for this check. To check production at any time, run `DOMAIN=<domain> ./scripts/verify-production-timer-websocket.sh`.

The API exposes `/actuator/health`, and Compose waits for PostgreSQL health before starting it. The public Caddy proxy has its own HTTPS health check and emits baseline `nosniff`, frame-denial, strict-origin referrer, CSP, and restrictive Permissions-Policy headers. Compose keeps each service's JSON logs bounded to three 10 MB files; inspect them with `docker compose --project-name knowledge-base-production logs --tail=200 api` (or `db`, `web`, or `proxy`) and forward them to the host's normal log collection if required.

Production Compose starts a dedicated `backup` container. It writes a local PostgreSQL dump immediately and every hour thereafter into the ignored, repo-local `backups/` directory, retaining 168 completed dumps by default (seven days). Configure `BACKUP_INTERVAL_SECONDS` or `BACKUP_RETENTION_COUNT` in `.env.production` if needed. The existing `./deployment/backup.sh` remains available for on-demand dumps and writes mode-600 files. The container runs as `BACKUP_UID`:`BACKUP_GID` (default `1000:1000`) so the mode-600 dumps and status file stay readable by the deploy user without `sudo`. The local dump is completed before any remote work, so a failed remote refresh cannot remove the latest known-good local snapshot.

The same container refreshes the explicitly confirmed remote backup database (currently a Neon project) after each local dump; set `BACKUP_DB_ENABLED=0` to skip it. `BACKUP_DB_URL` is the direct endpoint used for `pg_dump`/`pg_restore`; its URL path supplies the target database name. `BACKUP_DB_URL_POOLED` is optional and is used only for a connectivity check. `BACKUP_DB_CONFIRM=1` is the explicit authorization to overwrite the database named in the direct URL. The script uses an atomic lock, a temporary custom-format dump, `pg_restore --clean --if-exists --no-owner --no-acl`, Flyway history validation (and full `flyway validate` when the maintenance image provides the CLI), table lists, exact row counts, and deterministic row checksums. It records status, duration, dump size, checksum, and timestamps in `backups/backup-db-status.env` without writing credentials. Inspect the result with `docker compose --project-name knowledge-base-production logs --tail=100 backup` and the status file.

The backup database is a periodically refreshed backup, not an application datasource, read replica, or automatic failover target. Docker PostgreSQL remains the only live system of record and all expected recovery-point loss is up to one completed backup interval. A refresh temporarily makes the backup database unavailable or inconsistent; never point the application at it during refresh. Neon compute wake-up can add backup latency. A failed refresh does not affect application writes or local snapshots.

For recovery, stop application writes, validate the latest backup database snapshot, export it with `pg_dump`, restore it into a new disposable PostgreSQL database, run Flyway/schema and representative application checks, and only then perform an explicitly approved production restore or switch. The local backup remains important because a host or disk failure can destroy both the application and local copies. The production database volume is external and must never be removed, reset, or included in cleanup; only a deliberate verified backup/restore migration may replace it. Keep the production database volume and Caddy data volume on persistent storage.
# Cloudflare WAF

Production traffic is published through Cloudflare Tunnel. Configure the WAF
rules from `deployment/cloudflare` so the edge protects both the Vue web client
and `/api/v1` before traffic reaches Caddy and Spring Boot.

The Terraform configuration creates:

- Cloudflare Managed Ruleset execution for common web exploits.
- A custom rule set that rejects unexpected hosts and unsupported HTTP methods.
- Endpoint-specific rate limits for authentication, imports, search/reports, and
  the API as a whole.

Create a Cloudflare API token with `Zone WAF Write` for the target zone, then
run:

```bash
cd deployment/cloudflare
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars; do not commit it.
terraform init
terraform fmt -check
terraform validate
terraform plan
terraform apply
```

Review Cloudflare Security Events after the first apply. Managed rules should be
kept at their vendor defaults unless a specific false positive is observed.
Use a narrow exception for that endpoint or rule rather than disabling the WAF
globally. The existing Spring authentication limiter remains enabled because it
also keys attempts by email and is independent of edge IP limits.

The OpenAI OAuth token endpoint records only failed exchanges (HTTP 400/401)
and partitions its in-process budget by the configured OAuth client and visitor
address. Production reaches the private API through Cloudflare Tunnel, where
Cloudflare supplies `CF-Connecting-IP`; the application ignores generic
`X-Forwarded-For` so callers cannot choose their own rate-limit key. When that
Cloudflare header is absent or malformed, the filter falls back to the socket
address.

The origin must remain reachable only through the tunnel. Deploy production
with `compose/docker-compose.cloudflare.yml`; do not publish the proxy's HTTP/HTTPS
ports directly to the Internet.
