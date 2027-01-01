Status: proposed

Decision question: Should the first release support Codex CLI only (recommended), or any CIMD-compatible MCP client? The second option requires a general policy for fetching and validating untrusted client metadata URLs.

# Codex CLI OAuth for Knowledge Base MCP

## Goal

Make `codex mcp add knowledge-base --url https://<your-host>/mcp` proceed to Knowledge Base sign-in and category consent without a manually created MCP token or a supplied OAuth client secret. Keep the existing OpenAI plugin connection and manual bearer-token path working.

## Current behavior and cause

Knowledge Base returns a `WWW-Authenticate` challenge from `/mcp`, publishes protected-resource and authorization-server metadata, and supports authorization code with PKCE, account confirmation, category consent, scoped access tokens, refresh, and grant revocation. The deployed authorization metadata advertises `S256` and issuer-bound callbacks.

Codex detects OAuth but cannot identify itself as an OAuth client. The authorization server publishes neither `client_id_metadata_document_supported` nor a `registration_endpoint`. Its only configured client is a confidential, pre-registered OpenAI plugin client with ChatGPT callback URLs. Production preflight rejects non-ChatGPT callback URLs. As a result, Codex attempts dynamic registration and stops before browser sign-in with `Dynamic client registration not supported`.

Relevant code: `backend/src/main/java/com/know/security/OpenAiOAuthConfig.java`, `backend/src/main/java/com/know/security/OAuthResourceParameterFilter.java`, `backend/src/main/java/com/know/api/McpController.java`, `backend/src/main/java/com/know/api/OpenAiDiscoveryController.java`, and `deployment/preflight.sh`.

## Recommended approach

Implement Client ID Metadata Documents (CIMD) for the Codex CLI identity. The current MCP specification prefers CIMD and deprecates dynamic client registration (DCR). Codex selects CIMD when the server advertises `client_id_metadata_document_supported: true`, advertises token endpoint authentication method `none`, and supports its native loopback callback. The published Codex metadata document currently uses `https://chatgpt.com/oauth/codex/client.json` as its client ID and lists `http://127.0.0.1/callback` and `http://localhost/callback` without fixed ports.

Scope the first version to the Codex metadata identity unless the decision question above is answered differently. Do not advertise CIMD until the complete authorization and refresh flow works. Do not enable Spring Authorization Server's built-in OIDC client registration endpoint as a shortcut: its documented flow requires an initial `client.create` access token, which Codex's automatic registration does not have.

## Implementation sequence

1. Add a failing regression test for Codex client discovery and registration. Commit this test separately under the repository bug-fix workflow. Capture the current metadata and rejection behavior in the test, without changing production code.
2. Fetch the allowed Codex client metadata over HTTPS with bounded time, response size, and redirects. Validate its JSON structure, exact self-referential `client_id`, allowed grant and token authentication methods, and redirect URIs before using it. Reject unexpected origins, paths, hosts, URL components, or metadata. Cache or persist the validated client so authorization codes and refresh tokens remain usable after an API restart; define how metadata changes update that record without silently broadening access.
3. Register the validated identity as a public OAuth client with `none` token authentication, authorization code and refresh grants, required S256 PKCE, and the existing read scopes and consent policy. Preserve the separate confidential ChatGPT plugin client and its exact callback allow-list.
4. Add narrowly scoped loopback redirect validation for Codex. Accept an ephemeral port only when scheme, loopback host, and path match a validated URI in the client document. Keep exact redirect matching for other clients. Ensure the authorization response appends the configured `iss` to the actual accepted callback, and that token exchange checks the same redirect URI and PKCE verifier.
5. After the path works, advertise `client_id_metadata_document_supported: true` and `none` in authorization-server metadata. Keep the canonical issuer, protected-resource URI, resource indicator, and audience checks unchanged.
6. Update OAuth page copy where it incorrectly says the connection is exclusively an OpenAI plugin, while preserving account confirmation, selected read scopes, cancellation, and recovery paths. Update `docs/mcp.md`, `docs/api.md`, and `docs/roadmap.md` with the Codex OAuth instructions and manual-token alternative.
7. Commit the production fix separately from the failing regression test. Deploy only after local verification and review of the exact change set.

## Verification and acceptance

- Automated tests cover metadata discovery, valid Codex metadata, invalid or unreachable documents, mismatched client IDs, malicious redirects, wrong paths and hosts, variable loopback ports, PKCE and issuer validation, consent, token exchange, refresh, revocation, and user/category isolation.
- Existing predefined plugin OAuth and manually issued MCP tokens continue to pass their current tests and smoke flows.
- A disposable local full-stack test runs the actual Codex CLI through add or login, browser authorization, token exchange, and a read-only MCP tool call. Confirm that a restart does not break refresh or grant lookup. Do not use personal or production credentials in tests.
- Run the repository's relevant backend, security, smoke, and deployment preflight checks. Document any Linux-only verification limit separately from a functional failure.
- Confirm that `codex mcp add knowledge-base --url https://<your-host>/mcp` reaches Knowledge Base sign-in and category consent, and that a granted Codex session can call only its selected read tools.

## Interoperability findings

- Codex's implementation prefers CIMD when advertised with public-client token exchange and otherwise attempts DCR. The observed error occurs at that choice, before the app's sign-in page.
- A reported Codex issue concerns DCR scope selection; using CIMD avoids that registration path. Another concerns discovery when the MCP resource and authorization server are on different hosts; Knowledge Base serves both from the same host, so that issue does not explain the observed failure.
- Spring Authorization Server permits custom authorization-request validation, which is needed for native loopback callback ports. Keep this exception limited to the validated Codex identity.

## Sources checked on 2026-12-03

- [Codex MCP configuration and OAuth callbacks](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
- [Codex CLI client-registration implementation](https://github.com/openai/codex/blob/main/codex-rs/rmcp-client/src/oauth_client_registration.rs)
- [MCP client-registration specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration)
- [OpenAI plugin authentication guidance](https://developers.openai.com/plugins/build/auth)
- [Codex DCR scope-selection issue](https://github.com/openai/codex/issues/35253) and [cross-origin discovery issue](https://github.com/openai/codex/issues/42427)
- [Spring authorization endpoint customization](https://docs.spring.io/spring-authorization-server/reference/protocol-endpoints.html) and [dynamic registration guide](https://docs.spring.io/spring-authorization-server/reference/guides/how-to-dynamic-client-registration.html)
