<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme-headline-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/readme-headline-light.svg" />
  <img
    src="docs/assets/readme-headline-light.svg"
    alt="Live Java/Spring Boot + OAuth2 MCP Server — Published in the OpenAI Marketplace"
    width="880"
  />
</picture>

### Personal Knowledge Base — Built for Any AI

Manage your work and study sessions, logs, notes, calendar, and Kanban boards in one place —<br/>
then connect **ChatGPT**, **Gemini**, **Claude**, or any **MCP-compatible AI** to search, summarize, and analyze your own data.

<br/>

[![OpenAI Marketplace Plugin](https://img.shields.io/badge/OpenAI_Marketplace_Plugin-2563b5?style=for-the-badge)](https://chatgpt.com/plugins/plugin_asdk_app_6af3667d37d481918b64280d0e3fe857)
[![Live App](https://img.shields.io/badge/Live_App-1e293b?style=for-the-badge)](https://knowledgebase.blaqc.space)
[![Chrome Extension](https://img.shields.io/badge/Chrome_Extension-334155?style=for-the-badge)](https://chromewebstore.google.com/detail/knowledge-base/obipoccdghbpbfknbaipmnajnjliefbb)
[![Author Portfolio](https://img.shields.io/badge/Author_Portfolio-475569?style=for-the-badge)](https://kubilaycaglayan.com/)

<br/>

| **3 Live Apps** | **12 MCP Tools** | **OAuth 2.0** |
| :---: | :---: | :---: |
| Web · MCP Server · Chrome MV3 | Scoped Read-Only Surface | OpenAI Marketplace Reviewed |

<br/>

<img
  src="frontend/src/assets/landing/chatgpt-widget-demo.png"
  alt="ChatGPT invoking Recall Personal Knowledge Base via MCP and rendering an interactive weekly hours bar chart and category breakdown"
  width="440"
/>

<sub><strong>Real production output:</strong> ChatGPT authenticating over OAuth 2.0 and rendering a native chart widget directly from live Spring Boot MCP responses.</sub>

</div>

---

## Examples

### From Quick MCP Queries to Visualized AI Analysis

Structured personal data lets **Gemini** synthesize multi-month project timelines — and lets any authorized AI answer questions about your workspace in real time.

<br/>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="frontend/src/assets/landing/project-progression-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="frontend/src/assets/landing/project-progression-light.png" />
  <img
    src="frontend/src/assets/landing/project-progression-light.png"
    alt="Multi-month project progression, daily cadence, and cross-stream dependency chart synthesized by an AI agent from Knowledge Base MCP tools"
    width="100%"
  />
</picture>

<br/>

### OAuth 2.0 Handshake & Natural-Language Queries

Connect any MCP client to `knowledgebase.blaqc.space/mcp` over OAuth 2.0 to query paths, labels, notes, and tracked hours in real time — out of the box with [ChatGPT's published plugin](https://chatgpt.com/plugins/plugin_asdk_app_6af3667d37d481918b64280d0e3fe857), **Claude**, **Codex CLI**, or any MCP-compatible coding agent.

<br/>

<div align="center">
  <img
    src="frontend/src/assets/landing/oauth-mcp-query.png"
    alt="ChatGPT connecting to the Knowledge Base MCP server over OAuth 2.0 and querying monthly tracked hours"
    width="780"
  />
</div>

---

## Architecture & Stack

One canonical **Java 21 / Spring Boot 3.4** backend and **PostgreSQL 16** database serve every client — keeping domain rules, timers, and tenant boundaries on the server while clients stay thin.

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

- **Backend & MCP Server:** Java 21, Spring Boot 3.4, Spring Authorization Server (OAuth 2.0 + PKCE), native `/ws/timers` WebSocket, PostgreSQL 16
- **Web & Browser Clients:** Vue 3 + TypeScript + Vite web workspace; published Chrome MV3 extension (WXT + `chrome.identity` Google OAuth + Clockify import)
- **Production Operations:** Outbound-only Cloudflare Tunnel + WAF Terraform (`deployment/cloudflare/`), Caddy origin proxy, volume-preserving deploys, and automated hourly local & remote backups

---

## Security & Engineering Highlights

- **Scoped OAuth 2.0 MCP Surface (`POST /mcp`):** 12 read-only Streamable HTTP tools gated by 9 granular `kb:*:read` scopes, PKCE, explicit consent (`/connect/openai/consent`), 15-min RSA-signed JWTs bound to `/mcp`, and 30-day rotating refresh tokens where replay revokes the grant. Discovery runs on `/.well-known/*` with zero secrets in the plugin ZIP; manual SHA-256 tokens also support Codex CLI and Claude ([docs/mcp.md](docs/mcp.md)).
- **Production Hardening:** Fixed Spring JDBC comma-delimited scope parsing (`6a3ea71c`, `15a27015`), enforced least-privilege scope intersection on reduced-scope refreshed tokens (`5de2ba8e`), invalidated JDBC OAuth sessions/cookies on sign-out (`cfa21a37`), split consent cancellation into a scope-free form (`b732ed00`), and ordered `WWW-Authenticate` challenges ahead of media-type checks (`c3a94496`) with trusted HTTPS proxy forwarding (`8b547ed1`).
- **Tenant Isolation & Verification:** Per-user UUID ownership is enforced across JPA/JDBC queries and service validation (`SecurityHardeningIntegrationTest`, `CrossUserIsolationIntegrationTest`), PostgreSQL stays private on the Compose network, and disposable full-stack smoke suites (`./scripts/run-smoke-tests.sh`) verify domain APIs, OpenAPI/route drift, timer WebSockets, and OAuth PKCE/refresh-replay flows before release.

<details>
<summary><strong>View all 12 registered MCP tools &amp; OAuth scopes</strong></summary>

<br/>

| Tool | OAuth Scope | Purpose |
| --- | --- | --- |
| `notes_list` | `kb:notes:read` | Paginated note metadata (title, tags, pinned, archived flag, search `q`). |
| `note_get` | `kb:notes:read` | Single note plain-text body by `noteId` (omits raw rich-text JSON). |
| `logs_list` | `kb:logs:read` | Paginated timestamped text logs. |
| `calendar_days` | `kb:calendar:read` | Calendar day records for an ISO date range (capped at 1 year). |
| `sessions_list` | `kb:sessions:read` | Paginated tracked time entries (`page`, `size`). |
| `activity_list` | `kb:activity:read` | Recent activity stream (bounded to 200 items). |
| `report_read` | `kb:reports:read` | Totals and category breakdowns by `WEEK`/`MONTH`/`YEAR` or date range (max 2 years; optional daily rows, max 31/page). |
| `paths_list` | `kb:paths:read` | Paginated learning/work paths with archived markers. |
| `labels_list` | `kb:labels:read` | User-defined reusable session and card labels. |
| `boards_list` | `kb:boards:read` | Paginated Kanban boards with archived/hidden markers. |
| `board_cards` | `kb:boards:read` | Paginated active or archived cards for a user-owned `boardId`. |
| `search` | *Granted categories* | Cross-entity search strictly filtered to the categories granted to the token. |

</details>

<details>
<summary><strong>Repository layout</strong></summary>

<br/>

| Path | Role |
| --- | --- |
| [`backend/`](backend/) | Java 21 + Spring Boot 3.4 modular monolith (`/api/v1`, `/ws/timers`, OAuth 2.0, `/mcp`). |
| [`frontend/`](frontend/) | Vue 3 + TypeScript + Vite web workspace (sessions, paths, labels, notes, calendar, reports, Kanban/Gantt boards, search). |
| [`chrome-extension/`](chrome-extension/) | Published Manifest V3 extension (WXT): timer controls, notes, and Clockify detailed-report import. |
| [`codex-plugin/`](codex-plugin/) | OpenAI Marketplace plugin manifest (`plugin.json`), MCP descriptor, skills, and policy docs. |
| [`compose/`](compose/) | Docker Compose definitions for development, production, Cloudflare Tunnel, and disposable smoke stacks. |
| [`deployment/`](deployment/) | Caddy proxy configs, Cloudflare WAF Terraform (`deployment/cloudflare/`), backup scripts, and systemd deploy watcher. |
| [`scripts/`](scripts/) | Local dev launcher, volume-preserving deployers, disposable E2E/smoke suites, and static security/accessibility checks. |
| [`docs/`](docs/) | Architecture, API contract, MCP/OAuth guide, deployment runbook, testing matrices, and roadmap. |
| [`ios/`](ios/) | *(Inactive / draft)* SwiftUI iOS client; CI disabled and out of current release scope. |

</details>

---

## Local Development & Docs

1. Copy `.env.example` to `.env.development` and fill in local values (set `GOOGLE_CLIENT_ID` if testing Google sign-in).
2. Start the isolated local development stack at `http://localhost:3000`:
   ```bash
   ./scripts/development-all-start.sh
   ```
   Frontend changes hot-reload through the proxy; pass `BACKEND_HOT_RELOAD=1` for Spring DevTools reloads or restart `api` after backend edits.
3. Run the disposable end-to-end smoke test (API + PostgreSQL + domain & OAuth checks):
   ```bash
   JWT_SECRET='<at-least-32-characters>' POSTGRES_PASSWORD='<local-password>' ./scripts/run-smoke-tests.sh
   ```

<details>
<summary><strong>Chrome Extension Remote Dev (SSH Tunnel + WXT HMR) &amp; Google OAuth Setup</strong></summary>

<br/>

**Remote SSH-Tunnel Development (Ubuntu host → local Chrome)**
1. On the Ubuntu host, start the API, WXT dev server, and supporting services:
   ```bash
   source ~/.profile && ./scripts/development-all-start.sh
   ```
2. On your local machine, forward the API (`8080`) and WXT HMR (`23127`) ports:
   ```bash
   ssh -N -L 8080:127.0.0.1:8080 -L 23127:127.0.0.1:23127 <ubuntu-user>@<ubuntu-server>
   ```
3. Continuously sync `chrome-extension/.output/chrome-mv3-dev` locally and load it as an unpacked extension in `chrome://extensions`.
4. Sign in via the popup; `http://localhost:8080/api/v1` reaches the Ubuntu API through the tunnel, and WXT hot-reloads extension pages / background changes.

**Google Sign-In Redirect URI (Published & Unpacked Extension)**
1. Add the exact callback from `chrome.identity.getRedirectURL()` — `https://<extension-id>.chromiumapp.org/` (trailing slash required) — to your Google OAuth client.
2. Set that client ID as `GOOGLE_CLIENT_ID` and add `chrome-extension://<extension-id>` to `CORS_ORIGINS`. The extension stores only the Knowledge Base JWT returned by the API.

</details>

<details>
<summary><strong>Scripts &amp; Environment Variables</strong></summary>

<br/>

| Script | Purpose |
| --- | --- |
| `scripts/development-all-start.sh` | Starts the isolated local development stack (`knowledge-base-dev`). |
| `scripts/production-web-deploy.sh` | Deploys production web/API containers with cached builds, preserving the database volume. |
| `scripts/production-web-deploy-no-cache.sh` | Rebuilds production web/API images from scratch, preserving the database volume. |
| `scripts/run-smoke-tests.sh` | Runs the disposable end-to-end verification stack (`SMOKE_FULL_STACK=1` adds proxy/HTTPS checks). |
| `scripts/check-*.mjs` | Runs static accessibility, security, scope, WAF, and smoke-cleanup checks. |

`.env.example` is the sanitized template. Copy it to untracked `.env.development` (loaded by `development-all-start.sh`) or `.env.production` (loaded by production deploy scripts; deploy aborts with preflight warnings if missing). Never commit `.env.*`, `secrets`, passwords, signing material, private hostnames, or user data.

| Group | Variables | Notes |
| --- | --- | --- |
| **Core & Auth** | `POSTGRES_PASSWORD`, `JWT_SECRET`, `DOMAIN`, `CORS_ORIGINS` | `JWT_SECRET` (≥ 32 chars) preserves sessions across container recreations. |
| **Google Sign-In** | `GOOGLE_CLIENT_ID` | Optional; leave blank to hide Google sign-in. |
| **OpenAI OAuth** | `OPENAI_OAUTH_ENABLED`, `OPENAI_OAUTH_CLIENT_SECRET`, `OPENAI_OAUTH_ISSUER`, `OPENAI_OAUTH_REDIRECT_URIS`, `OPENAI_DOMAIN_CHALLENGE` | Set `OPENAI_OAUTH_ENABLED=true`, match secret in OpenAI dashboard and deployment secret store, set issuer to public HTTPS origin and exact OpenAI callback URL. |
| **Production Edge** | `CLOUDFLARE_TUNNEL_TOKEN`, `KNOW_API_BASE` | Routes outbound tunnel traffic to the private Caddy origin. |

> **Operational note:** On startup, the API applies schema migrations via Flyway and validates JPA mappings; Hibernate never mutates production schema.

</details>

<br/>

**Documentation:** [Architecture](docs/architecture.md) · [MCP & OAuth](docs/mcp.md) · [API Reference](docs/api.md) · [Development](docs/development.md) · [Deployment](docs/deployment.md) · [Testing](docs/testing.md) · [Design System](docs/design-system.md) · [Roadmap](docs/roadmap.md) · [Contributor Guide](AGENTS.md)

---

<div align="center">

Built by **Kubilay Caglayan** — Senior Software Engineer | Applied AI Engineer

[kubilaycaglayan.com](https://kubilaycaglayan.com/) · [Live App](https://knowledgebase.blaqc.space) · [OpenAI Marketplace](https://chatgpt.com/plugins/plugin_asdk_app_6af3667d37d481918b64280d0e3fe857) · [Chrome Web Store](https://chromewebstore.google.com/detail/knowledge-base/obipoccdghbpbfknbaipmnajnjliefbb)

</div>
