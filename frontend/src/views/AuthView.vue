<script lang="ts">
// GIS initialize() binds one callback per google.accounts.id instance, so route
// credentials through the currently mounted AuthView (survives modal close/reopen).
let initializedGoogleId: unknown = null;
let activeGoogleCallback: ((credential: string) => void) | null = null;
</script>

<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, useId, watch } from "vue";
import { api, EXPIRED_SESSION_NOTICE_KEY } from "../lib/api";
import { isDarkTheme, theme } from "../lib/theme";
import { useAuthStore } from "../stores/auth";

type GoogleApi = {
  accounts: {
    id: {
      initialize(options: {
        client_id: string;
        callback: (response: { credential: string }) => void;
      }): void;
      renderButton(
        element: HTMLElement,
        options: Record<string, string | number>,
      ): void;
    };
  };
};
declare global {
  interface Window {
    google?: GoogleApi;
  }
}

const props = withDefaults(defineProps<{ modal?: boolean }>(), {
  modal: false,
});
const emit = defineEmits<{ authenticated: []; close: [] }>();
const auth = useAuthStore();
const idPrefix = useId();
const emailId = `${idPrefix}-email`;
const passwordId = `${idPrefix}-password`;
const passwordConfirmationId = `${idPrefix}-password-confirmation`;
const register = ref(false),
  email = ref(""),
  password = ref(""),
  passwordConfirmation = ref(""),
  passwordVisible = ref(false),
  passwordConfirmationVisible = ref(false),
  submitting = ref(false),
  passwordConfirmationError = ref(""),
  error = ref(""),
  expiredSessionNotice = ref(
    sessionStorage.getItem(EXPIRED_SESSION_NOTICE_KEY) === "1",
  );
const passwordConfirmationInput = ref<HTMLInputElement | null>(null);
const isCoarsePointer =
  typeof window !== "undefined" &&
  Boolean(window.matchMedia?.("(pointer: coarse)").matches);
const googleButton = ref<HTMLElement | null>(null);
const googleClientId =
  (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() || "";
const googleConfigured = Boolean(googleClientId);

watch([password, passwordConfirmation], () => {
  if (passwordConfirmationError.value) passwordConfirmationError.value = "";
});

function toggleMode() {
  register.value = !register.value;
  error.value = "";
  passwordConfirmationError.value = "";
}

async function acceptToken(result: { token: string }) {
  sessionStorage.removeItem(EXPIRED_SESSION_NOTICE_KEY);
  expiredSessionNotice.value = false;
  auth.setToken(result.token);
  emit("authenticated");
}

async function submit() {
  if (submitting.value) return;
  error.value = "";
  const trimmedEmail = email.value.trim();
  if (trimmedEmail !== email.value) email.value = trimmedEmail;
  passwordConfirmationError.value =
    register.value && passwordConfirmation.value !== password.value
      ? "Passwords do not match."
      : "";
  if (passwordConfirmationError.value) {
    passwordConfirmationInput.value?.focus();
    return;
  }
  submitting.value = true;
  try {
    await acceptToken(
      await api<{ token: string }>(
        register.value ? "/auth/register" : "/auth/login",
        {
          method: "POST",
          body: JSON.stringify({
            email: trimmedEmail,
            password: password.value,
          }),
        },
      ),
    );
  } catch {
    error.value =
      "Could not authenticate. Use a valid email and a password of at least 9 characters.";
  } finally {
    submitting.value = false;
  }
}

async function googleLogin(idToken: string) {
  error.value = "";
  try {
    await acceptToken(
      await api<{ token: string }>("/auth/google", {
        method: "POST",
        body: JSON.stringify({ idToken }),
      }),
    );
  } catch {
    error.value = "Google sign-in could not be completed. Try again.";
  }
}

const handleGoogleCredential = (credential: string) => {
  void googleLogin(credential);
};

let renderedGoogleStyle = "";
let googleResizeObserver: ResizeObserver | undefined;
function renderGoogleButton() {
  if (!googleConfigured || !googleButton.value || !window.google) return;
  const googleId = window.google.accounts.id;
  if (initializedGoogleId !== googleId) {
    googleId.initialize({
      client_id: googleClientId,
      callback: (response) => activeGoogleCallback?.(response.credential),
    });
    initializedGoogleId = googleId;
  }
  const maxWidth = props.modal ? 354 : 320;
  const width = Math.min(maxWidth, googleButton.value.clientWidth || maxWidth);
  const signature = `${theme.value}:${width}`;
  if (signature === renderedGoogleStyle) return;
  renderedGoogleStyle = signature;
  googleId.renderButton(googleButton.value, {
    theme: isDarkTheme(theme.value) ? "filled_black" : "outline",
    size: "large",
    width,
  });
}
watch(theme, renderGoogleButton);

let googleScript: HTMLScriptElement | null = null;

onMounted(() => {
  activeGoogleCallback = handleGoogleCredential;
  if (!googleConfigured) return;
  if (typeof ResizeObserver !== "undefined" && googleButton.value) {
    googleResizeObserver = new ResizeObserver(renderGoogleButton);
    googleResizeObserver.observe(googleButton.value);
  }

  if (window.google) {
    renderGoogleButton();
    void nextTick(renderGoogleButton);
    return;
  }

  googleScript =
    document.querySelector<HTMLScriptElement>("#google-gsi-client");
  googleScript?.addEventListener("load", renderGoogleButton);
});

onUnmounted(() => {
  if (activeGoogleCallback === handleGoogleCredential) {
    activeGoogleCallback = null;
  }
  googleResizeObserver?.disconnect();
  googleScript?.removeEventListener("load", renderGoogleButton);
});
</script>

<template>
  <section
    class="auth"
    :class="modal ? 'auth-modal' : 'card'"
    aria-labelledby="auth-title"
  >
    <div v-if="modal" class="auth-modal-header">
      <h2 id="auth-title">
        {{ register ? "Create account" : "Sign in to Knowledge Base" }}
      </h2>
      <button
        class="auth-modal-close"
        type="button"
        aria-label="Close dialog"
        @click="emit('close')"
      >
        ✕
      </button>
    </div>
    <h1 v-else id="auth-title">
      {{ register ? "Create account" : "Sign in" }}
    </h1>
    <p v-if="expiredSessionNotice" class="notice" role="status">
      Your unsaved changes may be lost. Sign in to continue.
    </p>
    <form :aria-busy="submitting" @submit.prevent="submit">
      <div class="auth-field">
        <label :for="emailId">Email</label>
        <input
          :id="emailId"
          v-model="email"
          type="email"
          name="email"
          autocomplete="username"
          placeholder="you@example.com"
          :spellcheck="false"
          :data-dialog-initial-focus="modal && !isCoarsePointer ? '' : undefined"
          required
          aria-label="Email"
        />
      </div>
      <div class="auth-field">
        <label :for="passwordId">Password</label>
        <div class="password-control">
          <input
            :id="passwordId"
            v-model="password"
            :type="passwordVisible ? 'text' : 'password'"
            name="password"
            :autocomplete="register ? 'new-password' : 'current-password'"
            placeholder="••••••••"
            minlength="9"
            required
            aria-label="Password"
          /><button
            class="password-visibility ghost"
            type="button"
            :aria-label="passwordVisible ? 'Hide password' : 'Show password'"
            :title="passwordVisible ? 'Hide password' : 'Show password'"
            @click="passwordVisible = !passwordVisible"
          >
            <svg
              v-if="passwordVisible"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path
                d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.7 10.7 0 0 1 12 5c5.2 0 8.9 4.1 10 7-0.4 1.1-1.1 2.3-2.2 3.4M6.2 6.2C4.5 7.4 3.4 9.1 2 12c1.1 2.9 4.8 7 10 7 1.3 0 2.5-.3 3.5-.8"
              /></svg
            ><svg
              v-else
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
              <circle cx="12" cy="12" r="2.5" />
            </svg>
          </button>
        </div>
      </div>
      <div v-if="register" class="auth-field">
        <label :for="passwordConfirmationId">Confirm password</label>
        <div class="password-control">
          <input
            :id="passwordConfirmationId"
            ref="passwordConfirmationInput"
            v-model="passwordConfirmation"
            :type="passwordConfirmationVisible ? 'text' : 'password'"
            name="passwordConfirmation"
            autocomplete="new-password"
            placeholder="••••••••"
            required
            aria-label="Confirm password"
          /><button
            class="password-visibility ghost"
            type="button"
            :aria-label="
              passwordConfirmationVisible
                ? 'Hide password confirmation'
                : 'Show password confirmation'
            "
            :title="
              passwordConfirmationVisible
                ? 'Hide password confirmation'
                : 'Show password confirmation'
            "
            @click="passwordConfirmationVisible = !passwordConfirmationVisible"
          >
            <svg
              v-if="passwordConfirmationVisible"
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path
                d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.7 10.7 0 0 1 12 5c5.2 0 8.9 4.1 10 7-0.4 1.1-1.1 2.3-2.2 3.4M6.2 6.2C4.5 7.4 3.4 9.1 2 12c1.1 2.9 4.8 7 10 7 1.3 0 2.5-.3 3.5-.8"
              /></svg
            ><svg
              v-else
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              aria-hidden="true"
            >
              <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
              <circle cx="12" cy="12" r="2.5" />
            </svg>
          </button>
        </div>
        <span
          v-if="passwordConfirmationError"
          class="field-error"
          role="alert"
          >{{ passwordConfirmationError }}</span
        >
      </div>
      <button class="primary auth-submit" type="submit" :disabled="submitting">
        <span v-if="submitting" class="auth-spinner" aria-hidden="true"></span>
        {{ register ? "Create account" : "Sign in" }}
      </button>
    </form>
    <div v-if="googleConfigured" class="google-login">
      <div v-if="modal" class="auth-divider">or</div>
      <p v-else class="muted">or continue with</p>
      <div
        ref="googleButton"
        class="google-button-host"
        aria-label="Continue with Google"
      ></div>
    </div>
    <p v-if="error" class="notice" role="alert">{{ error }}</p>
    <button
      v-if="error"
      class="auth-retry text-button"
      type="button"
      @click="submit"
    >
      Try again
    </button>
    <button
      class="text-button auth-mode-toggle"
      type="button"
      @click="toggleMode"
    >
      {{
        register
          ? "Already have an account? Sign in"
          : "New here? Create an account"
      }}
    </button>
  </section>
</template>

<style scoped>
.auth.auth-modal {
  max-width: none;
  margin: 0;
  padding: 0;
  background: transparent;
  border: 0;
}

.auth-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.auth-modal-header h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--workspace-strong);
  text-wrap: initial;
}

.auth-modal-close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  flex-shrink: 0;
  border-radius: var(--workspace-radius);
  border: 1px solid var(--workspace-border);
  background: transparent;
  color: var(--workspace-text);
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}

.auth-modal-close:hover {
  background: var(--workspace-hover);
  color: var(--workspace-strong);
}

.auth.auth-modal form {
  margin: 0;
  display: grid;
  gap: 12px;
}

.auth-field {
  display: grid;
  gap: 6px;
}

.auth.auth-modal .auth-field {
  gap: 4px;
}

.auth.auth-modal label {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--workspace-text);
}

.auth.auth-modal input {
  width: 100%;
  height: 38px;
  min-height: 38px;
  padding: 0 10px;
  border-radius: var(--workspace-radius);
  border: 1px solid var(--workspace-control-border);
  background: var(--workspace-background);
  color: var(--workspace-strong);
  font-size: 13.5px;
  line-height: 1.4;
}

.auth.auth-modal .password-control input {
  padding-right: 42px;
}

.auth.auth-modal .password-visibility {
  right: 2px;
  width: 34px;
  min-height: 34px;
  height: 34px;
  padding: 4px;
  color: var(--workspace-muted);
}

.auth.auth-modal .auth-submit {
  width: 100%;
  height: 40px;
  min-height: 40px;
  padding: 0 16px;
  font-size: 13.5px;
  font-weight: 550;
}

.auth-divider {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 14px 0;
  font-size: 11.5px;
  color: var(--workspace-muted);
}

.auth-divider::before,
.auth-divider::after {
  content: "";
  flex: 1;
  height: 1px;
  background: var(--workspace-border);
}

.google-button-host {
  min-height: 44px;
}

/* Google Identity Services sizes the live iframe before clearing its
   fallback div (~30 ms overlap). Stacking both in one grid cell keeps
   the host height constant so the centered dialog never jumps mid-swap. */
.google-button-host :deep(> div) {
  display: grid;
  align-items: center;
  justify-items: center;
}

.google-button-host :deep(> div > *) {
  grid-area: 1 / 1;
}

/* GIS renders its temporary fallback button in Arial before the cross-origin
   iframe swaps in Google Sans (~300 ms later). Keep the button frame and "G"
   icon steady while hiding the fallback label so the font never snaps. */
.google-button-host :deep(> div > div span) {
  opacity: 0;
}

.auth.auth-modal .google-button-host {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.auth.auth-modal .notice {
  margin: 12px 0 0;
  font-size: 12.5px;
}

.auth.auth-modal .auth-retry {
  width: 100%;
  margin-top: 10px;
}

.auth.auth-modal .auth-mode-toggle {
  width: 100%;
  margin-top: 14px;
  border-color: var(--workspace-border);
  background: transparent;
  color: var(--workspace-muted);
  font-size: 12.5px;
  font-weight: 550;
}

.auth.auth-modal .auth-mode-toggle:hover:not(:disabled) {
  background: var(--workspace-hover);
  color: var(--workspace-strong);
  border-color: var(--workspace-control-border);
}

@media (max-width: 700px) {
  .auth-modal-close {
    min-width: 44px;
    min-height: 44px;
    width: 44px;
    height: 44px;
  }

  .auth.auth-modal input {
    height: auto;
    min-height: 44px;
  }

  .auth.auth-modal .password-visibility {
    width: 40px;
    min-height: 40px;
    height: 40px;
  }

  .auth.auth-modal .auth-submit,
  .auth.auth-modal .auth-mode-toggle,
  .auth.auth-modal .auth-retry {
    height: auto;
    min-height: 44px;
  }
}
</style>
