# Model Context Protocol access

Knowledge Base exposes a read-only, sessionless Streamable HTTP MCP endpoint at
`https://<your-host>/mcp`. Create and revoke credentials in **Settings → MCP**.
Each credential has a name, category grants, and an expiry of three hours, one
week, one month, four months, or one year. The secret is displayed only once.
Treat it like a password and revoke it if it is exposed.

## OpenAI plugin authorization

The backend honors forwarded headers from the trusted Caddy reverse proxy so
OAuth login redirects preserve the external HTTPS scheme. Keep the backend
port private; the edge proxy must overwrite client-supplied forwarded headers.
OAuth connection pages allow form redirects to `https://chatgpt.com` in their
Content Security Policy, so browsers can follow the authorization callback.
Other pages retain a same-origin form policy.
If a consent form is submitted again after it has been used or expired, the
user is asked to restart the connection from OpenAI. Existing Knowledge Base
browser sessions may allow a restarted connection to go directly to consent.

The Recall plugin uses OAuth rather than asking users to create a manual MCP
token. To enable the OpenAI plugin authorization flow in a deployment, set
`OPENAI_OAUTH_ENABLED=true`, configure a unique `OPENAI_OAUTH_CLIENT_SECRET` in
the deployment secret store and OpenAI dashboard, set `OPENAI_OAUTH_ISSUER` to
the public HTTPS site origin, and configure `OPENAI_OAUTH_REDIRECT_URIS` with
the exact callback URL shown by OpenAI. Keep the verification token in
`OPENAI_DOMAIN_CHALLENGE`; never put OAuth secrets in the plugin ZIP.

When enabled by deployment configuration, OpenAI discovers the server
through the OAuth and protected-resource metadata endpoints (including the
RFC 9728 path-suffixed `/.well-known/oauth-protected-resource/mcp` endpoint).
Users sign in to
their existing Knowledge Base account with its password or, when Google sign-in
is configured, a Google account already linked to that Knowledge Base account.
They select read-only categories on the consent screen and can review and
disconnect active grants in **Settings → MCP** (grants invalidated through
`/oauth2/revoke` are hidden immediately and pruned by scheduled cleanup along
with stale abandoned consent rows).
OAuth access tokens last 15 minutes; rotating refresh tokens expire after 30
days without use. Reuse of a rotated refresh token revokes its grant. Manual
MCP tokens remain available for direct clients such as Codex CLI and Claude.
OAuth access tokens are RSA-signed, carry the exact MCP resource URI as their
audience, and are checked for signature, issuer, audience, expiry, revocation,
user, and granted categories on each MCP request. When a refreshed access token has
fewer scopes than the original grant, MCP honors the narrower token scopes.
The signing key is persisted in the existing PostgreSQL database so deployed
restarts do not invalidate active
connections.

The endpoint accepts MCP JSON-RPC `initialize`, `ping`, `tools/list`, and
`tools/call` requests over HTTP POST. Send the credential as
`Authorization: Bearer <token>`. MCP credentials are accepted only at `/mcp`;
the REST API and token management endpoints continue to require the user's
normal account JWT. The exposed tools are read-only and enforce category grants
and user ownership on every request. List tools are bounded; calendar and
report ranges have server-side limits. Archived notes, paths, boards and cards
include an archived marker where supported by their domain view.

Available tools: `notes_list`, `note_get`, `logs_list`, `calendar_days`,
`sessions_list`, `activity_list`, `report_read`, `paths_list`, `labels_list`,
`boards_list`, `board_cards`, and `search`.
Paginated MCP tools use zero-based pages: begin at `page=0` and increment by one;
check subsequent pages before concluding a matching record is absent.
`report_read` returns totals and category breakdowns by default. Daily rows are
omitted unless `includeDays=true`; requested rows are paginated with a maximum
page size of 31. Sankey visualization data is not returned by MCP.
`notes_list` returns compact note metadata. Use `note_get` with a `noteId` to
retrieve one note's plain-text body; the rich-text JSON document is not exposed
through MCP.

## Codex

Add the server using `codex mcp add knowledge-base --url
https://<your-host>/mcp`, then configure its bearer token in the Codex MCP
server settings. A direct `~/.codex/config.toml` entry can use:

```toml
[mcp_servers."knowledge-base"]
url = "https://<your-host>/mcp"
bearer_token_env_var = "KNOWLEDGE_BASE_MCP_TOKEN"
```

Set `KNOWLEDGE_BASE_MCP_TOKEN` in the environment that launches Codex. Codex
supports `bearer_token_env_var` for HTTP MCP authentication.

## Claude

Run `claude mcp add --transport http knowledge-base
https://<your-host>/mcp --header "Authorization: Bearer <token>"`. Avoid
committing project configuration that contains the token.

See the official [Codex MCP setup](https://developers.openai.com/learn/docs-mcp)
and [Claude MCP guide](https://code.claude.com/docs/en/mcp) for client-specific
configuration details.
