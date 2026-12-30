# Knowledge Base

**Live Java / Spring Boot + OAuth 2.0 MCP Server — Published in the OpenAI Marketplace (`Recall Personal Knowledge Base`)**

[Live App](https://knowledgebase.blaqc.space) · [OpenAI Marketplace Plugin](https://chatgpt.com/plugins/plugin_asdk_app_6af3667d37d481918b64280d0e3fe857) · [Chrome Extension (MV3)](https://chromewebstore.google.com/detail/knowledge-base/obipoccdghbpbfknbaipmnajnjliefbb) · [Author Portfolio](https://kubilaycaglayan.com/)

One canonical **Java 21 / Spring Boot 3.4** API and **OAuth 2.0 MCP server** exposing structured sessions, logs, notes, paths, labels, calendars, reports, and Kanban boards directly to ChatGPT and AI agents. The same backend powers a **Vue 3** web workspace and a published **Chrome MV3 extension**, keeping PostgreSQL as the single system of record while clients stay thin.

---

## System Architecture

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        MCP["ChatGPT / MCP Clients"]
        Web["Vue 3 Web Workspace"]
        Ext["Chrome Extension (MV3)"]
    end

    CF["Cloudflare Tunnel + WAF"]
    Caddy["Caddy Origin Proxy"]
    API["Java 21 / Spring Boot API + OAuth 2.0 MCP Server"]
    DB[("Private PostgreSQL 16")]

    MCP -->|"/mcp · /oauth2/* · /.well-known/*"| CF
    Web -->|"/api/v1 · /ws/timers"| CF
    Ext -->|"/api/v1"| CF
    CF --> Caddy
    Caddy --> API
    API --> DB
```

### Repository Layout

| Path | Role |
| --- | --- |
| [`backend/`](backend/) | Java 21 + Spring Boot 3.4 modular monolith: versioned `/api/v1` REST API, `/ws/timers` WebSocket, Spring Authorization Server OAuth 2.0, and `/mcp` server. |
| [`frontend/`](frontend/) | Vue 3 + TypeScript + Vite web workspace (sessions, paths, labels, notes, calendar, reports, Kanban/Gantt boards, global search). |
| [`chrome-extension/`](chrome-extension/) | Published Manifest V3 extension (WXT): timer controls, notes, and Clockify detailed-report import. |
| [`codex-plugin/`](codex-plugin/) | OpenAI Marketplace plugin manifest (`plugin.json`), MCP descriptor, skills, and policy docs. |
| [`deployment/`](deployment/) | Caddy proxy configs, Cloudflare WAF Terraform (`deployment/cloudflare/`), backup loop scripts, and systemd deploy watcher. |
| [`scripts/`](scripts/) | Local dev launcher, volume-preserving deployers, disposable E2E/smoke suites, and static security/accessibility checks. |
| [`docs/`](docs/) | Architecture, API contract, MCP/OAuth guide, deployment runbook, testing matrices, and roadmap. |
| [`ios/`](ios/) | *(Inactive / draft)* SwiftUI iOS client; CI disabled and out of current release scope. |

---

## MCP Server & Tool Surface

`POST /mcp` implements sessionless Streamable HTTP JSON-RPC (`initialize`, `ping`, `tools/list`, `tools/call`) with **12 read-only tools**, each annotated with `readOnlyHint: true`, `destructiveHint: false`, and `openWorldHint: false`.

| Tool | OAuth Scope | Purpose |
| --- | --- | --- |
| `notes_list` | `kb:notes:read` | Paginated note metadata (title, tags, pinned, archived flag, text query `q`). |
| `note_get` | `kb:notes:read` | Single note plain-text body by `noteId` (omits raw rich-text JSON). |
| `logs_list` | `kb:logs:read` | Paginated timestamped text logs. |
| `calendar_days` | `kb:calendar:read` | Calendar day records for an ISO date range (capped at 1 year). |
| `sessions_list` | `kb:sessions:read` | Paginated tracked time entries (`page`, `size`). |
| `activity_list` | `kb:activity:read` | Recent activity stream (bounded to 200 items). |
| `report_read` | `kb:reports:read` | Totals and category breakdowns by `WEEK`/`MONTH`/`YEAR` or date range (max 2 years; optional paginated daily rows, max 31/page). |
| `paths_list` | `kb:paths:read` | Paginated learning/work paths with archived markers. |
| `labels_list` | `kb:labels:read` | User-defined reusable session and card labels. |
| `boards_list` | `kb:boards:read` | Paginated Kanban boards with archived/hidden markers. |
| `board_cards` | `kb:boards:read` | Paginated active or archived cards for a user-owned `boardId`. |
| `search` | *Granted categories* | Cross-entity search strictly filtered to the categories granted to the token. |

**OpenAI Marketplace OAuth 2.0 & Discovery Flow:** Enabled via `OPENAI_OAUTH_ENABLED=true`, the backend exposes `/.well-known/oauth-protected-resource` for discovery and `/.well-known/openai-apps-challenge` (`OPENAI_DOMAIN_CHALLENGE`) for domain ownership verification, while `OPENAI_OAUTH_CLIENT_SECRET` stays strictly in the deployment secret store (never in the plugin ZIP). Spring Authorization Server enforces PKCE, explicit per-category consent (`/connect/openai/consent`), 15-minute RSA-signed JWT access tokens bound to the exact `/mcp` audience (signing key persisted in PostgreSQL across restarts), and 30-day rotating refresh tokens where replaying a rotated token revokes the entire grant. Manual SHA-256-hashed bearer tokens are also available in **Settings → MCP** for Codex CLI and Claude (see [docs/mcp.md](docs/mcp.md)).

---

## Production Security & Engineering Highlights

- **Auth & Tenant Isolation:** Account JWTs and RSA-signed OAuth 2.0 MCP bearer tokens are verified on every request; per-user UUID ownership is enforced across JPA/JDBC queries and service validation (guarded by `SecurityHardeningIntegrationTest` and `CrossUserIsolationIntegrationTest`). PostgreSQL runs strictly on a private Docker Compose network, and MCP credentials are rejected everywhere outside `/mcp`.
- **Security Hardening (Postmortem Summary):**
  - *Scope delimiter & reduced-scope refresh enforcement (`6a3ea71c`, `15a27015`, `5de2ba8e`):* Spring's JDBC authorization store serialized scopes comma-delimited instead of space-delimited; hardened scope parsing to `[,\s]+` and intersected signed access-token scopes with the persisted grant so reduced-scope refreshed tokens cannot read wider categories.
  - *OAuth logout & consent-cancellation isolation (`cfa21a37`, `b732ed00`):* Logout previously left JDBC-backed OAuth browser session cookies active, and consent cancel shared the approval form; `DELETE /api/v1/openai-connections/browser-session` now deletes the `SessionRepository` record and expires the cookie, and cancellation submits via a separate scope-free form.
  - *MCP auth challenge & HTTPS proxy redirects (`c3a94496`, `8b547ed1`):* Moved `WWW-Authenticate` Bearer challenges ahead of JSON `Content-Type` validation so unauthenticated probes always receive `401` with `resource_metadata`, and honored trusted Caddy forwarded headers so OAuth redirects preserve `https://`.
- **Multi-Client Canonical API:** One versioned `/api/v1` contract plus a native `/ws/timers` WebSocket (server-authoritative timer state with 30s keepalive pings) serves the Vue 3 web client, the published Chrome Web Store MV3 extension (`chrome.identity` Google OAuth, storing only the Knowledge Base JWT), and MCP clients behind explicit `CORS_ORIGINS` allow-listing.
- **Verification & 24/7 Self-Hosted Operations:** Disposable end-to-end smoke testing (`./scripts/run-smoke-tests.sh` and `SMOKE_FULL_STACK=1`) validates domain APIs, OpenAPI/route drift, timer WebSocket round-trips, and OpenAI OAuth PKCE/refresh-replay flows before shipping. Production runs 24/7 behind outbound-only Cloudflare Tunnel + Caddy (zero exposed origin ports, WAF rules in `deployment/cloudflare/`), volume-preserving deploys, and automated hourly local + remote PostgreSQL backups.

---

## Local Development, Scripts & Environment

### Quickstart

1. Copy `.env.example` to `.env.development` and set local values (include `GOOGLE_CLIENT_ID` if testing Google sign-in on web or extension).
2. Start the isolated local development stack at `http://localhost:3000`:
   ```bash
   ./scripts/development-all-start.sh
   ```
   Frontend edits hot-reload through the proxy; pass `BACKEND_HOT_RELOAD=1` for automatic Spring DevTools reloads, or restart `api` after backend edits.
3. Run the disposable end-to-end smoke test (starts an isolated API + PostgreSQL stack, exercises auth, paths, labels, notes, timers, search, timeline filtering, statistics, and OpenAI OAuth, then tears down):
   ```bash
   JWT_SECRET='<at-least-32-characters>' POSTGRES_PASSWORD='<local-password>' ./scripts/run-smoke-tests.sh
   ```

<details>
<summary><strong>Chrome Extension Remote Dev (SSH Tunnel + WXT HMR) &amp; Google OAuth Setup</strong></summary>

#### Remote SSH-Tunnel Development (Ubuntu host → local Chrome)

1. On the Ubuntu host, start the API, WXT dev server, and supporting services:
   ```bash
   source ~/.profile && ./scripts/development-all-start.sh
   ```
2. On your local machine, forward the API (`8080`) and WXT HMR (`23127`) ports:
   ```bash
   ssh -N -L 8080:127.0.0.1:8080 -L 23127:127.0.0.1:23127 <ubuntu-user>@<ubuntu-server>
   ```
3. Continuously sync `chrome-extension/.output/chrome-mv3-dev` to your local machine and load that directory as an unpacked extension in `chrome://extensions`.
4. Sign in via the popup; the tunnel routes the default `http://localhost:8080/api/v1` target to the Ubuntu API. WXT hot-reloads extension pages and automatically reloads background changes.

#### Google Sign-In Redirect URI (Published &amp; Unpacked Extension)

1. Add the exact callback returned by `chrome.identity.getRedirectURL()` — `https://<extension-id>.chromiumapp.org/` (trailing slash required) — to your Google OAuth client.
2. Set that client ID as `GOOGLE_CLIENT_ID`.
3. Add `chrome-extension://<extension-id>` to `CORS_ORIGINS`. The extension uses Chrome's native identity flow and stores only the Knowledge Base JWT returned by the API.

</details>

### Scripts

| Script | Purpose |
| --- | --- |
| `scripts/development-all-start.sh` | Starts the isolated local development stack (`knowledge-base-dev`). |
| `scripts/production-web-deploy.sh` | Deploys web/API production containers with cached builds, preserving the database volume. |
| `scripts/production-web-deploy-no-cache.sh` | Rebuilds production web/API images from scratch, preserving the database volume. |
| `scripts/run-smoke-tests.sh` | Runs the disposable end-to-end verification stack (`SMOKE_FULL_STACK=1` adds proxy/HTTPS checks). |
| `scripts/check-*.mjs` | Runs focused static accessibility, security, scope, WAF, and smoke-cleanup contract checks. |

### Environment Variables

`.env.example` is the sanitized public template. Copy it to untracked environment files — never commit `.env.development`, `.env.production`, `secrets`, passwords, signing material, private hostnames, or user data:

- **`.env.development`** — Loaded automatically by `scripts/development-all-start.sh`.
- **`.env.production`** — Loaded automatically by production deploy scripts; deployment aborts if missing, and preflight logs warnings for any missing required values. Local non-secret key reminders may be kept in the untracked `secrets` file alongside `.env.example`.

| Key Group | Required Variables | Notes |
| --- | --- | --- |
| **Core & Auth** | `POSTGRES_PASSWORD`, `JWT_SECRET`, `DOMAIN`, `CORS_ORIGINS` | `JWT_SECRET` (≥ 32 chars) keeps sessions valid across container recreations. |
| **Google Sign-In** | `GOOGLE_CLIENT_ID` | Optional; leave blank to hide Google sign-in. |
| **OpenAI Plugin OAuth** | `OPENAI_OAUTH_ENABLED`, `OPENAI_OAUTH_CLIENT_SECRET`, `OPENAI_OAUTH_ISSUER`, `OPENAI_OAUTH_REDIRECT_URIS`, `OPENAI_DOMAIN_CHALLENGE` | Set `OPENAI_OAUTH_ENABLED=true`, match secret in OpenAI dashboard and deployment secret store, set issuer to public HTTPS origin and exact OpenAI callback URL. |
| **Production Edge** | `CLOUDFLARE_TUNNEL_TOKEN`, `KNOW_API_BASE` | Routes outbound tunnel traffic to the private Caddy origin. |

> **Operational note:** On startup, the API applies schema migrations via Flyway and validates JPA mappings; Hibernate never mutates production schema.

### Documentation

| Document | Contents |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | System boundaries, board/Gantt state model, warm-up cache, and hybrid timer WebSocket sync. |
| [docs/mcp.md](docs/mcp.md) | MCP endpoint protocol, OpenAI OAuth flow, token lifecycle, and Codex/Claude CLI setup. |
| [docs/api.md](docs/api.md) | Full `/api/v1` endpoint contracts and payload schemas. |
| [docs/development.md](docs/development.md) | IntelliJ setup, standalone Vite, extension HMR, and local workflow details. |
| [docs/deployment.md](docs/deployment.md) | Cloudflare Tunnel/WAF setup, auto-deploy watcher, image pruning, and backup/recovery runbook. |
| [docs/testing.md](docs/testing.md) | Backend H2/PostgreSQL suites, Playwright browser/real-stack E2E, Orca screen-reader tests, and CI gates. |
| [docs/design-system.md](docs/design-system.md) | UI foundations, accessibility standards, and theme tokens. |
| [docs/roadmap.md](docs/roadmap.md) | Product milestones and completed feature history. |
| [AGENTS.md](AGENTS.md) | Repository-specific contributor and verification guidelines. |
