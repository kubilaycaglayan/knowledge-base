import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";

const port = process.env.API_DEV_PORT || "8080";
const baseUrl = process.env.OPENAI_OAUTH_ISSUER || `http://localhost:${port}`;
const resource = `${baseUrl}/mcp`;
const clientId = process.env.OPENAI_OAUTH_CLIENT_ID || "knowledge-base-openai-smoke";
const clientSecret = process.env.OPENAI_OAUTH_CLIENT_SECRET || "local-smoke-openai-client-secret-not-for-production";
const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
const domainChallenge = process.env.OPENAI_DOMAIN_CHALLENGE || "knowledge-base-openai-smoke-challenge";
const cookies = new Map();

function rememberCookies(response) {
  const setCookies = response.headers.getSetCookie?.()
    ?? [response.headers.get("set-cookie")].filter(Boolean);
  for (const header of setCookies) {
    const [pair] = header.split(";", 1);
    const separator = pair.indexOf("=");
    if (separator < 1) continue;
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (name === "SESSION") {
      assert.match(header, /;\s*Secure(?:;|$)/i, "SESSION cookie must be Secure");
      assert.match(header, /;\s*HttpOnly(?:;|$)/i, "SESSION cookie must be HttpOnly");
      assert.match(header, /;\s*SameSite=Lax(?:;|$)/i, "SESSION cookie must use SameSite=Lax");
    }
    if (/max-age=0/i.test(header)) cookies.delete(name);
    else cookies.set(name, value);
  }
}

async function request(url, options = {}) {
  const headers = new Headers(options.headers ?? {});
  if (cookies.size > 0 && !headers.has("cookie")) {
    headers.set("cookie", [...cookies].map(([name, value]) => `${name}=${value}`).join("; "));
  }
  const response = await fetch(url, { ...options, headers, redirect: "manual" });
  rememberCookies(response);
  return response;
}

function decodeHtml(value) {
  return value.replaceAll("&quot;", '"').replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

function attributes(tag) {
  const result = {};
  for (const [, name, doubleQuoted, singleQuoted, unquoted] of tag.matchAll(
    /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g,
  )) {
    result[name.toLowerCase()] = decodeHtml(doubleQuoted ?? singleQuoted ?? unquoted ?? "");
  }
  return result;
}

function inputValues(html) {
  return [...html.matchAll(/<input\b[^>]*>/gi)].map(([tag]) => attributes(tag));
}

function field(html, name) {
  const found = inputValues(html).find((input) => input.name === name);
  assert.ok(found, `OAuth form did not contain ${name}`);
  return found.value ?? "";
}

function formBody(values) {
  return new URLSearchParams(values).toString();
}

function pkcePair() {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

async function createAccount(label) {
  const email = `oauth-${label}-${randomUUID()}@example.com`;
  const password = "e2e-OAuth-Password-2026";
  const response = await request(`${baseUrl}/api/v1/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200, `Could not register isolated ${label} OAuth test account`);
  const payload = await response.json();
  assert.ok(payload.token, "Registration response did not contain a Knowledge Base JWT");
  return { email, password, token: payload.token };
}

async function getConsentPage(email, password, scopes, state, challenge, switchFrom = null) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    resource,
    scope: scopes.join(" "),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  let response = await request(`${baseUrl}/oauth2/authorize?${params}`);

  for (let redirects = 0; redirects < 12; redirects += 1) {
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const next = new URL(response.headers.get("location"), baseUrl);
      if (next.pathname === "/connect/openai/login") {
        const loginPage = await request(next);
        assert.equal(loginPage.status, 200, "OAuth password login page did not load");
        assert.ok(cookies.has("SESSION"), "OAuth login flow did not issue the Spring Session cookie");
        const loginHtml = await loginPage.text();
        const csrf = field(loginHtml, "_csrf");
        const previousSession = [...cookies].find(([name]) => name === "SESSION")?.[1];
        const loginResponse = await request(`${baseUrl}/connect/openai/login`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
          },
          body: formBody({ email, password, _csrf: csrf }),
        });
        assert.equal(loginResponse.status, 200, "OAuth password login did not return an explicit continuation");
        const currentSession = [...cookies].find(([name]) => name === "SESSION")?.[1];
        if (previousSession && currentSession) {
          assert.notEqual(currentSession, previousSession, "OAuth login did not rotate its session ID");
        }
        const loginContinuation = await loginResponse.json();
        assert.ok(loginContinuation.authorizationUrl, "OAuth login omitted its continuation URL");
        response = await request(new URL(loginContinuation.authorizationUrl, baseUrl));
        continue;
      }
      if (next.pathname === "/oauth2/authorize") {
        response = await request(next);
        continue;
      }
      if (next.pathname === "/oauth-account") {
        const page = await request(`${baseUrl}/connect/openai/account`);
        assert.equal(page.status, 200, "Account confirmation did not load");
        const html = await page.text();
        assert.ok(html.includes(switchFrom ?? email), "Account confirmation showed the wrong Knowledge Base user");
        assert.match(html, /Switch account/);
        const action = switchFrom ? "switch" : "continue";
        switchFrom = null;
        const confirmation = await request(`${baseUrl}/connect/openai/account`, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            ...(action === "continue" ? { accept: "application/json" } : {}),
          },
          body: formBody({ _csrf: field(html, "_csrf"), action }),
        });
        if (action === "continue") {
          assert.equal(confirmation.status, 200, "Account choice did not return an explicit continuation");
          const continuation = await confirmation.json();
          assert.ok(continuation.authorizationUrl, "Account choice omitted its continuation URL");
          response = await request(new URL(continuation.authorizationUrl, baseUrl));
        } else {
          assert.equal(confirmation.status, 302);
          response = confirmation;
        }
        continue;
      }
      if (next.pathname === "/connect/openai/consent") {
        response = await request(next);
        const consentHtml = await response.text();
        assert.equal(response.status, 200,
          `OAuth consent page did not load for state ${state} at ${next.href}: ${consentHtml}`);
        return consentHtml;
      }
      throw new Error(`Unexpected OAuth redirect: ${next.pathname}`);
    }
    throw new Error(`OAuth authorization stopped before consent (HTTP ${response.status})`);
  }
  throw new Error("OAuth authorization exceeded the redirect limit");
}

async function authorizeAndExchange(account, scopes, selectedScopes, { invalidVerifier = false, switchFrom = null } = {}) {
  const state = randomBytes(24).toString("base64url");
  const { verifier, challenge } = pkcePair();
  const consentHtml = await getConsentPage(account.email, account.password, scopes, state, challenge, switchFrom);
  const renderedScopes = inputValues(consentHtml)
    .filter((input) => input.name === "scope" && input.checked !== undefined)
    .map((input) => input.value);
  for (const scope of scopes) assert.ok(renderedScopes.includes(scope), `Consent omitted requested scope ${scope}`);
  assert.match(consentHtml, /Choose the read-only categories/);

  const consentBody = new URLSearchParams({
    _csrf: field(consentHtml, "_csrf"),
    client_id: field(consentHtml, "client_id"),
    state: field(consentHtml, "state"),
    user_oauth_approval: "true",
  });
  for (const scope of selectedScopes) consentBody.append("scope", scope);
  const consentResponse = await request(`${baseUrl}/oauth2/authorize`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: consentBody,
  });
  assert.equal(consentResponse.status, 302, "Consent did not return an authorization code");
  const callback = new URL(consentResponse.headers.get("location"));
  assert.equal(callback.searchParams.get("state"), state, "OAuth state did not survive the callback");
  assert.equal(callback.searchParams.get("iss"), baseUrl, "OAuth callback did not include the configured issuer");
  const code = callback.searchParams.get("code");
  assert.ok(code, `OAuth callback did not contain an authorization code (error=${callback.searchParams.get("error")})`);

  const submittedVerifier = invalidVerifier ? randomBytes(48).toString("base64url") : verifier;
  const tokenResponse = await exchangeAuthorizationCode(code, submittedVerifier);
  const tokenBody = await tokenResponse.text();
  if (invalidVerifier) {
    assert.equal(tokenResponse.status, 400, `Wrong PKCE verifier was accepted: ${tokenBody}`);
    assert.equal(JSON.parse(tokenBody).error, "invalid_grant");
    return null;
  }
  assert.equal(tokenResponse.status, 200, `Code exchange failed: ${tokenBody}`);
  return { ...JSON.parse(tokenBody), authorizationCode: code, codeVerifier: verifier };
}

async function exchangeAuthorizationCode(code, verifier, target = resource) {
  return fetch(`${baseUrl}/oauth2/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: formBody({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: target,
    }),
  });
}

async function exchangeRefresh(refreshToken, target = resource, scope = null) {
  const values = { grant_type: "refresh_token", refresh_token: refreshToken };
  if (target) values.resource = target;
  if (scope) values.scope = scope;
  return fetch(`${baseUrl}/oauth2/token`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: formBody(values),
  });
}

async function revokeOAuthToken(token, tokenTypeHint = null) {
  const values = { token };
  if (tokenTypeHint) values.token_type_hint = tokenTypeHint;
  return fetch(`${baseUrl}/oauth2/revoke`, {
    method: "POST",
    headers: {
      authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: formBody(values),
  });
}

async function mcp(token, method = "tools/list", params = {}) {
  const headers = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(resource, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method, params }),
  });
}

async function main() {
  assert.equal(process.env.OPENAI_OAUTH_ENABLED, "true", "Smoke environment must enable isolated OAuth");
  const challengeResponse = await request(`${baseUrl}/.well-known/openai-apps-challenge`);
  assert.equal(challengeResponse.status, 200);
  assert.equal(await challengeResponse.text(), domainChallenge, "Domain challenge endpoint did not return exact plain text");
  const serverMetadata = await request(`${baseUrl}/.well-known/oauth-authorization-server`);
  assert.equal(serverMetadata.status, 200);
  const metadata = await serverMetadata.json();
  assert.equal(metadata.issuer, baseUrl);
  assert.ok(metadata.code_challenge_methods_supported.includes("S256"));
  assert.equal(metadata.authorization_response_iss_parameter_supported, true);
  const resourceMetadata = await request(`${baseUrl}/.well-known/oauth-protected-resource`);
  assert.equal(resourceMetadata.status, 200);
  const resourceMetadataBody = await resourceMetadata.json();
  assert.equal(resourceMetadataBody.resource, resource);
  const pathSuffixedResourceMetadata = await request(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
  assert.equal(pathSuffixedResourceMetadata.status, 200);
  assert.deepEqual(await pathSuffixedResourceMetadata.json(), resourceMetadataBody,
    "RFC 9728 path-suffixed protected-resource metadata must match the canonical metadata");

  const invalidResource = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    resource: `${baseUrl}/wrong-resource`,
    scope: "kb:notes:read",
    state: "invalid-resource-e2e",
    code_challenge: "invalid-resource-challenge",
    code_challenge_method: "S256",
  });
  const invalidTarget = await request(`${baseUrl}/oauth2/authorize?${invalidResource}`);
  assert.equal(invalidTarget.status, 400, "Authorization accepted a different resource identifier");
  assert.equal((await invalidTarget.json()).error, "invalid_target");

  const invalidRedirect = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "https://attacker.example/callback",
    resource,
    scope: "kb:notes:read",
    state: "invalid-redirect-e2e",
    code_challenge: "invalid-redirect-challenge",
    code_challenge_method: "S256",
  });
  const invalidCallback = await request(`${baseUrl}/oauth2/authorize?${invalidRedirect}`);
  assert.equal(invalidCallback.status, 400, "Authorization accepted a callback outside the registered redirect allow-list");

  assert.equal((await mcp()).status, 401, "MCP accepted a request with no access token");
  assert.equal((await mcp("not-a-signed-jwt")).status, 401, "MCP accepted a malformed access token");
  const directConsent = await request(`${baseUrl}/connect/openai/consent?client_id=${clientId}&state=direct-consent&scope=kb%3Anotes%3Aread`);
  assert.equal(directConsent.status, 302, "Anonymous direct consent access was not redirected to OAuth login");
  assert.equal(new URL(directConsent.headers.get("location"), baseUrl).pathname, "/connect/openai/login");

  const owner = await createAccount("owner");
  const other = await createAccount("other");
  const otherNoteResponse = await request(`${baseUrl}/api/v1/notes`, {
    method: "POST", headers: { authorization: `Bearer ${other.token}`, "content-type": "application/json" },
    body: JSON.stringify({ title: "Other account OAuth isolation",
      content: '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"private-other-account"}]}]}',
      contentText: "private-other-account" }),
  });
  assert.equal(otherNoteResponse.status, 200);
  const otherNoteId = (await otherNoteResponse.json()).id;
  const deniedState = randomBytes(24).toString("base64url");
  const deniedPage = await getConsentPage(owner.email, owner.password, ["kb:notes:read"], deniedState, pkcePair().challenge);
  const cancelForm = [...deniedPage.matchAll(/<form[^>]*>([\s\S]*?)<\/form>/g)]
    .find((match) => match[1].includes("Cancel connection"))?.[1];
  assert.ok(cancelForm, "Consent must offer cancellation");
  const cancelFields = Object.fromEntries(inputValues(cancelForm).map(({ name, value }) => [name, value]));
  assert.equal(cancelFields.scope, undefined, "Cancellation must not submit checked scopes");
  const denial = await request(`${baseUrl}/oauth2/authorize`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: formBody({ ...cancelFields, user_oauth_approval: "false" }),
  });
  assert.equal(denial.status, 302);
  const deniedCallback = new URL(denial.headers.get("location"));
  assert.equal(deniedCallback.searchParams.get("error"), "access_denied");
  assert.equal(deniedCallback.searchParams.has("code"), false);
  assert.equal(deniedCallback.searchParams.get("state"), deniedState);
  const authorization = await authorizeAndExchange(owner, ["kb:notes:read", "kb:logs:read"], ["kb:notes:read"]);
  const claims = JSON.parse(Buffer.from(authorization.access_token.split(".")[1], "base64url").toString("utf8"));
  assert.equal(claims.iss, baseUrl);
  assert.equal(claims.aud, resource);
  assert.deepEqual(claims.scope, ["kb:notes:read"]);
  assert.equal(claims.exp - claims.iat, 900, "Access token lifetime is not 15 minutes");

  const toolsResponse = await mcp(authorization.access_token);
  assert.equal(toolsResponse.status, 200);
  const toolNames = (await toolsResponse.json()).result.tools.map(({ name }) => name).sort();
  assert.deepEqual(toolNames, ["note_get", "notes_list", "search"]);
  const oauthOnRest = await request(`${baseUrl}/api/v1/notes`, {
    headers: { authorization: `Bearer ${authorization.access_token}` },
  });
  assert.equal(oauthOnRest.status, 401, "OAuth MCP access token was accepted by the REST API");
  const foreignNote = await mcp(authorization.access_token, "tools/call",
    { name: "note_get", arguments: { noteId: otherNoteId } });
  assert.equal(foreignNote.status, 200);
  const foreignNoteResult = await foreignNote.json();
  assert.ok(foreignNoteResult.error, "Owner OAuth token read another user's note");
  assert.equal(foreignNoteResult.result, undefined);
  const ownerNotes = await mcp(authorization.access_token, "tools/call",
    { name: "notes_list", arguments: {} });
  assert.equal(ownerNotes.status, 200);
  assert.ok(!JSON.stringify(await ownerNotes.json()).includes(otherNoteId),
    "Owner OAuth token listed another user's note");
  const deniedCategory = await mcp(authorization.access_token, "tools/call",
    { name: "logs_list", arguments: {} });
  assert.equal(deniedCategory.status, 200);
  assert.ok((await deniedCategory.json()).error,
    "OAuth token called a tool outside its approved categories");

  const ownerConnections = await request(`${baseUrl}/api/v1/openai-connections`, {
    headers: { authorization: `Bearer ${owner.token}` },
  });
  assert.equal(ownerConnections.status, 200);
  const ownerGrants = await ownerConnections.json();
  assert.equal(ownerGrants.length, 1);
  assert.match(ownerGrants[0].scopes, /kb:notes:read/);
  const grantId = ownerGrants[0].id;
  const label = await request(`${baseUrl}/api/v1/openai-connections/${grantId}/label`, {
    method: "PATCH", headers: { authorization: `Bearer ${owner.token}`, "content-type": "application/json" },
    body: JSON.stringify({ label: "  Work OpenAI  " }),
  });
  assert.equal(label.status, 204);
  const labeled = await request(`${baseUrl}/api/v1/openai-connections`, { headers: { authorization: `Bearer ${owner.token}` } });
  assert.equal((await labeled.json())[0].label, "Work OpenAI");
  const foreignLabel = await request(`${baseUrl}/api/v1/openai-connections/${grantId}/label`, {
    method: "PATCH", headers: { authorization: `Bearer ${other.token}`, "content-type": "application/json" },
    body: JSON.stringify({ label: "Stolen" }),
  });
  assert.equal(foreignLabel.status, 404);
  const signOut = await request(`${baseUrl}/api/v1/openai-connections/browser-session`, {
    method: "DELETE", headers: { authorization: `Bearer ${owner.token}` },
  });
  assert.equal(signOut.status, 204);
  const browserAccountAfterSignOut = await request(`${baseUrl}/connect/openai/account`);
  assert.equal(browserAccountAfterSignOut.status, 302,
    "Signing out left the OAuth browser session authenticated");
  assert.equal(new URL(browserAccountAfterSignOut.headers.get("location"), baseUrl).pathname,
    "/connect/openai/login");
  assert.equal(cookies.has("SESSION"), false,
    "Signing out did not expire the OAuth SESSION cookie");
  assert.equal((await mcp(authorization.access_token)).status, 200, "Signing out revoked an existing connection");
  const otherConnections = await request(`${baseUrl}/api/v1/openai-connections`, {
    headers: { authorization: `Bearer ${other.token}` },
  });
  assert.deepEqual(await otherConnections.json(), [], "Another user could see the owner's OAuth grant");
  const foreignRevoke = await request(`${baseUrl}/api/v1/openai-connections/${grantId}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${other.token}` },
  });
  assert.equal(foreignRevoke.status, 404, "Another user could revoke the owner's OAuth grant");

  const wrongResourceRefresh = await exchangeRefresh(authorization.refresh_token, `${baseUrl}/wrong-resource`);
  assert.equal(wrongResourceRefresh.status, 400, "Refresh accepted a different resource identifier");
  const rotatedResponse = await exchangeRefresh(authorization.refresh_token, null);
  const rotatedBody = await rotatedResponse.text();
  assert.equal(rotatedResponse.status, 200, `Refresh without a resource identifier failed: ${rotatedBody}`);
  const rotated = JSON.parse(rotatedBody);
  assert.notEqual(rotated.refresh_token, authorization.refresh_token, "Refresh token did not rotate");
  const replayResponse = await exchangeRefresh(authorization.refresh_token);
  assert.equal(replayResponse.status, 400, "Replayed refresh token was accepted");
  assert.equal((await mcp(rotated.access_token)).status, 401, "Refresh replay did not revoke the grant");

  const secondAuthorization = await authorizeAndExchange(owner, ["kb:logs:read"], ["kb:logs:read"]);
  const logTools = await mcp(secondAuthorization.access_token);
  assert.equal(logTools.status, 200);
  assert.deepEqual((await logTools.json()).result.tools.map(({ name }) => name).sort(), ["logs_list", "search"]);
  const secondGrant = await request(`${baseUrl}/api/v1/openai-connections`, {
    headers: { authorization: `Bearer ${owner.token}` },
  });
  assert.equal(secondGrant.status, 200);
  const grants = await secondGrant.json();
  assert.equal(grants.length, 1);
  const revoked = await request(`${baseUrl}/api/v1/openai-connections/${grants[0].id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${owner.token}` },
  });
  assert.equal(revoked.status, 200);
  assert.equal((await mcp(secondAuthorization.access_token)).status, 401, "Explicit grant revocation did not invalidate MCP access");
  const reconsentState = randomBytes(24).toString("base64url");
  const reconsentChallenge = pkcePair().challenge;
  const reconsentPage = await getConsentPage(owner.email, owner.password, ["kb:logs:read"],
    reconsentState, reconsentChallenge);
  assert.match(reconsentPage, /Approve selected access/, "Revoking a connection did not require fresh consent");

  await authorizeAndExchange(owner, ["kb:boards:read"], ["kb:boards:read"], { invalidVerifier: true });

  const replayAuthorization = await authorizeAndExchange(owner, ["kb:activity:read"], ["kb:activity:read"]);
  assert.equal((await mcp(replayAuthorization.access_token)).status, 200);
  const codeReplay = await exchangeAuthorizationCode(replayAuthorization.authorizationCode, replayAuthorization.codeVerifier);
  const replayBody = await codeReplay.json();
  assert.equal(codeReplay.status, 400, "Authorization code replay was accepted");
  assert.equal(replayBody.error, "invalid_grant", "Code replay did not use the OAuth invalid_grant response");
  assert.equal((await mcp(replayAuthorization.access_token)).status, 401, "Authorization code replay did not revoke the previously issued access token");

  const switched = await authorizeAndExchange(other, ["kb:boards:read"],
    ["kb:boards:read"], { switchFrom: owner.email });
  const switchedConnections = await request(`${baseUrl}/api/v1/openai-connections`, { headers: { authorization: `Bearer ${other.token}` } });
  assert.equal((await switchedConnections.json()).length, 1, "Switching did not create a grant for the selected user");
  assert.equal((await mcp(switched.access_token)).status, 200, "Switched account could not use its grant");
  const otherNotesGrant = await authorizeAndExchange(other, ["kb:notes:read"], ["kb:notes:read"]);
  const switchedNote = await mcp(otherNotesGrant.access_token, "tools/call",
    { name: "note_get", arguments: { noteId: otherNoteId } });
  assert.equal(switchedNote.status, 200);
  assert.equal(JSON.parse((await switchedNote.json()).result.content[0].text).id, otherNoteId,
    "Switched OAuth token did not read its own note");
  const wideGrant = await authorizeAndExchange(other, ["kb:notes:read", "kb:logs:read"],
    ["kb:notes:read", "kb:logs:read"]);
  const narrowRefresh = await exchangeRefresh(wideGrant.refresh_token, resource, "kb:notes:read");
  assert.equal(narrowRefresh.status, 200, "OAuth did not issue a reduced-scope refresh token response");
  const narrowToken = (await narrowRefresh.json()).access_token;
  const narrowClaims = JSON.parse(Buffer.from(narrowToken.split(".")[1], "base64url").toString("utf8"));
  assert.deepEqual(narrowClaims.scope, ["kb:notes:read"]);
  const narrowTools = await mcp(narrowToken);
  assert.equal(narrowTools.status, 200);
  assert.deepEqual((await narrowTools.json()).result.tools.map(({ name }) => name).sort(),
    ["note_get", "notes_list", "search"], "Reduced-scope token retained access to the original wider grant");
  const deniedNarrowCall = await mcp(narrowToken, "tools/call",
    { name: "logs_list", arguments: {} });
  assert.equal(deniedNarrowCall.status, 200);
  assert.ok((await deniedNarrowCall.json()).error,
    "Reduced-scope token called a tool from the original wider grant");

  cookies.clear();
  const revocableOwner = await createAccount("revoke");
  const revocable = await authorizeAndExchange(revocableOwner, ["kb:notes:read"], ["kb:notes:read"]);
  assert.equal((await mcp(revocable.access_token)).status, 200);
  const beforeRevokeConnections = await (await request(`${baseUrl}/api/v1/openai-connections`,
    { headers: { authorization: `Bearer ${revocableOwner.token}` } })).json();
  assert.equal(beforeRevokeConnections.length, 1);
  const revocableGrantId = beforeRevokeConnections[0].id;
  const accessOnlyRevoke = await revokeOAuthToken(revocable.access_token, "access_token");
  assert.equal(accessOnlyRevoke.status, 200, "OAuth access-token revocation failed");
  assert.equal((await mcp(revocable.access_token)).status, 401,
    "Access token invalidated via /oauth2/revoke was still accepted by MCP");
  const afterAccessRevokeConnections = await (await request(`${baseUrl}/api/v1/openai-connections`,
    { headers: { authorization: `Bearer ${revocableOwner.token}` } })).json();
  assert.ok(afterAccessRevokeConnections.some((item) => item.id === revocableGrantId),
    "Access-token-only revocation hid a grant whose refresh token is still active");
  const refreshedAfterAccessRevokeResponse = await exchangeRefresh(revocable.refresh_token, resource);
  assert.equal(refreshedAfterAccessRevokeResponse.status, 200,
    "Active refresh token failed after access-token-only revocation");
  const refreshedAfterAccessRevoke = await refreshedAfterAccessRevokeResponse.json();
  assert.equal((await mcp(refreshedAfterAccessRevoke.access_token)).status, 200);
  const refreshRevoke = await revokeOAuthToken(refreshedAfterAccessRevoke.refresh_token, "refresh_token");
  assert.equal(refreshRevoke.status, 200, "OAuth refresh-token revocation failed");
  assert.equal((await mcp(refreshedAfterAccessRevoke.access_token)).status, 401,
    "Access token remained valid on MCP after refresh-token revocation via /oauth2/revoke");
  const afterRefreshRevokeConnections = await (await request(`${baseUrl}/api/v1/openai-connections`,
    { headers: { authorization: `Bearer ${revocableOwner.token}` } })).json();
  assert.equal(afterRefreshRevokeConnections.some((item) => item.id === revocableGrantId), false,
    "Grant invalidated via /oauth2/revoke still appeared as an active connection");
  const labelRevoked = await request(`${baseUrl}/api/v1/openai-connections/${revocableGrantId}/label`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${revocableOwner.token}`, "content-type": "application/json" },
    body: JSON.stringify({ label: "Should fail" }),
  });
  assert.equal(labelRevoked.status, 404, "Revoked OAuth grant could still be labeled");
  assert.equal((await exchangeRefresh(refreshedAfterAccessRevoke.refresh_token, resource)).status, 400,
    "Revoked refresh token was still accepted");

  console.log("OpenAI OAuth E2E passed: discovery (canonical + RFC 9728 path-suffixed), challenge, redirect allow-list, valid and invalid PKCE, session login, consent guard/scope binding, issuer/audience, MCP authentication and scope enforcement, owner isolation, reduced-scope refresh, refresh rotation/replay, /oauth2/revoke access and refresh invalidation, authorization-code replay revocation, and explicit grant revocation.");
}

await main();
