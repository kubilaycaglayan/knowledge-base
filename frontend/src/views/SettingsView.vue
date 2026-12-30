<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { api, download } from "../lib/api";
import ImportsView from "./ImportsView.vue";
import {
  setThemePreference,
  themePreference,
  themeOptions,
  type ThemePreference,
} from "../lib/theme";

type Account = {
  email: string;
  hasPassword: boolean;
  hasGoogle: boolean;
};

const account = ref<Account | null>(null);
const currentPassword = ref("");
const newPassword = ref("");
const confirmPassword = ref("");
const message = ref("");
const error = ref("");
const saving = ref(false);
const exportMessage = ref("");
const activeTab = ref<"account" | "data" | "export" | "mcp">("account");
type McpToken = { id: string; name: string; categories: string[]; createdAt: string; expiresAt: string; lastUsedAt: string | null };
type OpenAiConnection = { id: string; clientName: string; scopes: string; scopeLabels: string[]; expiresAt: string | null; label: string | null };
const mcpCategories = ["notes", "logs", "calendar", "sessions", "activity", "reports", "paths", "labels", "boards"];
const mcpTokens = ref<McpToken[]>([]);
const openAiConnections = ref<OpenAiConnection[]>([]);
const connectionError = ref("");
const openAiConnectionsEnabled = ref(false);
const openAiConnectionsLoading = ref(false);
const disconnectingOpenAiConnection = ref<string | null>(null);
const mcpName = ref("");
const mcpExpiry = ref("fifteen_minutes");
const selectedCategories = ref([...mcpCategories]);
const revealedSecret = ref("");
const copyStatus = ref("");
const copiedSecret = ref(false);
const copiedSetupText = ref(false);
const mcpError = ref("");
const creatingToken = ref(false);
const revokeDialogOpen = ref(false);
const tokenToRevoke = ref<McpToken | null>(null);
const openAiConnectionToRevoke = ref<OpenAiConnection | null>(null);
const revokingToken = ref(false);
const revokeError = ref("");
const connectionStatus = ref("");
const labelConnection = ref<OpenAiConnection | null>(null);
const connectionLabel = ref("");
const labelSaving = ref(false);
const labelError = ref("");
const mcpEndpoint = `${window.location.origin}/mcp`;

async function loadMcpTokens() {
  try { mcpTokens.value = await api<McpToken[]>("/mcp-tokens"); } catch { mcpError.value = "Could not load MCP tokens."; }
  openAiConnectionsLoading.value = true;
  try {
    const availability = await api<{ enabled: boolean }>("/openai-connections/status");
    openAiConnectionsEnabled.value = availability.enabled;
    if (availability.enabled) openAiConnections.value = await api<OpenAiConnection[]>("/openai-connections");
  } catch { connectionError.value = "Could not load OpenAI connections."; }
  finally { openAiConnectionsLoading.value = false; }
}
async function revokeOpenAiConnection(connection: OpenAiConnection) {
  connectionError.value = "";
  connectionStatus.value = "";
  openAiConnectionToRevoke.value = connection;
  revokeError.value = "";
  revokeDialogOpen.value = true;
}
function editConnectionLabel(connection: OpenAiConnection) {
  labelConnection.value = connection;
  connectionLabel.value = connection.label || "";
  labelError.value = "";
}
async function saveConnectionLabel() {
  const connection = labelConnection.value;
  if (!connection || labelSaving.value) return;
  const label = connectionLabel.value.trim();
  if (label.length > 100) { labelError.value = "Use at most 100 characters."; return; }
  labelSaving.value = true;
  labelError.value = "";
  try {
    await api(`/openai-connections/${connection.id}/label`, { method: "PATCH", body: JSON.stringify({ label }) });
    connection.label = label || null;
    labelConnection.value = null;
    connectionStatus.value = "Connection label saved.";
  } catch { labelError.value = "Could not save the label. Try again."; }
  finally { labelSaving.value = false; }
}
function formatOpenAiExpiry(value: string | null) {
  if (!value) return "Expiry unavailable";
  const expiry = new Date(value);
  return Number.isNaN(expiry.valueOf()) ? "Expiry unavailable" : `Active until ${new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(expiry)}`;
}
async function createMcpToken() {
  mcpError.value = ""; revealedSecret.value = ""; copyStatus.value = ""; copiedSecret.value = false; creatingToken.value = true;
  try {
    const created = await api<{ token: McpToken; secret: string }>("/mcp-tokens", { method: "POST", body: JSON.stringify({ name: mcpName.value.trim(), categories: selectedCategories.value, expiry: mcpExpiry.value }) });
    mcpTokens.value = [created.token, ...mcpTokens.value]; revealedSecret.value = created.secret; mcpName.value = "";
  } catch { mcpError.value = "Could not create token. Choose a name and at least one category."; }
  finally { creatingToken.value = false; }
}
async function copyMcpSecret() {
  if (!revealedSecret.value) return;
  try {
    await navigator.clipboard.writeText(revealedSecret.value);
    copiedSecret.value = true;
    copyStatus.value = "Token copied to clipboard.";
  } catch {
    copiedSecret.value = false;
    copyStatus.value = "Could not copy the token. Select it and copy it manually.";
  }
}
async function copyMcpSetupText() {
  if (!revealedSecret.value) return;
  const setupText = `Send a request to https://knowledgebase.blaqc.space/mcp with API token: ${revealedSecret.value} and tell me when you are authenticated successfully`;
  try {
    await navigator.clipboard.writeText(setupText);
    copiedSetupText.value = true;
    copyStatus.value = "Setup text copied to clipboard.";
  } catch {
    copiedSetupText.value = false;
    copyStatus.value = "Could not copy the setup text. Select it and copy it manually.";
  }
}
function requestRevokeMcpToken(token: McpToken) {
  tokenToRevoke.value = token;
  revokeError.value = "";
  revokeDialogOpen.value = true;
}
watch(revokeDialogOpen, (isOpen) => {
  if (!isOpen && !revokingToken.value) {
    tokenToRevoke.value = null;
    openAiConnectionToRevoke.value = null;
    revokeError.value = "";
  }
});
async function confirmRevokeMcpToken() {
  const token = tokenToRevoke.value;
  const connection = openAiConnectionToRevoke.value;
  if ((!token && !connection) || revokingToken.value) return;
  revokingToken.value = true;
  revokeError.value = "";
  try {
    if (connection) {
      disconnectingOpenAiConnection.value = connection.id;
      await api(`/openai-connections/${connection.id}`, { method: "DELETE" });
      openAiConnections.value = openAiConnections.value.filter(item => item.id !== connection.id);
      connectionStatus.value = `Disconnected ${connection.clientName}.`;
    } else if (token) {
      await api(`/mcp-tokens/${token.id}`, { method: "DELETE" });
      mcpTokens.value = mcpTokens.value.filter(item => item.id !== token.id);
    }
    revokeDialogOpen.value = false;
  } catch {
    revokeError.value = connection ? "Could not disconnect OpenAI. Try again." : "Could not revoke this token. Try again.";
  } finally {
    disconnectingOpenAiConnection.value = null;
    revokingToken.value = false;
  }
}
function formatDate(value: string | null) { return value ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "Never"; }

function changeTheme(event: Event) {
  setThemePreference(
    (event.target as HTMLSelectElement).value as ThemePreference,
  );
}

async function load() {
  try {
    account.value = await api<Account>("/auth/me");
  } catch {
    error.value = "Could not load account settings.";
  }
}

async function storePasswordCredential(email: string, password: string) {
  if (
    typeof PasswordCredential === "undefined" ||
    !navigator.credentials?.store
  )
    return;
  try {
    await navigator.credentials.store(
      new PasswordCredential({ id: email, password }),
    );
  } catch {
    // Browser credential storage is optional and must not make a successful change look failed.
  }
}

async function savePassword() {
  message.value = "";
  error.value = "";
  if (newPassword.value !== confirmPassword.value) {
    error.value =
      "Passwords do not match. Re-enter the same new password in both fields.";
    return;
  }
  saving.value = true;
  try {
    account.value = await api<Account>("/auth/password", {
      method: "PUT",
      body: JSON.stringify({
        ...(account.value?.hasPassword
          ? { currentPassword: currentPassword.value }
          : {}),
        newPassword: newPassword.value,
      }),
    });
    if (account.value?.email)
      await storePasswordCredential(account.value.email, newPassword.value);
    currentPassword.value = "";
    newPassword.value = "";
    confirmPassword.value = "";
    message.value =
      "Password saved. You can now sign in with your email and password.";
  } catch {
    error.value = account.value?.hasPassword
      ? "Could not save your password. Check your current password and try again."
      : "Could not set your password. Use at least 9 characters and try again.";
  } finally {
    saving.value = false;
  }
}

async function exportData() {
  exportMessage.value = "";
  try {
    await download(
      "/imports/knowledge-base/export",
      "knowledge-base-export.csv",
    );
    exportMessage.value = "Your Knowledge Base export is ready.";
  } catch {
    exportMessage.value = "Could not export your data. Try again.";
  }
}

onMounted(load);
</script>

<template>
  <section class="settings-view">
    <header class="settings-header">
      <div>
        <p class="eyebrow">WORKSPACE</p>
        <h1>Settings</h1>
        <p class="lede">
          {{
            activeTab === "account"
              ? "Manage how you sign in to Knowledge Base."
              : activeTab === "data"
                ? "Import data into Knowledge Base."
                : activeTab === "export" ? "Download a portable copy of your Knowledge Base." : "Manage read-only access for AI clients."
          }}
        </p>
      </div>
    </header>
    <div class="settings-tabs" role="tablist" aria-label="Settings sections">
      <button
        id="settings-tab-account"
        type="button"
        role="tab"
        aria-controls="settings-panel-account"
        :aria-selected="activeTab === 'account'"
        :class="{ selected: activeTab === 'account' }"
        @click="activeTab = 'account'"
      >
        Account
      </button>
      <button id="settings-tab-mcp" type="button" role="tab" aria-controls="settings-panel-mcp" :aria-selected="activeTab === 'mcp'" :class="{ selected: activeTab === 'mcp' }" @click="activeTab = 'mcp'; loadMcpTokens()">MCP</button>
      <button
        id="settings-tab-data"
        type="button"
        role="tab"
        aria-controls="settings-panel-data"
        :aria-selected="activeTab === 'data'"
        :class="{ selected: activeTab === 'data' }"
        @click="activeTab = 'data'"
      >
        Import
      </button>
      <button
        id="settings-tab-export"
        type="button"
        role="tab"
        aria-controls="settings-panel-export"
        :aria-selected="activeTab === 'export'"
        :class="{ selected: activeTab === 'export' }"
        @click="activeTab = 'export'"
      >
        Export
      </button>
    </div>
    <section v-if="activeTab === 'mcp'" id="settings-panel-mcp" class="settings-data" role="tabpanel" aria-labelledby="settings-tab-mcp" tabindex="0">
      <section class="card settings-card settings-intro-card">
        <p class="section-kicker">READ-ONLY INTEGRATIONS</p><h2>MCP access</h2>
        <p>Create a token for Codex, Gemini or any AI provider. The secret is shown once; each token can only read the categories you select.</p>
        <form class="settings-form" @submit.prevent="createMcpToken">
          <label>Token name<input v-model="mcpName" name="mcpTokenName" autocomplete="off" maxlength="100" required placeholder="e.g. Codex desktop…" /></label>
          <label>Expires after<select v-model="mcpExpiry" name="mcpExpiry"><option value="fifteen_minutes">15 minutes</option><option value="three_hours">Three hours</option><option value="one_week">One week</option><option value="one_month">One month</option><option value="four_months">Four months</option><option value="one_year">One year</option></select></label>
          <fieldset class="mcp-categories"><legend>Accessible categories</legend><label v-for="category in mcpCategories" :key="category"><input v-model="selectedCategories" type="checkbox" :value="category" /> {{ category }}</label></fieldset>
          <button class="primary" type="submit" :disabled="creatingToken">{{ creatingToken ? "Creating…" : "Create token" }}</button>
        </form>
        <div v-if="revealedSecret" class="mcp-secret">
          <strong>Copy this token now; it will not be shown again.</strong>
          <div class="mcp-secret-value">
            <code>{{ revealedSecret }}</code>
            <v-btn type="button" size="small" variant="outlined" :prepend-icon="copiedSecret ? 'mdi-check' : 'mdi-content-copy'" @click="copyMcpSecret">{{ copiedSecret ? "Copied" : "Copy token" }}</v-btn>
          </div>
          <span>Endpoint: <code>{{ mcpEndpoint }}</code></span>
          <div class="mcp-setup-text">
            <strong>Ready to copy</strong>
            <p>Send a request to https://knowledgebase.blaqc.space/mcp with API token: {{ revealedSecret }} and tell me when you are authenticated successfully</p>
            <v-btn type="button" size="small" variant="outlined" :prepend-icon="copiedSetupText ? 'mdi-check' : 'mdi-content-copy'" @click="copyMcpSetupText">{{ copiedSetupText ? "Copied" : "Copy setup text" }}</v-btn>
          </div>
          <p v-if="copyStatus" class="muted" role="status" aria-live="polite">{{ copyStatus }}</p>
        </div>
        <p v-if="mcpError" class="notice" role="alert">{{ mcpError }}</p>
      </section>
      <section v-if="openAiConnectionsEnabled" class="card settings-card">
        <h2>OpenAI connections</h2>
        <p class="muted">Signing out of Knowledge Base does not disconnect these connections. Labels are added by you and do not verify the OpenAI account.</p>
        <p v-if="openAiConnectionsLoading" class="muted" role="status" aria-live="polite">Loading OpenAI connections…</p>
        <p v-else-if="!openAiConnections.length && !connectionError" class="muted">No OpenAI connections.</p>
        <p v-if="connectionError" class="notice" role="alert" aria-live="polite">{{ connectionError }}</p>
        <p v-if="connectionStatus" class="muted" role="status" aria-live="polite">{{ connectionStatus }}</p>
        <article v-for="connection in openAiConnections" :key="connection.id" class="openai-connection">
          <div><strong>{{ connection.label || "Unlabeled connection" }}</strong><p class="muted">{{ connection.clientName }}</p><p class="muted">Approved access: {{ connection.scopeLabels.join(", ") }}</p><p class="muted">{{ formatOpenAiExpiry(connection.expiresAt) }}</p></div>
          <div><v-btn type="button" color="error" variant="outlined" size="small" :loading="disconnectingOpenAiConnection === connection.id" :disabled="disconnectingOpenAiConnection !== null" @click="revokeOpenAiConnection(connection)">Disconnect…</v-btn> <v-btn type="button" variant="outlined" size="small" @click="editConnectionLabel(connection)">Edit label…</v-btn></div>
        </article>
      </section>
      <section class="card settings-card">
        <h2>Tokens</h2><p v-if="!mcpTokens.length" class="muted">No active tokens.</p>
        <article v-for="token in mcpTokens" :key="token.id" class="mcp-token">
          <div><strong>{{ token.name }}</strong><p class="muted">{{ token.categories.join(", ") }}</p><p class="muted">Created {{ formatDate(token.createdAt) }} · Expires {{ formatDate(token.expiresAt) }} · Last used {{ formatDate(token.lastUsedAt) }}</p></div>
          <v-btn type="button" color="error" variant="outlined" size="small" @click="requestRevokeMcpToken(token)">Revoke…</v-btn>
        </article>
      </section>
    </section>
    <v-dialog :model-value="Boolean(labelConnection)" max-width="420" :persistent="labelSaving" aria-labelledby="connection-label-title" @update:model-value="value => { if (!value && !labelSaving) labelConnection = null; }">
      <v-card>
        <v-card-title id="connection-label-title">Connection label</v-card-title>
        <v-card-text><p>Give this connection a name you recognize. This does not verify the OpenAI account.</p><v-text-field v-model="connectionLabel" aria-label="Connection label" name="connection-label" maxlength="100" :error-messages="labelError" @keydown.enter.prevent="saveConnectionLabel" /></v-card-text>
        <v-card-actions><v-btn type="button" variant="outlined" :disabled="labelSaving" @click="labelConnection = null">Cancel</v-btn><v-btn type="button" variant="flat" :loading="labelSaving" :disabled="labelSaving" @click="saveConnectionLabel">Save label</v-btn></v-card-actions>
      </v-card>
    </v-dialog>
    <v-dialog v-model="revokeDialogOpen" max-width="420" content-class="mcp-revoke-dialog-content" :persistent="revokingToken">
      <v-card class="mcp-revoke-dialog" role="alertdialog" aria-modal="true" aria-labelledby="mcp-revoke-title" aria-describedby="mcp-revoke-description">
        <v-card-title class="mcp-revoke-title" id="mcp-revoke-title">{{ openAiConnectionToRevoke ? "Disconnect OpenAI?" : "Revoke token?" }}</v-card-title>
        <v-card-text class="mcp-revoke-description" id="mcp-revoke-description">
          <template v-if="openAiConnectionToRevoke">{{ openAiConnectionToRevoke.clientName }} will lose access to your Knowledge Base immediately. You will need to reconnect to restore access.</template>
          <template v-else>Connected clients using <strong>{{ tokenToRevoke?.name }}</strong> will lose access immediately. This cannot be undone.</template>
        </v-card-text>
        <p v-if="revokeError" class="mcp-revoke-error" role="alert">{{ revokeError }}</p>
        <v-card-actions class="mcp-revoke-actions">
          <v-btn type="button" variant="outlined" :disabled="revokingToken" @click="revokeDialogOpen = false">Cancel</v-btn>
          <v-btn class="mcp-revoke-confirm" type="button" color="error" variant="flat" :loading="revokingToken" :disabled="revokingToken" @click="confirmRevokeMcpToken">{{ revokingToken ? (openAiConnectionToRevoke ? "Disconnecting…" : "Revoking…") : (openAiConnectionToRevoke ? "Disconnect OpenAI" : "Revoke token") }}</v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>
    <section
      v-if="activeTab === 'account'"
      id="settings-panel-account"
      class="card settings-card settings-account-card"
      role="tabpanel"
      aria-labelledby="settings-tab-account"
      tabindex="0"
    >
      <div class="settings-card-heading">
        <div>
          <p class="section-kicker">ACCOUNT ACCESS</p>
          <h2 id="sign-in-title">Sign-in methods</h2>
        </div>
        <span v-if="account" class="settings-status">Connected</span>
      </div>
      <div v-if="account" class="account-summary">
        <span class="account-avatar" aria-hidden="true">{{
          account.email.charAt(0).toUpperCase()
        }}</span>
        <div>
          <strong>{{ account.email }}</strong>
          <p class="muted">Manage the ways you access your Knowledge Base.</p>
        </div>
      </div>
      <p v-else class="muted">Loading account details…</p>
      <p v-if="account?.hasGoogle">
        Google sign-in is connected to this account.
      </p>
      <p v-if="account?.hasPassword">
        A password is configured. You can use either password or Google sign-in.
      </p>
      <p v-else>
        Set a password to add password sign-in while keeping Google sign-in
        available.
      </p>
      <form
        @keydown.ctrl.enter.prevent="savePassword"
        @keydown.meta.enter.prevent="savePassword"
        id="password-change-form"
        class="settings-form"
        method="post"
        action="/settings"
        autocomplete="on"
        @submit.prevent="savePassword"
      >
        <input
          v-if="account"
          type="hidden"
          name="username"
          autocomplete="username"
          :value="account.email"
        />
        <label v-if="account?.hasPassword">
          Current password
          <input
            id="current-password"
            v-model="currentPassword"
            type="password"
            name="currentPassword"
            autocomplete="current-password"
            required
          />
        </label>
        <label>
          {{ account?.hasPassword ? "New password" : "Password" }}
          <input
            id="new-password"
            v-model="newPassword"
            type="password"
            name="newPassword"
            autocomplete="new-password"
            minlength="9"
            required
          />
        </label>
        <label>
          Confirm new password
          <input
            id="confirm-password"
            v-model="confirmPassword"
            type="password"
            name="confirmPassword"
            autocomplete="new-password"
            minlength="9"
            required
          />
        </label>
        <button class="primary" type="submit" :disabled="saving">
          {{
            saving
              ? "Saving…"
              : account?.hasPassword
                ? "Change password"
                : "Set password"
          }}
        </button>
      </form>
      <p v-if="message" class="success" role="status" aria-live="polite">
        {{ message }}
      </p>
      <p v-if="error" class="notice" role="alert" aria-live="polite">
        {{ error }}
      </p>
      <section class="settings-subsection" aria-labelledby="appearance-title">
        <div>
          <p class="section-kicker">APPEARANCE</p>
          <h3 id="appearance-title">Theme</h3>
          <p class="muted">
            Pick a palette for your workspace. System default follows your device.
          </p>
        </div>
        <label class="theme-choice">
          Theme preference
          <select
            class="theme-select"
            name="themePreference"
            autocomplete="off"
            :value="themePreference"
            @change="changeTheme"
          >
            <option v-for="option in themeOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>
      </section>
    </section>
    <section
      v-else-if="activeTab === 'data'"
      id="settings-panel-data"
      class="settings-data"
      role="tabpanel"
      aria-labelledby="settings-tab-data"
      tabindex="0"
    >
      <section class="card settings-card settings-intro-card">
        <p class="section-kicker">MOVE YOUR DATA</p>
        <h2 id="data-title">Import</h2>
        <p>Import Knowledge Base CSV files or Clockify sessions.</p>
      </section>
      <ImportsView embedded />
    </section>
    <section
      v-if="activeTab === 'export'"
      id="settings-panel-export"
      class="settings-data"
      role="tabpanel"
      aria-labelledby="settings-tab-export"
      tabindex="0"
    >
      <section class="card settings-card settings-intro-card">
        <p class="section-kicker">KEEP A COPY</p>
        <h2 id="export-title">Export</h2>
        <p>
          Download active sessions, paths, timeline, calendar inputs, notes, and
          labels as a portable CSV. Path and label colors, scopes, and
          assignments are included.
        </p>
        <div class="settings-action-row">
          <button class="primary" type="button" @click="exportData">
            Download Knowledge Base CSV
          </button>
          <span
            v-if="exportMessage"
            class="muted"
            role="status"
            aria-live="polite"
            >{{ exportMessage }}</span
          >
        </div>
      </section>
    </section>
  </section>
</template>

<style scoped>
.settings-view {
  max-width: 920px;
  display: grid;
  gap: 24px;
}
.settings-header h1,
.settings-header .lede,
.settings-card h2,
.settings-card p {
  margin: 0;
}
.settings-header .lede {
  max-width: 620px;
}
.settings-tabs {
  display: flex;
  gap: 2px;
  border-bottom: 1px solid var(--workspace-border);
}
.settings-tabs button {
  min-height: 44px;
  padding: 8px 16px;
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: var(--workspace-radius) var(--workspace-radius) 0 0;
  background: transparent;
  color: var(--workspace-muted);
  font-weight: 600;
}
.settings-tabs button:hover {
  background: var(--workspace-hover);
  color: var(--workspace-strong);
}
.settings-tabs button.selected {
  border-bottom-color: var(--workspace-accent);
  background: var(--workspace-selected);
  color: var(--workspace-text);
}
.settings-data {
  display: grid;
  gap: 24px;
}
.settings-card {
  display: grid;
  gap: 16px;
}
.settings-card-heading,
.account-summary {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}
.settings-card-heading h2 {
  margin-top: 3px;
}
.settings-status {
  flex: 0 0 auto;
  border: 1px solid
    color-mix(in srgb, var(--workspace-success) 35%, var(--workspace-border));
  border-radius: 999px;
  padding: 3px 8px;
  color: var(--workspace-success);
  font-size: 11px;
  font-weight: 650;
}
.account-summary {
  align-items: center;
  justify-content: flex-start;
  padding: 12px;
  border: 1px solid var(--workspace-border);
  border-radius: var(--workspace-radius);
  background: var(--workspace-selected);
}
.account-summary > div {
  display: grid;
  min-width: 0;
  gap: 2px;
}
.account-summary strong {
  overflow-wrap: anywhere;
}
.account-summary p {
  font-size: 13px;
}
.account-avatar {
  display: inline-grid;
  flex: 0 0 36px;
  width: 36px;
  height: 36px;
  place-items: center;
  border-radius: 50%;
  background: var(--workspace-accent);
  color: var(--workspace-on-accent);
  font-weight: 700;
}
.settings-form {
  display: grid;
  gap: 14px;
  max-width: 460px;
  margin-top: 4px;
}
.settings-card label {
  display: grid;
  gap: 6px;
  font-size: 12px;
  font-weight: 650;
}
.settings-card input {
  width: 100%;
}
.settings-action-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 4px;
}
.settings-intro-card {
  gap: 8px;
}
.settings-subsection {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(190px, 260px);
  align-items: center;
  gap: 24px;
  margin-top: 4px;
  padding-top: 20px;
  border-top: 1px solid var(--workspace-border);
}
.settings-subsection h3 {
  margin: 3px 0 2px;
  font-size: 14px;
}
.settings-subsection p {
  margin: 0;
}
.theme-choice {
  display: grid;
  gap: 6px;
  font-size: 12px;
  font-weight: 650;
}
.theme-select {
  width: 100%;
  background: var(--workspace-surface);
  color: var(--workspace-text);
}
.success {
  color: var(--workspace-success, #247a45);
}
.mcp-categories { display: flex; flex-wrap: wrap; gap: 8px 14px; border: 1px solid var(--workspace-border); border-radius: var(--workspace-radius); padding: 12px; }
.mcp-categories legend { padding-inline: 4px; font-size: 12px; font-weight: 650; }
.mcp-categories label { display: flex; align-items: center; gap: 6px; text-transform: capitalize; }
.mcp-categories input { width: auto; min-width: 18px; min-height: 18px; }
.mcp-secret, .mcp-token { display: grid; gap: 8px; overflow-wrap: anywhere; }
.mcp-secret code { overflow-wrap: anywhere; padding: 10px; border-radius: 6px; background: var(--workspace-selected); user-select: all; }
.mcp-secret-value { display: flex; align-items: center; gap: 10px; }
.mcp-secret-value > code { min-width: 0; flex: 1; }
.mcp-secret-value :deep(.v-btn) { flex: 0 0 auto; min-height: 40px; }
.mcp-secret > span > code { padding: 2px 5px; }
.mcp-copy-status { margin: 0; }
.mcp-token, .openai-connection { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 12px; align-items: center; padding-top: 12px; border-top: 1px solid var(--workspace-border); overflow-wrap: anywhere; }
.mcp-token p, .openai-connection p { margin: 3px 0 0; }
.openai-connection > div { min-width: 0; }
.openai-connection > div:last-child { display: flex; flex-wrap: wrap; gap: 8px; }
@media (max-width: 600px) { .openai-connection { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 560px) {
  .settings-tabs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .settings-card-heading {
    align-items: flex-start;
    flex-direction: column;
    gap: 8px;
  }
  .settings-tabs button {
    min-width: 0;
    padding-inline: 10px;
  }
  .settings-subsection {
    grid-template-columns: 1fr;
    gap: 14px;
  }
}
</style>
