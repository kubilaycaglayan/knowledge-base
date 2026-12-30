<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { routeLocationKey, routerKey } from "vue-router";
import AuthView from "./AuthView.vue";
import { vBackdropClose } from "../lib/backdrop-close";
import { vDialogFocus } from "../lib/dialog-focus";
import { isDarkTheme, theme, toggleLightDarkTheme } from "../lib/theme";
import chatgptWidgetDemoLight from "../assets/landing/chatgpt-widget-demo-light.webp";
import chatgptWidgetDemoDark from "../assets/landing/chatgpt-widget-demo-dark.webp";
import oauthMcpQuery from "../assets/landing/oauth-mcp-query.png";
import projectProgressionLight from "../assets/landing/project-progression-light.png";
import projectProgressionDark from "../assets/landing/project-progression-dark.png";

type LightboxImage = {
  src: string;
  alt: string;
  width: number;
  height: number;
};

const props = withDefaults(defineProps<{ initialSignInOpen?: boolean }>(), {
  initialSignInOpen: false,
});
const emit = defineEmits<{ authenticated: [] }>();
const route = inject(routeLocationKey, undefined);
const router = inject(routerKey, undefined);

const heroShotAlt =
  "ChatGPT invoking Recall Personal Knowledge Base via MCP and rendering an interactive weekly hours bar chart and category breakdown";
const chartAlt =
  "Sample multi-month project progression, daily cadence, and cross-stream dependency chart synthesized by an AI agent from Knowledge Base MCP tools";
const oauthShotAlt =
  "ChatGPT connecting to the Knowledge Base MCP server over OAuth 2.0 and querying monthly tracked hours";

const darkMode = computed(() => isDarkTheme(theme.value));
const activeHeroImg = computed(() =>
  darkMode.value ? chatgptWidgetDemoDark : chatgptWidgetDemoLight,
);
const activeChartImg = computed(() =>
  darkMode.value ? projectProgressionDark : projectProgressionLight,
);
const signInOpen = ref(props.initialSignInOpen);
const lightboxImage = ref<LightboxImage | null>(null);
const modalActive = computed(
  () => signInOpen.value || Boolean(lightboxImage.value),
);

watch(
  () => props.initialSignInOpen,
  (open) => {
    signInOpen.value = open;
  },
);

let scrollLocked = false;
let previousHtmlOverflow = "";
let previousHtmlPaddingRight = "";

function unlockScroll() {
  if (!scrollLocked || typeof document === "undefined") return;
  const root = document.documentElement;
  root.style.overflow = previousHtmlOverflow;
  root.style.paddingRight = previousHtmlPaddingRight;
  scrollLocked = false;
}

watch(
  modalActive,
  (active) => {
    if (typeof document === "undefined") return;
    if (active) {
      if (scrollLocked) return;
      const root = document.documentElement;
      previousHtmlOverflow = root.style.overflow;
      previousHtmlPaddingRight = root.style.paddingRight;
      const beforeWidth = document.body.clientWidth;
      root.style.overflow = "hidden";
      const widthDelta = document.body.clientWidth - beforeWidth;
      if (widthDelta > 0) {
        root.style.paddingRight = `${widthDelta}px`;
      }
      scrollLocked = true;
    } else {
      unlockScroll();
    }
  },
  { immediate: true },
);

function openSignIn() {
  lightboxImage.value = null;
  signInOpen.value = true;
}

function closeSignIn() {
  signInOpen.value = false;
}

function openLightbox(src: string, alt: string, width: number, height: number) {
  signInOpen.value = false;
  lightboxImage.value = { src, alt, width, height };
}

function closeLightbox() {
  lightboxImage.value = null;
}

function handleBrandClick() {
  if (router && route && (route.path !== "/" || route.hash)) {
    void router.push("/");
  }
  const prefersReduced =
    typeof window !== "undefined" &&
    Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  window.scrollTo({ top: 0, behavior: prefersReduced ? "auto" : "smooth" });
}

function handleKeydown(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  if (lightboxImage.value) closeLightbox();
  else if (signInOpen.value) closeSignIn();
}

onMounted(() => {
  document.addEventListener("keydown", handleKeydown);
});

onBeforeUnmount(() => {
  document.removeEventListener("keydown", handleKeydown);
  unlockScroll();
});
</script>

<template>
  <div
    class="landing-root"
    :class="{ 'is-dark': darkMode }"
    :data-landing-theme="theme"
  >
    <div
      class="landing-page"
      :inert="modalActive ? '' : undefined"
      :aria-hidden="modalActive ? 'true' : undefined"
    >
      <a class="dashboard-skip" href="#main-content">Skip to content</a>

      <!-- 1. Workspace Header -->
      <header class="topbar">
        <div class="container topbar-inner">
          <a
            href="/"
            class="brand"
            translate="no"
            @click.prevent="handleBrandClick"
          >
            knowledgebase
          </a>

          <nav class="nav-right" aria-label="Primary navigation">
            <a class="nav-link hide-sm" href="#proof">Examples</a>
            <a
              class="nav-link hide-sm"
              href="https://github.com/kubilaycaglayan/knowledge-base"
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub ↗
            </a>
            <a
              class="nav-link hide-sm"
              href="https://chatgpt.com/plugins/plugin_asdk_app_6af3667d37d481918b64280d0e3fe857"
              target="_blank"
              rel="noopener noreferrer"
            >
              OpenAI Plugin ↗
            </a>
            <span class="nav-sep" aria-hidden="true"></span>
            <button
              class="btn btn-ghost btn-icon theme-toggle"
              type="button"
              :aria-label="
                darkMode ? 'Switch to light theme' : 'Switch to dark theme'
              "
              title="Toggle light / dark mode"
              @click="toggleLightDarkTheme"
            >
              <svg
                v-if="darkMode"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="5" />
                <line x1="12" y1="1" x2="12" y2="3" />
                <line x1="12" y1="21" x2="12" y2="23" />
                <line x1="4.22" y1="4.22" x2="5.64" y2="5.64" />
                <line x1="18.36" y1="18.36" x2="19.78" y2="19.78" />
                <line x1="1" y1="12" x2="3" y2="12" />
                <line x1="21" y1="12" x2="23" y2="12" />
                <line x1="4.22" y1="19.78" x2="5.64" y2="18.36" />
                <line x1="18.36" y1="5.64" x2="19.78" y2="4.22" />
              </svg>
              <svg
                v-else
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
              </svg>
            </button>
            <button
              class="btn btn-secondary"
              type="button"
              aria-haspopup="dialog"
              @click="openSignIn"
            >
              Sign in
            </button>
          </nav>
        </div>
      </header>

      <main id="main-content" tabindex="-1">
        <!-- 2. Above-the-Fold Hero -->
        <section class="hero">
          <svg
            class="hero-graph-bg"
            viewBox="0 0 1440 660"
            preserveAspectRatio="xMidYMid slice"
            aria-hidden="true"
          >
            <!-- Upper headroom constellation (sessions, logs, notes, boards -> mcp hub) -->
            <path
              class="g-edge"
              d="M 110 88 L 245 58 L 415 96 L 560 62 L 725 112"
            />
            <path
              class="g-edge-dashed"
              d="M 245 58 L 315 150 L 560 62"
            />
            <path
              class="g-edge"
              d="M 415 96 L 510 162 L 725 112 L 840 168"
            />
            <path class="g-edge" d="M 110 88 L 155 186 L 315 150" />

            <!-- Lower headroom constellation (left bottom -> right showcase bridge) -->
            <path
              class="g-edge"
              d="M 96 540 L 235 588 L 410 546 L 585 596 L 765 538"
            />
            <path
              class="g-edge-dashed"
              d="M 235 588 L 340 492 L 585 596"
            />
            <path
              class="g-edge"
              d="M 410 546 L 520 486 L 765 538"
            />
            <path
              class="g-edge-dashed"
              d="M 725 112 C 805 230, 815 390, 765 538"
            />

            <!-- Soft outer rings on key hubs -->
            <circle class="g-ring" cx="415" cy="96" r="14" />
            <circle class="g-ring" cx="725" cy="112" r="18" />
            <circle class="g-ring" cx="410" cy="546" r="15" />
            <circle class="g-ring" cx="765" cy="538" r="16" />

            <!-- Nodes -->
            <circle class="g-node-blue" cx="110" cy="88" r="4" />
            <circle class="g-node-indigo" cx="245" cy="58" r="4.5" />
            <circle class="g-node-blue" cx="415" cy="96" r="5" />
            <circle class="g-node-teal" cx="560" cy="62" r="4.5" />
            <circle class="g-node-teal" cx="725" cy="112" r="6" />
            <circle class="g-node-indigo" cx="155" cy="186" r="3.5" />
            <circle class="g-node-blue" cx="315" cy="150" r="4" />
            <circle class="g-node-teal" cx="510" cy="162" r="3.5" />
            <circle class="g-node-indigo" cx="840" cy="168" r="4" />

            <circle class="g-node-blue" cx="96" cy="540" r="4" />
            <circle class="g-node-indigo" cx="235" cy="588" r="4.5" />
            <circle class="g-node-blue" cx="410" cy="546" r="5" />
            <circle class="g-node-teal" cx="585" cy="596" r="4.5" />
            <circle class="g-node-teal" cx="765" cy="538" r="5.5" />
            <circle class="g-node-indigo" cx="340" cy="492" r="3.5" />
            <circle class="g-node-blue" cx="520" cy="486" r="3.5" />

            <!-- Whisper-subtle semantic node labels -->
            <text class="g-label" x="256" y="52">sessions</text>
            <text class="g-label" x="432" y="92">notes</text>
            <text class="g-label" x="572" y="58">boards</text>
            <text class="g-label" x="746" y="108">mcp</text>
            <text class="g-label" x="246" y="606">logs</text>
            <text class="g-label" x="428" y="544">oauth2</text>
            <text class="g-label" x="598" y="608">tools</text>
          </svg>

          <div class="container hero-grid">
            <div>
              <p class="hero-eyebrow">
                <span class="hero-live-dot" aria-hidden="true"></span>
                <span>
                  Live Java/Spring Boot + OAuth2
                  <span class="text-gradient-mcp">MCP Server</span> — OpenAI
                  Marketplace
                </span>
              </p>

              <h1>
                <span class="text-gradient-blue">Personal Knowledge</span>
                Base<br /><span class="text-gradient-gemini"
                  >Built for Any AI</span
                >
              </h1>

              <p class="hero-lead">
                Manage your work/study logs, notes, calendar, and Kanban
                boards in one place — and use <strong>ChatGPT</strong>,
                <strong>Gemini</strong>, <strong>Claude</strong>, or any
                <span class="sem-accent">MCP-compatible AI</span> to
                <strong>search</strong>, <strong>summarize</strong>, and
                <strong>analyze</strong>{{ " " }}<span class="text-gradient-gold">your own data</span>.
              </p>

              <div class="cta-row">
                <a
                  class="btn btn-highlight btn-lg"
                  href="https://chatgpt.com/plugins/plugin_asdk_app_6af3667d37d481918b64280d0e3fe857"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  OpenAI Marketplace Plugin ↗
                </a>
                <a
                  class="btn btn-secondary btn-lg"
                  href="https://chromewebstore.google.com/detail/knowledge-base/obipoccdghbpbfknbaipmnajnjliefbb"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Chrome Extension ↗
                </a>
                <a
                  class="btn btn-ghost btn-lg"
                  href="https://github.com/kubilaycaglayan/knowledge-base"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Explore Code on GitHub ↗
                </a>
              </div>

              <div
                class="metrics-strip"
                aria-label="Verified system specifications"
              >
                <div class="metric-cell">
                  <div class="metric-val">3 Apps</div>
                  <div class="metric-lbl">MCP · Web · Extension</div>
                </div>
                <div class="metric-cell">
                  <div class="metric-val">12 Tools</div>
                  <div class="metric-lbl">MCP surface</div>
                </div>
                <div class="metric-cell">
                  <div class="metric-val">OAuth 2.0</div>
                  <div class="metric-lbl">OpenAI reviewed</div>
                </div>
              </div>
            </div>

            <!-- Hero Centerpiece: Native ChatGPT App Widget Screenshot -->
            <div class="showcase-frame">
              <div class="frame-bar">
                <div class="frame-title">
                  <span class="frame-dots" aria-hidden="true"
                    ><span></span><span></span><span></span
                  ></span>
                  <span>ChatGPT in Action</span>
                </div>
              </div>
              <button
                type="button"
                class="hero-shot-wrap shot-trigger"
                aria-label="Enlarge ChatGPT in Action screenshot"
                @click="openLightbox(activeHeroImg, heroShotAlt, 1170, 1776)"
              >
                <img
                  class="theme-img-light"
                  :src="chatgptWidgetDemoLight"
                  :alt="heroShotAlt"
                  width="1170"
                  height="1776"
                  fetchpriority="high"
                />
                <img
                  class="theme-img-dark"
                  :src="chatgptWidgetDemoDark"
                  :alt="heroShotAlt"
                  width="1170"
                  height="1776"
                  fetchpriority="high"
                />
              </button>
              <div class="frame-caption">
                <span
                  ><strong>Real production output:</strong> ChatGPT
                  authenticating via OAuth 2.0 and rendering a native chart
                  widget directly from live Spring Boot MCP responses.</span
                >
              </div>
            </div>
          </div>
        </section>

        <!-- 3. Examples: Full-Width AI Analysis & OAuth2 MCP Query -->
        <section class="section" id="proof">
          <div class="container">
            <div class="section-head">
              <div class="section-kicker">Examples</div>
              <h2>
                From
                <span class="text-gradient-blue">Quick MCP Queries</span> to
                Visualized
                <span class="text-gradient-gemini">Gemini Analysis</span>
              </h2>
              <p class="section-desc">
                Structured personal data let
                Gemini synthesize multi-month project timelines — and let any
                authorized AI answer questions about huge personal database in real time.
              </p>
            </div>

            <!-- Primary Visual: Full-width horizontal chart with zero container chrome -->
            <button
              type="button"
              class="full-chart-wrap shot-trigger"
              title="Click to zoom"
              aria-label="Enlarge project progression chart"
              @click="openLightbox(activeChartImg, chartAlt, 3360, 1580)"
            >
              <img
                class="theme-img-light"
                :src="projectProgressionLight"
                :alt="chartAlt"
                width="3360"
                height="1580"
                loading="lazy"
                decoding="async"
              />
              <img
                class="theme-img-dark"
                :src="projectProgressionDark"
                :alt="chartAlt"
                width="3360"
                height="1580"
                loading="lazy"
                decoding="async"
              />
            </button>

            <!-- Secondary Example: Live OAuth 2.0 Connection Screenshot -->
            <div class="example-split">
              <button
                type="button"
                class="example-shot shot-trigger"
                aria-label="Enlarge OAuth 2.0 MCP query screenshot"
                @click="openLightbox(oauthMcpQuery, oauthShotAlt, 2312, 1262)"
              >
                <img
                  :src="oauthMcpQuery"
                  :alt="oauthShotAlt"
                  width="2312"
                  height="1262"
                  loading="lazy"
                  decoding="async"
                />
              </button>
              <div class="example-copy">
                <h3>OAuth 2.0 Handshake &amp; Natural-Language Queries</h3>
                <p>
                  Connect any MCP client to
                  <code class="mono endpoint-text" translate="no"
                    >knowledgebase.blaqc.space/mcp</code
                  >
                  over OAuth 2.0 to query your paths, labels, and tracked hours
                  in real time.
                </p>
                <p>
                  Works out of the box with
                  <a
                    class="inline-strong"
                    href="https://chatgpt.com/plugins/plugin_asdk_app_6af3667d37d481918b64280d0e3fe857"
                    target="_blank"
                    rel="noopener noreferrer"
                    >ChatGPT's published plugin</a
                  >
                  and any
                  <strong>MCP-compatible assistant or coding agent</strong>.
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <!-- 4. Honest Access Strip & Author Footer -->
      <footer class="footer-section">
        <div class="container">
          <div class="access-strip">
            <div class="access-copy">
              Built by <strong>Kubilay Caglayan</strong> — Senior Software
              Engineer | Applied AI Engineer
            </div>
            <div class="access-actions">
              <button
                class="btn btn-secondary"
                type="button"
                aria-haspopup="dialog"
                @click="openSignIn"
              >
                Sign in
              </button>
              <a
                class="btn btn-primary"
                href="https://kubilaycaglayan.com/"
                target="_blank"
                rel="noopener noreferrer"
              >
                kubilaycaglayan.com ↗
              </a>
            </div>
          </div>

          <div class="footer-bar">
            <div class="footer-links">
              <a
                href="https://github.com/kubilaycaglayan/knowledge-base"
                target="_blank"
                rel="noopener noreferrer"
              >
                GitHub
              </a>
              <a
                href="https://chatgpt.com/plugins/plugin_asdk_app_6af3667d37d481918b64280d0e3fe857"
                target="_blank"
                rel="noopener noreferrer"
              >
                OpenAI Marketplace
              </a>
              <a
                href="https://chromewebstore.google.com/detail/knowledge-base/obipoccdghbpbfknbaipmnajnjliefbb"
                target="_blank"
                rel="noopener noreferrer"
              >
                Chrome Web Store
              </a>
            </div>
          </div>
        </div>
      </footer>
    </div>

    <!-- Sign-In Modal -->
    <div
      v-if="signInOpen"
      v-backdrop-close="closeSignIn"
      class="modal-backdrop"
    >
      <div
        v-dialog-focus
        class="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-title"
      >
        <AuthView
          modal
          @authenticated="emit('authenticated')"
          @close="closeSignIn"
        />
      </div>
    </div>

    <!-- Fullscreen Image Lightbox -->
    <div
      v-if="lightboxImage"
      v-backdrop-close="closeLightbox"
      class="modal-backdrop"
    >
      <div
        v-dialog-focus
        class="lightbox-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Enlarged preview"
      >
        <button
          class="lightbox-close"
          type="button"
          aria-label="Close enlarged preview"
          @click="closeLightbox"
        >
          ✕
        </button>
        <img
          class="lightbox-img"
          :src="lightboxImage.src"
          :alt="lightboxImage.alt"
          :width="lightboxImage.width"
          :height="lightboxImage.height"
          @click="closeLightbox"
        />
      </div>
    </div>
  </div>
</template>

<style scoped src="./landing.css"></style>
