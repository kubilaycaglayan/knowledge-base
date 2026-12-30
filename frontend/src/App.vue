<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch, watchEffect } from "vue";
import { useTimerStore } from "./stores/timer";
import { routeLocationKey, routerKey } from "vue-router";
import LandingView from "./views/LandingView.vue";
import FloatingTimeTracker from "./components/FloatingTimeTracker.vue";
import AppSnackbar from "./components/AppSnackbar.vue";
import GlobalSearch from "./components/GlobalSearch.vue";
import { useAuthStore } from "./stores/auth";
import { useBoardsStore } from "./stores/boards";
import { usePreferencesStore } from "./stores/preferences";
import { api, EXPIRED_SESSION_NOTICE_KEY } from "./lib/api";
import {
  clearWarmupCooldown,
  pageDataTasks,
  routeChunkTasks,
  scheduleWarmup,
} from "./lib/warmup";
const auth = useAuthStore();
const tracker = useTimerStore();
const boards = useBoardsStore();
const preferences = usePreferencesStore();
const route = inject(routeLocationKey, undefined);
const router = inject(routerKey, undefined);
const showLogoutConfirmation = ref(false);
const signingOut = ref(false);
const signOutError = ref("");
const suppressAutoSignIn = ref(false);
const shouldAutoOpenSignIn = computed(() => {
  if (auth.isAuthenticated || suppressAutoSignIn.value) return false;
  try {
    if (sessionStorage.getItem(EXPIRED_SESSION_NOTICE_KEY) === "1") return true;
  } catch {
    /* Storage may be unavailable. */
  }
  const routePending = Boolean(
    route && Array.isArray(route.matched) && route.matched.length === 0,
  );
  const path =
    routePending && typeof window !== "undefined"
      ? window.location.pathname || "/"
      : route?.path || "/";
  if (path !== "/") return true;
  const redirect =
    routePending && typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("redirect")
      : route?.query?.redirect;
  return typeof redirect === "string" && redirect.length > 0;
});
watch(
  () => [route?.path, route?.query?.redirect] as const,
  ([path, redirect]) => {
    if (suppressAutoSignIn.value && (path !== "/" || Boolean(redirect))) {
      suppressAutoSignIn.value = false;
    }
  },
);
watch(
  () => auth.token,
  (token, previous, onCleanup) => {
    if (token !== previous) { tracker.clear(); boards.reset(); preferences.reset(); }
    // A signed-out browser forgets the cooldown so the next account warms up too.
    if (!token && previous) clearWarmupCooldown();
    if (token) {
      suppressAutoSignIn.value = false;
      void preferences.load();
      tracker.acquire();
      const warmup = scheduleWarmup({
        chunks: router ? routeChunkTasks(router) : [],
        data: pageDataTasks(),
      });
      onCleanup(() => {
        warmup.cancel();
        tracker.release();
      });
    }
  },
  { immediate: true },
);
const focusedTextInput = ref(false);
const handleFocusOut = () => requestAnimationFrame(() => updateFocusedTextInput());
const isMobileViewport = () =>
  window.matchMedia("(max-width: 700px), (pointer: coarse)").matches;
// Typing inside the tracker itself (its fields, prompt, or teleported label
// menu) must not hide the tracker the user is editing.
function insideFloatingTracker(target: HTMLElement) {
  if (target.closest(".floating-tracker-host, .tracker-prompt-host")) return true;
  const menu = target.closest(".label-picker-menu");
  const listboxId = menu?.querySelector("[role='listbox']")?.id;
  return Boolean(
    listboxId &&
      document.querySelector(`.floating-tracker-host [aria-controls="${CSS.escape(listboxId)}"]`),
  );
}
function updateFocusedTextInput(event?: FocusEvent) {
  const target = (event?.target || document.activeElement) as HTMLElement | null;
  focusedTextInput.value = Boolean(
    isMobileViewport() &&
      target &&
      !insideFloatingTracker(target) &&
      ((target instanceof HTMLInputElement && target.type !== "button") ||
        target instanceof HTMLTextAreaElement ||
        target.isContentEditable ||
        Boolean(target.closest("[contenteditable='true']"))),
  );
}
const showFloatingTracker = () =>
  auth.isAuthenticated &&
  route?.path !== "/" &&
  route?.path !== "/sessions" &&
  !route?.path.startsWith("/sessions/") &&
  !focusedTextInput.value;
onMounted(() => {
  document.addEventListener("focusin", updateFocusedTextInput);
  document.addEventListener("focusout", handleFocusOut);
});
onBeforeUnmount(() => {
  document.removeEventListener("focusin", updateFocusedTextInput);
  document.removeEventListener("focusout", handleFocusOut);
});
watchEffect(() => {
  if (!auth.isAuthenticated) {
    document.title = "Knowledge Base";
    return;
  }
  const path = route?.path || "/";
  // A single record's address (/notes/:id, /logs/:id, …) is titled by its kind.
  const detail: Record<string, string> = { notes: "Note", sessions: "Session", logs: "Log", paths: "Path", labels: "Label" };
  const [section, id] = path.slice(1).split("/");
  const page =
    route?.name === "not-found"
      ? "Page not found"
    : id && detail[section]
      ? detail[section]
      : path === "/" || path === "/sessions"
        ? "Sessions"
        : path.slice(1);
  document.title = `Knowledge Base · ${page.charAt(0).toUpperCase()}${page.slice(1)}`;
});
async function logout() {
  if (signingOut.value) return;
  signingOut.value = true;
  signOutError.value = "";
  try {
    await api("/openai-connections/browser-session", { method: "DELETE" });
    suppressAutoSignIn.value = true;
    showLogoutConfirmation.value = false;
    auth.clearToken();
    await router?.replace("/");
    if (router) suppressAutoSignIn.value = false;
  } catch {
    signOutError.value = "Could not sign out completely. Check your connection and try again.";
  } finally {
    signingOut.value = false;
  }
}
function authenticated() {
  suppressAutoSignIn.value = false;
  auth.refresh();
  const redirect = route?.query?.redirect;
  if (typeof redirect === "string") {
    const destination =
      redirect.startsWith("/") && !redirect.startsWith("//")
        ? redirect
        : "/";
    void router?.replace(destination);
    return;
  }
  const currentPath = route?.path || "/";
  if (currentPath === "/" || currentPath === "/auth") {
    void router?.replace("/");
  }
}
</script>
<template>
  <LandingView
    v-if="!auth.isAuthenticated"
    :initial-sign-in-open="shouldAutoOpenSignIn"
    @authenticated="authenticated"
  />
  <div v-else class="shell dashboard-shell">
    <a class="dashboard-skip" href="#main-content">Skip to content</a>
    <header>
      <RouterLink class="brand" to="/" aria-label="Knowledge Base" translate="no"
        >knowledge<span> </span>base</RouterLink
      >
      <nav aria-label="Main navigation">
        <RouterLink to="/board"
          ><svg class="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="2" y="2" width="3.5" height="12" rx=".75" />
            <rect x="6.25" y="2" width="3.5" height="8" rx=".75" />
            <rect x="10.5" y="2" width="3.5" height="10" rx=".75" />
          </svg>
          Board</RouterLink
        ><RouterLink to="/logs"
          ><svg class="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3.5h10M3 8h10M3 12.5h10" />
            <circle cx="1.5" cy="3.5" r=".65" fill="currentColor" stroke="none" />
            <circle cx="1.5" cy="8" r=".65" fill="currentColor" stroke="none" />
            <circle cx="1.5" cy="12.5" r=".65" fill="currentColor" stroke="none" />
          </svg>
          Logs</RouterLink
        ><RouterLink
          to="/notes"
          :class="{ 'section-active': route?.path.startsWith('/notes/') }"
          ><svg class="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 2.5h6l4 4v7H3zM9 2.5v4h4M5 9h6M5 11.5h4" />
          </svg>
          Notes</RouterLink
        ><RouterLink to="/calendar"
          ><svg class="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="2.25" y="3.5" width="11.5" height="10" rx="1.25" />
            <path d="M5 2v3M11 2v3M2.5 6.5h11" />
            <path d="M5 9h.01M8 9h.01M11 9h.01M5 11.5h.01M8 11.5h.01" stroke-width="2" />
          </svg>
          Calendar</RouterLink
        ><RouterLink to="/reports"
          ><svg class="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 13.5h12M3.5 11V8.5M7 11V5M10.5 11V2.5M14 11V6" />
          </svg>
          Reports</RouterLink
        ><RouterLink to="/paths"
          ><svg class="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 4.25 8 8l4-4M8 8v4" />
            <circle cx="4" cy="4.25" r="1.5" />
            <circle cx="12" cy="4" r="1.5" />
            <circle cx="8" cy="12" r="1.5" />
          </svg>
          Paths</RouterLink
        ><RouterLink to="/labels"
          ><svg class="nav-icon" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2.5 3.25v4.5l5.75 5.75a1.5 1.5 0 0 0 2.12 0l2.63-2.63a1.5 1.5 0 0 0 0-2.12L7.25 3H2.5z" />
            <circle cx="5" cy="5.75" r=".85" />
          </svg>
          Labels</RouterLink>
      </nav>
      <div class="shell-actions">
        <GlobalSearch v-if="router" />
        <RouterLink
          class="settings-link"
          to="/settings"
          aria-label="Settings"
          title="Settings"
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              d="M19.43 12.98c.04-.32.07-.65.07-.98s-.02-.66-.07-.98l2.11-1.65c.19-.15.24-.42.12-.64l-2-3.46c-.12-.22-.37-.31-.6-.22l-2.49 1a7.2 7.2 0 0 0-1.69-.98L14.5 2.42A.49.49 0 0 0 14 2h-4c-.24 0-.44.17-.48.42L9.14 5.07c-.61.25-1.18.58-1.69.98l-2.49-1c-.23-.08-.48 0-.6.22l-2 3.46c-.13.22-.07.49.12.64l2.11 1.65c-.04.32-.08.65-.08.98s.03.66.08.98l-2.11 1.65c-.19.15-.24.42-.12.64l2 3.46c.12.22.37.31.6.22l2.49-1c.51.4 1.08.73 1.69.98l.38 2.65c.04.24.24.42.48.42h4c.24 0 .44-.17.48-.42l.38-2.65c.61-.25 1.18-.58 1.69-.98l2.49 1c.23.08.48 0 .6-.22l2-3.46c.12-.22.07-.49-.12-.64l-2.11-1.65ZM12 15.5A3.5 3.5 0 1 1 12 8a3.5 3.5 0 0 1 0 7.5Z"
            />
          </svg>
        </RouterLink>
        <button
          class="ghost"
          type="button"
          aria-haspopup="dialog"
          @click="showLogoutConfirmation = true"
        >
          Sign out
        </button>
      </div>
    </header>
    <v-dialog
      v-model="showLogoutConfirmation"
      max-width="420"
      content-class="sign-out-dialog-content"
    >
      <v-card
        class="sign-out-dialog"
        role="alertdialog"
        aria-labelledby="sign-out-title"
        aria-describedby="sign-out-description"
      >
        <v-card-title class="sign-out-dialog-title" id="sign-out-title">
          Sign out?
        </v-card-title>
        <v-card-text
          class="sign-out-dialog-description"
          id="sign-out-description"
        >
          Are you sure you want to sign out of Knowledge Base?
        </v-card-text>
        <v-card-text v-if="signOutError" role="alert">{{ signOutError }}</v-card-text>
        <v-card-actions class="sign-out-dialog-actions">
          <v-btn
            type="button"
            class="sign-out-cancel"
            variant="outlined"
            :disabled="signingOut"
            @click="showLogoutConfirmation = false"
          >
            Cancel
          </v-btn>
          <v-btn
            type="button"
            class="sign-out-confirm"
            color="error"
            variant="flat"
            :loading="signingOut"
            :disabled="signingOut"
            @click="logout"
          >
            Sign out
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <main id="main-content" tabindex="-1">
      <RouterView />
    </main>
    <FloatingTimeTracker v-if="showFloatingTracker()" />
    <AppSnackbar />
  </div>
</template>

<style scoped src="./dashboard-shell.css"></style>
