import { readFileSync } from "node:fs";

const read = (file) => readFileSync(file, "utf8");
const application = read("backend/src/main/resources/application.yml");
const compose = read("compose/docker-compose.yml");
const proxy = read("deployment/Caddyfile");
const productionProxy = read("deployment/Caddyfile.cloudflare");
const popup = read("chrome-extension/popup.js");
const envExample = read(".env.example");
const authView = read("frontend/src/views/AuthView.vue");
const preflight = read("deployment/preflight.sh");
const viteConfig = read("frontend/vite.config.ts");
const developmentDocs = read("docs/development.md");
const startDevelopment = read("scripts/development-all-start.sh");
const deployProduction = read("scripts/production-web-deploy.sh");
const deployProductionNoCache = read(
  "scripts/production-web-deploy-no-cache.sh",
);
const developmentCompose = read("compose/docker-compose.dev.yml");
const productionCompose = read("compose/docker-compose.production.yml");
const iosDevelopmentCompose = read("compose/docker-compose.ios-dev.yml");
const smokeCompose = read("compose/docker-compose.smoke.yml");
const smokeTests = read("scripts/run-smoke-tests.sh");
const verifyWorkflow = read(".github/workflows/verify.yml");
const verifyTimerWebSocket = read("scripts/verify-production-timer-websocket.sh");

const checks = [
  [
    application.includes("jwt-secret: ${JWT_SECRET:}"),
    "JWT secret has no fallback value",
  ],
  [
    application.includes("password: ${DATABASE_PASSWORD:}"),
    "database password has no fallback value",
  ],
  [
    compose.includes("JWT_SECRET:?Set JWT_SECRET"),
    "Compose requires JWT_SECRET",
  ],
  [
    compose.includes("POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD"),
    "Compose requires POSTGRES_PASSWORD",
  ],
  [
    application.includes("cors-origins: ${CORS_ORIGINS:http://localhost:5177}"),
    "API CORS default is local-only",
  ],
  [
    compose.includes("CORS_ORIGINS:-http://localhost:5177"),
    "Compose CORS default is local-only",
  ],
  [
    compose.includes('DOMAIN: "${DOMAIN:-localhost}"'),
    "Compose passes the Caddy domain into the proxy",
  ],
  [
    compose.includes("127.0.0.1:${PROXY_DEV_PORT:-3000}:80"),
    "local convenience proxy port binds only to loopback",
  ],
  [
    compose.includes("127.0.0.1:${DB_DEV_PORT:-5432}:5432"),
    "local database convenience port binds only to loopback",
  ],
  [
    compose.match(
      /logging:\s*\{\s*driver:\s*json-file,\s*options:\s*\{\s*max-size:\s*"10m",\s*max-file:\s*"3"\s*\}\s*\}/g,
    )?.length === 4,
    "all Compose services use bounded JSON log rotation",
  ],
  [
    envExample.includes("chrome-extension://replace-with-extension-id"),
    "environment template requires an explicit extension origin",
  ],
  [
    !envExample.includes("chrome-extension://*"),
    "environment template does not allow all extension origins",
  ],
  [
    startDevelopment.includes("chrome_extension_origin=") &&
      startDevelopment.includes('case ",${CORS_ORIGINS:-},"'),
    "development startup preserves existing CORS origins and adds the configured extension origin",
  ],
  [
    startDevelopment.includes(
      'export COMPOSE_PROJECT_NAME="knowledge-base-dev"',
    ) &&
      startDevelopment.includes(
        "compose_args=(--project-name knowledge-base-dev",
      ),
    "development startup cannot inherit the production Compose project name",
  ],
  [
    deployProduction.includes(
      'export COMPOSE_PROJECT_NAME="knowledge-base-production"',
    ) &&
      deployProduction.includes(
        "compose_args=(--project-name knowledge-base-production",
      ),
    "production deployment uses the fixed production Compose project name",
  ],
  [
    deployProductionNoCache.includes(
      'export COMPOSE_PROJECT_NAME="knowledge-base-production"',
    ) &&
      deployProductionNoCache.includes(
        "compose_args=(--project-name knowledge-base-production",
      ),
    "no-cache production deployment uses the fixed production Compose project name",
  ],
  [
    compose.includes("image: knowledge-base-api:${KNOWLEDGE_BASE_IMAGE_TAG:-latest}") &&
      compose.includes("image: knowledge-base-web:${KNOWLEDGE_BASE_IMAGE_TAG:-latest}"),
    "Compose image tags can be set per build",
  ],
  [
    [deployProduction, deployProductionNoCache].every(
      (script) =>
        script.includes('image_tag="$(git rev-parse --short=12 HEAD)"') &&
        script.includes('export KNOWLEDGE_BASE_IMAGE_TAG="$image_tag"') &&
        script.includes('docker tag "$image:$image_tag" "$image:latest"'),
    ),
    "production deployments tag images with the git commit they were built from",
  ],
  [
    [deployProduction, deployProductionNoCache].every((script) =>
      script.includes("./scripts/prune-production-images.sh"),
    ),
    "production deployments prune old commit-tagged images",
  ],
  [
    smokeCompose.includes("image: knowledge-base-api:test-only") &&
      smokeCompose.includes("image: knowledge-base-web:test-only"),
    "smoke and board E2E stacks build test-only images, never production tags",
  ],
  [
    developmentCompose.startsWith("name: knowledge-base-dev\n") &&
      productionCompose.startsWith("name: knowledge-base-production\n"),
    "Compose overlays default to isolated development and production project names",
  ],
  [
    iosDevelopmentCompose.includes("IOS_LAN_API_BIND_ADDRESS:-0.0.0.0") &&
      iosDevelopmentCompose.includes("api:"),
    "iPhone development overlay exposes only the API with an explicit bind setting",
  ],
  [
    startDevelopment.includes("IOS_LAN_API:-0") &&
      startDevelopment.includes("compose/docker-compose.ios-dev.yml"),
    "iPhone LAN API exposure is opt-in during development startup",
  ],
  [
    developmentCompose.includes("  extension:") &&
      developmentCompose.includes(
        '127.0.0.1:${EXTENSION_DEV_PORT:-23127}:23127',
      ) &&
      developmentCompose.includes("../chrome-extension/.output:/app/.output") &&
      developmentCompose.includes("restart: unless-stopped") &&
      startDevelopment.includes("up -d --force-recreate api web extension proxy"),
    "extension development server is Compose-managed with a stable port, output mount, and restart policy",
  ],
  [proxy.includes("Content-Security-Policy"), "proxy emits CSP"],
  [
    proxy.includes("ws://localhost:* ws://127.0.0.1:*"),
    "proxy CSP permits local Vite hot-reload websockets only on loopback hosts",
  ],
  [proxy.includes("Permissions-Policy"), "proxy emits Permissions-Policy"],
  [
    !popup.includes("innerHTML"),
    "extension popup does not interpolate API data into innerHTML",
  ],
  [
    proxy.includes("{$DOMAIN:localhost}") && proxy.includes(":80 {"),
    "proxy supports the configured domain with a local listener fallback",
  ],
  [
    proxy.includes("redir @production https://{host}{uri} permanent"),
    "non-local production HTTP traffic redirects to HTTPS",
  ],
  [
    application.includes("google-client-id: ${GOOGLE_CLIENT_ID:}"),
    "Google client ID has no secret fallback",
  ],
  [
    authView.includes("/auth/google") &&
      authView.includes("JSON.stringify({ idToken })"),
    "web authentication sends Google credentials to the backend verifier",
  ],
  [
    proxy.includes("https://accounts.google.com/gsi/client"),
    "proxy CSP permits the Google Identity Services client",
  ],
  [
    productionProxy.includes("https://static.cloudflareinsights.com") &&
      productionProxy.includes("https://cloudflareinsights.com"),
    "production proxy CSP permits Cloudflare Web Analytics",
  ],
  [
    preflight.includes("DOMAIN must be the real production hostname") &&
      preflight.includes("CORS_ORIGINS must include https://${DOMAIN}"),
    "deployment preflight rejects local domains and incomplete production CORS",
  ],
  [
    /host:\s*["']0\.0\.0\.0["']/.test(viteConfig) &&
      /port:\s*5177/.test(viteConfig) &&
      /strictPort:\s*true/.test(viteConfig),
    "Vite hot reload binds to the documented memorable remote-development port",
  ],
  [
    /proxy:\s*\{\s*["']\/api["']:\s*\{\s*target:\s*["']http:\/\/localhost:8080["']/.test(
      viteConfig,
    ),
    "Vite hot reload proxies API requests to the local backend",
  ],
  [
    /["']\/ws["']:\s*\{\s*target:\s*["']ws:\/\/localhost:8080["'],\s*ws:\s*true/.test(
      viteConfig,
    ),
    "Vite hot reload proxies timer WebSockets to the local backend",
  ],
  ...[
    ["local proxy", proxy],
    ["production proxy", productionProxy],
  ].map(([name, caddyfile]) => [
    /handle \/ws\/\* \{\s*reverse_proxy api:8080\s*\}/.test(caddyfile),
    `${name} routes timer WebSockets to the API`,
  ]),
  ...[
    ["local proxy", proxy],
    ["production proxy", productionProxy],
  ].map(([name, caddyfile]) => [
    /handle \/mcp \{\s*reverse_proxy api:8080\s*\}/.test(caddyfile),
    `${name} routes MCP requests to the API`,
  ]),
  [
    /proxy-cloudflare:[\s\S]*\.\.\/deployment\/Caddyfile\.cloudflare:\/etc\/caddy\/Caddyfile/.test(
      smokeCompose,
    ) && smokeTests.includes("services+=(web proxy proxy-cloudflare)"),
    "full-stack smoke runs the production Cloudflare proxy config",
  ],
  [
    smokeTests.includes('for proxy_port in "$PROXY_HTTP_PORT" "$PROXY_CLOUDFLARE_PORT"; do') &&
      smokeTests.includes(
        'node scripts/check-timer-websocket.mjs "http://localhost:${proxy_port}" --round-trip',
      ),
    "full-stack smoke exercises the timer WebSocket through both proxies",
  ],
  ...[
    ["production deploy", deployProduction],
    ["no-cache production deploy", deployProductionNoCache],
  ].map(([name, script]) => [
    script.includes("./scripts/verify-production-timer-websocket.sh"),
    `${name} fails when the public timer WebSocket does not reach the API`,
  ]),
  [
    verifyTimerWebSocket.includes('public_url="https://${DOMAIN}"') &&
      verifyTimerWebSocket.includes('node scripts/check-timer-websocket.mjs "$public_url"'),
    "post-deploy timer WebSocket check targets the public domain",
  ],
  [
    preflight.includes("typeof WebSocket"),
    "preflight requires a Node.js with WebSocket before replacing containers",
  ],
  [
    /smoke:[\s\S]*setup-node@v4[\s\S]*node-version: 22[\s\S]*run-smoke-tests\.sh/.test(verifyWorkflow) &&
      verifyWorkflow.includes("deployment/Caddyfile.cloudflare:/configs/deployment.cloudflare.Caddyfile:ro"),
    "CI validates the Cloudflare proxy config and runs smoke with Node 22",
  ],
  [
    read("scripts/run-timer-websocket-e2e.sh").includes("proxy-cloudflare") &&
      read("scripts/run-timer-websocket-e2e.sh").includes("npm run test:timer:e2e") &&
      verifyWorkflow.includes("./scripts/run-timer-websocket-e2e.sh"),
    "CI runs the browser timer WebSocket acceptance behind the production proxy config",
  ],
  [
    developmentDocs.includes("http://localhost:3000") &&
      developmentDocs.includes("0.0.0.0:5177") &&
      developmentDocs.includes("ssh -L 3000:localhost:3000"),
    "development documentation covers proxied and standalone hot-reload access",
  ],
];

for (const [passed, description] of checks)
  if (!passed) throw new Error(`Security contract failed: ${description}`);
console.log(`Security contract passed (${checks.length} checks)`);
