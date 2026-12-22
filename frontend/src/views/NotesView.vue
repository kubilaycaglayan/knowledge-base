<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRoute,
  useRouter,
} from "vue-router";
import { EditorContent } from "@tiptap/vue-3";
import RichTextToolbar from "../components/RichTextToolbar.vue";
import LabelPicker from "../components/LabelPicker.vue";
import { RICH_TEXT_CLASS, richTextEditorProps, richTextExtensions } from "../lib/rich-text";
import { NOTE_BODY_MAX_CHARACTERS, NoteBodyLimit } from "../lib/note-body-limit";
import { NOTE_SAVE_DEBOUNCE_MS, NOTE_SEARCH_DEBOUNCE_MS } from "./notes-timings";
import { plainText, setLineHistory } from "../lib/line-history";
import { Editor } from "@tiptap/core";
import { api } from "../lib/api";
import { vDialogFocus } from "../lib/dialog-focus";
import NotesPageSizeSelect from "../components/NotesPageSizeSelect.vue";
import { storeToRefs } from "pinia";
import {
  useNotesStore,
  type Note as StoreNote,
  type NoteLabel as StoreNoteLabel,
} from "../stores/notes";
import { useLabelsStore } from "../stores/labels";

type Note = StoreNote;
type NoteLabel = StoreNoteLabel;
type NotePage = {
  items: Note[];
  page: number;
  size: number;
  totalItems: number;
  totalPages: number;
};
type NoteDraftSnapshot = {
  title: string;
  content: string;
  tags: string[];
};

const route = useRoute();
const router = useRouter();
const notesStore = useNotesStore();
const restoringNoteId = ref("");
const labelsStore = useLabelsStore();
const { notes, selected, existingLabels } = storeToRefs(notesStore);
// ?q= and ?archived=1 make the list's search and archive view linkable.
const query = ref(typeof route.query.q === "string" ? route.query.q : "");
const showArchived = ref(route.query.archived === "1");
const page = ref(0);
const size = ref(20);
const pageSizes = [20, 50, 100];
const totalPages = ref(0);
const totalItems = ref(0);
const loading = ref(false);
const error = ref("");
const title = ref("");
const editorLoading = ref(false);
const tags = ref<string[]>([]);
const bodyCharacterCount = ref(0);
const status = ref<"saved" | "saving" | "error">("saved");
const conflictLatest = shallowRef<Note | null>(null);
const savedDraft = shallowRef<NoteDraftSnapshot | null>(null);
const editorHost = ref<HTMLElement | null>(null);
const editor = shallowRef<Editor | null>(null);
const draggingId = ref("");
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let creating = false;
let saveInFlight = false;
let saveQueued = false;
let saveInFlightPromise: Promise<void> | null = null;

function currentDraftSnapshot(): NoteDraftSnapshot | null {
  if (!editor.value) return null;
  return {
    title: title.value.trim(),
    content: JSON.stringify(editor.value.getJSON()),
    tags: [...tags.value],
  };
}
function draftDiffersFromSaved() {
  const current = currentDraftSnapshot();
  const saved = savedDraft.value;
  return Boolean(current && saved && (
    current.title !== saved.title ||
    current.content !== saved.content ||
    JSON.stringify(current.tags) !== JSON.stringify(saved.tags)
  ));
}
function conflictBodyText(note: Note) {
  return note.contentText?.trim() || plainText(parseContent(note.content)) || "Empty note";
}

const isEditor = computed(() => route.name === "note-editor");
// ?lines=1 shows when each body line was last edited.
const lineHistory = computed(() => route.query.lines === "1");
function toggleLineHistory(on: boolean) {
  void router.replace({ query: { ...route.query, lines: on ? "1" : undefined } });
}
const defaultDocument = { type: "doc", content: [{ type: "paragraph" }] };
const pickerLabels = computed(() => {
  const byName = new Map<string, { id: string; name: string; color?: string | null }>();
  for (const label of [...existingLabels.value, ...labelsStore.labels.filter((item) => item.scopes?.includes("NOTE"))]) byName.set(label.name.toLocaleLowerCase(), label);
  for (const tag of tags.value) if (!byName.has(tag.toLocaleLowerCase())) byName.set(tag.toLocaleLowerCase(), { id: `note-tag:${tag.toLocaleLowerCase()}`, name: tag });
  return [...byName.values()];
});
const noteLabelIds = computed(() => tags.value.map((tag) => pickerLabels.value.find((label) => label.name.toLocaleLowerCase() === tag.toLocaleLowerCase())?.id).filter((id): id is string => Boolean(id)));
const parseContent = (value?: string) => {
  if (!value) return defaultDocument;
  try {
    const parsed = JSON.parse(value);
    return parsed?.type === "doc"
      ? parsed
      : {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: value }] },
          ],
        };
  } catch {
    return {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: value }] },
      ],
    };
  }
};

function excerpt(note: Note) {
  const raw = note.contentText || note.content || "";
  try {
    const document = JSON.parse(raw);
    const collect = (value: unknown): string => {
      if (!value || typeof value !== "object") return "";
      const node = value as { text?: unknown; content?: unknown };
      return `${typeof node.text === "string" ? node.text : ""} ${Array.isArray(node.content) ? node.content.map(collect).join(" ") : ""}`;
    };
    const text = collect(document).replace(/\s+/g, " ").trim();
    if (text) return text.slice(0, 150);
    if (document?.type === "doc") return "Empty note";
  } catch {
    // Older notes may contain plain text in contentText.
  }
  return raw.replace(/\s+/g, " ").trim().slice(0, 150) || "Empty note";
}
function isEmptyNote(note: Note) {
  const raw = note.contentText || note.content || "";
  try {
    const document = JSON.parse(raw);
    if (document?.type !== "doc") return !raw.trim();
    const collect = (value: unknown): string => {
      if (!value || typeof value !== "object") return "";
      const node = value as { text?: unknown; content?: unknown };
      return `${typeof node.text === "string" ? node.text : ""} ${Array.isArray(node.content) ? node.content.map(collect).join(" ") : ""}`;
    };
    return !collect(document).replace(/\s+/g, " ").trim();
  } catch {
    return !raw.trim();
  }
}
function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(new Date(value));
}
async function loadNotes(force = false) {
  loading.value = true;
  error.value = "";
  try {
    const params = new URLSearchParams({
      page: String(page.value),
      size: String(size.value),
      archived: String(showArchived.value),
    });
    if (query.value.trim()) params.set("q", query.value.trim());
    const cacheKey = params.toString();
    const cached = !force && notesStore.cachedPage(cacheKey);
    if (cached) {
      notesStore.setPage(cacheKey, cached);
      totalPages.value = cached.totalPages;
      totalItems.value = cached.totalItems;
      return;
    }
    const result = await api<NotePage>(`/notes?${params}`);
    notesStore.setPage(cacheKey, result);
    totalPages.value = result.totalPages;
    totalItems.value = result.totalItems;
  } catch {
    error.value = "Unable to load notes.";
  } finally {
    loading.value = false;
  }
}
async function archiveNote(note: Note) {
  if (
    !window.confirm(
      `Move “${note.title}” to Archive? You can restore it from the archive at any time.`,
    )
  )
    return;
  try {
    await api(`/notes/${note.id}`, { method: "DELETE" });
    notesStore.remove(note.id);
    notesStore.clearPages();
    await loadNotes();
  } catch {
    error.value = "Unable to archive note.";
  }
}
async function restoreNote(note: Note) {
  if (restoringNoteId.value) return;
  restoringNoteId.value = note.id;
  try {
    await api(`/notes/${note.id}/restore`, { method: "POST" });
    notesStore.clearPages();
    await loadNotes();
  } catch {
    error.value = "Unable to restore note.";
  } finally {
    restoringNoteId.value = "";
  }
}
async function togglePinned(note: Note) {
  try {
    const saved = await api<Note>(`/notes/${note.id}/pin`, {
      method: "POST",
      body: JSON.stringify({ pinned: !note.pinned }),
    });
    notesStore.setPinned(saved);
    notesStore.clearPages();
    await loadNotes(true);
  } catch {
    error.value = "Could not update the pinned note.";
  }
}
async function moveNote(note: Note, target: Note) {
  if (note.id === target.id) return;
  const ordered = [...notes.value];
  const from = ordered.findIndex((value) => value.id === note.id);
  const to = ordered.findIndex((value) => value.id === target.id);
  ordered.splice(from, 1);
  ordered.splice(to, 0, note);
  try {
    await api("/notes/order", {
      method: "PUT",
      body: JSON.stringify({ noteIds: ordered.map((value) => value.id) }),
    });
    notesStore.setOrder(ordered);
    notesStore.clearPages();
  } catch {
    error.value = "Could not reorder notes.";
  }
}
function toggleArchive() {
  showArchived.value = !showArchived.value;
  page.value = 0;
  loadNotes();
}
function searchLater() {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    page.value = 0;
    loadNotes();
  }, NOTE_SEARCH_DEBOUNCE_MS);
}
async function newNote() {
  if (creating) return;
  creating = true;
  try {
    const created = await api<Note>("/notes", {
      method: "POST",
      body: JSON.stringify({
        title: "",
        content: JSON.stringify(defaultDocument),
        contentText: "",
        tags: [],
      }),
    });
    notesStore.clearPages();
    notesStore.upsert(created);
    await router.push({ name: "note-editor", params: { id: created.id } });
  } catch {
    error.value = "Unable to create a note.";
  } finally {
    creating = false;
  }
}
function removeTag(tag: string) {
  tags.value = tags.value.filter((value) => value !== tag);
  scheduleSave();
}
function updateNoteLabels(ids: string[]) {
  tags.value = [...new Set(ids.map((id) => pickerLabels.value.find((label) => label.id === id)?.name).filter((name): name is string => Boolean(name)))];
  scheduleSave();
}
function scheduleSave() {
  status.value = "saving";
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    void save();
  }, NOTE_SAVE_DEBOUNCE_MS);
}
function save(): Promise<void> {
  if (!selected.value || !editor.value) return Promise.resolve();
  const noteId = selected.value.id;
  if (saveInFlight) {
    saveQueued = true;
    return saveInFlightPromise ?? Promise.resolve();
  }
  saveInFlight = true;
  status.value = "saving";
  const snapshot = {
    title: title.value.trim(),
    content: JSON.stringify(editor.value.getJSON()),
    contentText: plainText(editor.value.state.doc),
    tags: [...tags.value],
  };
  saveInFlightPromise = (async () => {
    try {
      let saved: Note;
      try {
        saved = await api<Note>(`/notes/${noteId}`, {
          method: "PUT",
          body: JSON.stringify({ ...snapshot, version: selected.value.version }),
        });
      } catch (cause) {
        if (!String(cause).includes("Note changed in another window"))
          throw cause;
        const latest = await api<Note>(`/notes/${noteId}`);
        if (selected.value?.id === noteId) {
          notesStore.upsert(latest);
          notesStore.clearPages();
          notesStore.setSelected(latest);
          conflictLatest.value = latest;
          saveQueued = false;
          savedDraft.value = {
            title: latest.title.trim(),
            content: JSON.stringify(parseContent(latest.content)),
            tags: [...(latest.tags || [])],
          };
          status.value = "error";
        }
        return;
      }
      notesStore.upsert(saved);
      notesStore.clearPages();
      // The user may have opened another note while this save was in flight.
      if (selected.value?.id !== noteId || !editor.value) return;
      notesStore.setSelected(saved);
      savedDraft.value = snapshot;
      const stillOnSnapshot =
        title.value.trim() === snapshot.title &&
        JSON.stringify(editor.value.getJSON()) === snapshot.content &&
        JSON.stringify(tags.value) === JSON.stringify(snapshot.tags);
      if (stillOnSnapshot) {
        title.value = saved.title;
        tags.value = saved.tags || [];
      }
      status.value = "saved";
    } catch {
      status.value = "error";
    } finally {
      saveInFlight = false;
      saveInFlightPromise = null;
      if (saveQueued && !conflictLatest.value) {
        saveQueued = false;
        scheduleSave();
      }
    }
  })();
  return saveInFlightPromise;
}
function retrySave() {
  if (status.value === "error") scheduleSave();
}
async function keepDraftAfterConflict() {
  if (!conflictLatest.value) return;
  conflictLatest.value = null;
  status.value = "saved";
  await save();
}
function useSavedVersionAfterConflict() {
  const latest = conflictLatest.value;
  if (!latest || selected.value?.id !== latest.id) return;
  conflictLatest.value = null;
  notesStore.upsert(latest);
  notesStore.clearPages();
  notesStore.setSelected(latest);
  title.value = latest.title;
  tags.value = [...(latest.tags || [])];
  editor.value?.commands.setContent(parseContent(latest.content), false);
  savedDraft.value = currentDraftSnapshot();
  status.value = "saved";
}
async function confirmEditorNavigation() {
  if (conflictLatest.value) return false;
  if (saveInFlightPromise) await saveInFlightPromise;
  if (!draftDiffersFromSaved()) {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    return true;
  }
  if (!window.confirm("This note has unsaved changes. Leave and discard them?"))
    return false;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  saveQueued = false;
  const saved = savedDraft.value;
  if (saved) {
    title.value = saved.title;
    tags.value = [...saved.tags];
    editor.value?.commands.setContent(JSON.parse(saved.content), false);
  }
  status.value = "saved";
  return true;
}
onBeforeRouteLeave(confirmEditorNavigation);
onBeforeRouteUpdate(async (to, from) => {
  if (from.params.id && from.params.id !== to.params.id)
    return confirmEditorNavigation();
  return true;
});
function keepEditorVisible() {
  void nextTick(() => {
    const active = document.activeElement;
    if (!active?.closest(".rich-editor")) return;
    const selection = window.getSelection();
    // Selection handles are moved by the browser while the user drags them.
    // Scrolling from this callback during that gesture makes the selection jump.
    // Caret visibility is still handled below because a collapsed selection is
    // the keyboard-editing case this helper is intended to support.
    if (selection && !selection.isCollapsed) return;
    if (selection?.rangeCount) {
      const caret = selection.getRangeAt(0).getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? window.innerHeight);
      const margin = 12;
      if (caret.bottom > bottom - margin) {
        window.scrollBy({ top: caret.bottom - bottom + margin, behavior: "auto" });
        return;
      }
      if (caret.top < top + margin) {
        window.scrollBy({ top: caret.top - top - margin, behavior: "auto" });
        return;
      }
    }
    editorHost.value?.querySelector(".ProseMirror")?.scrollIntoView({
      block: "nearest",
      behavior: "auto",
    });
  });
}
function keepActiveEditorSelectionVisible() {
  if (document.activeElement?.closest(".rich-editor")) keepEditorVisible();
}
async function loadEditor() {
  const id = route.params.id;
  if (!id || typeof id !== "string") return;
  editorLoading.value = true;
  try {
    const fromList = await api<Note>(`/notes/${id}`);
    // Ignore a late response for a note the user has already left.
    if (route.params.id !== id) return;
    notesStore.upsert(fromList);
    notesStore.setSelected(fromList);
    title.value = fromList.title;
    tags.value = [...(fromList.tags || [])];
    try {
      notesStore.setLabels((await api<NoteLabel[]>("/notes/labels")) || []);
    } catch {
      notesStore.setLabels([]);
    }
    if (route.params.id !== id) return;
    editor.value?.destroy();
    editor.value = new Editor({
      extensions: [...richTextExtensions(), NoteBodyLimit],
      content: parseContent(fromList.content),
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-label": "Note content",
          "aria-multiline": "true",
        },
        ...richTextEditorProps,
      },
      onTransaction: ({ editor: updatedEditor }) => {
        bodyCharacterCount.value = updatedEditor.state.doc.textBetween(
          0,
          updatedEditor.state.doc.content.size,
          "\n",
          "\n",
        ).length;
      },
      onUpdate: () => {
        scheduleSave();
      },
      onFocus: keepEditorVisible,
    });
    bodyCharacterCount.value = editor.value.state.doc.textBetween(
      0,
      editor.value.state.doc.content.size,
      "\n",
      "\n",
    ).length;
    savedDraft.value = currentDraftSnapshot();
  } catch {
    if (route.params.id === id) error.value = "Unable to open this note.";
  } finally {
    if (route.params.id === id) editorLoading.value = false;
  }
}
async function closeEditor() {
  await router.push({ name: "notes", query: route.query });
}
function previousPage() {
  if (page.value > 0) {
    page.value--;
    loadNotes();
  }
}
function nextPage() {
  if (page.value + 1 < totalPages.value) {
    page.value++;
    loadNotes();
  }
}
watch(query, searchLater);
watch([query, showArchived], ([q, archived]) => {
  if (isEditor.value) return;
  const wanted = { q: q.trim() || undefined, archived: archived ? "1" : undefined };
  if ((route.query.q || undefined) === wanted.q && (route.query.archived || undefined) === wanted.archived) return;
  void router.replace({ query: { ...route.query, ...wanted } });
});
watch(
  () => [route.query.q, route.query.archived],
  ([q, archived]) => {
    if (isEditor.value) return;
    const nextQuery = typeof q === "string" ? q : "";
    const nextArchived = archived === "1";
    if (nextArchived !== showArchived.value) {
      showArchived.value = nextArchived;
      query.value = nextQuery;
      page.value = 0;
      void loadNotes();
    } else if (nextQuery.trim() !== query.value.trim()) query.value = nextQuery;
  },
);
watch(size, () => {
  page.value = 0;
  loadNotes();
});
watch(
  () => route.params.id,
  async () => {
    if (isEditor.value) {
      await nextTick();
      await loadEditor();
    } else {
      editor.value?.destroy();
      editor.value = null;
      notesStore.setSelected(null);
      await loadNotes();
    }
  },
);
watch(
  [editor, lineHistory, () => selected.value?.lineEdits],
  () => {
    if (!editor.value) return;
    const note = selected.value;
    setLineHistory(editor.value, lineHistory.value && note?.lineEdits ? { content: note.content, times: note.lineEdits } : null);
  },
);
function refreshVisibleList() {
  if (!isEditor.value && document.visibilityState === "visible")
    void loadNotes(true);
}
onMounted(async () => {
  window.visualViewport?.addEventListener("resize", keepActiveEditorSelectionVisible);
  if (isEditor.value) {
    await nextTick();
    await loadEditor();
  } else {
    await loadNotes();
    refreshTimer = setInterval(refreshVisibleList, 15000);
    window.addEventListener("focus", refreshVisibleList);
  }
});
onBeforeUnmount(() => {
  window.visualViewport?.removeEventListener("resize", keepActiveEditorSelectionVisible);
  if (saveTimer) clearTimeout(saveTimer);
  if (searchTimer) clearTimeout(searchTimer);
  if (refreshTimer) clearInterval(refreshTimer);
  window.removeEventListener("focus", refreshVisibleList);
  editor.value?.destroy();
});
</script>

<template>
  <section class="notes-page">
    <h1 class="sr-only">{{ isEditor ? "Note" : "Notes" }}</h1>
    <p v-if="error" class="notes-error" role="alert">{{ error }}</p>
    <template v-if="!isEditor">
      <div class="notes-toolbar">
        <label class="search-field"
          ><span class="sr-only">Search notes</span
          ><input
            v-model="query"
            name="note-search"
            autocomplete="off"
            aria-label="Search notes"
            placeholder="Search title, body, or label…"
        /></label>
        <button
          v-if="!showArchived"
          class="icon-button"
          aria-label="Create new note"
          title="Create new note"
          @click="newNote"
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            aria-hidden="true"
          >
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>
      <p v-if="!loading && !notes.length" class="notes-empty">
        {{
          query
            ? "No notes match your search."
            : showArchived
              ? "No archived notes."
              : "Your notes will appear here."
        }}
      </p>
      <div v-else class="note-list" aria-label="Notes">
        <div
          v-for="note in notes"
          :key="note.id"
          class="note-row"
          :class="{ archived: showArchived }"
          :draggable="!showArchived && !query"
          @dragstart="draggingId = note.id"
          @dragover.prevent
          @drop="draggingId && moveNote(notes.find((value) => value.id === draggingId)!, note)"
        >
          <RouterLink
            v-if="!showArchived"
            class="note-card-link"
            :to="{ name: 'note-editor', params: { id: note.id }, query: route.query }"
            :aria-label="`Open ${note.title || 'untitled note'}`"
          ></RouterLink>
          <span class="note-row-main"
            ><strong>{{ note.title }}</strong
            ><span
              ><em v-if="isEmptyNote(note)">Empty note</em
              ><template v-else>{{ excerpt(note) }}</template></span
            ></span
          >
          <span class="note-row-meta"
            ><span class="note-tags"
              ><i v-for="tag in note.tags" :key="tag">{{ tag }}</i></span
            ><time
              :datetime="
                showArchived && note.deletedAt ? note.deletedAt : note.updatedAt
              "
              >{{
                showArchived && note.deletedAt
                  ? `Archived ${formatDate(note.deletedAt)}`
                  : formatDate(note.updatedAt)
              }}</time
            ><span
              ><button
                v-if="showArchived"
                class="flat-button"
                type="button"
                :disabled="Boolean(restoringNoteId)"
                :aria-busy="restoringNoteId === note.id"
                @click.stop="restoreNote(note)"
              >
                <span v-if="restoringNoteId === note.id" class="restore-spinner" aria-hidden="true"></span>
                Restore</button
              ><button
                v-else
                class="flat-button danger"
                @click.stop="archiveNote(note)"
              >
                Archive
              </button></span
            ></span
          >
          <button
            v-if="!showArchived"
            type="button"
            class="note-pin-button"
            :aria-pressed="note.pinned"
            :aria-label="note.pinned ? `Unpin ${note.title || 'untitled note'}` : `Pin ${note.title || 'untitled note'}`"
            :title="note.pinned ? 'Unpin note' : 'Pin note'"
            @click.stop="togglePinned(note)"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 9V4h1V2H7v2h1v5c0 1.66-1.34 3-3 3v2h5.97v8h2v-8H20v-2c-2.21 0-4-1.79-4-4Z" /></svg>
          </button>
        </div>
      </div>
      <footer v-if="totalPages > 1 || totalItems || showArchived" class="notes-pagination">
        <div class="notes-pagination-summary">
          <span>{{ totalItems }} note{{ totalItems === 1 ? "" : "s" }}</span>
          <button class="flat-button" @click="toggleArchive">
            {{ showArchived ? "Active notes" : "Archive" }}
          </button>
        </div>
        <div class="notes-pagination-controls">
          <button
            class="flat-button"
            :disabled="page === 0"
            @click="previousPage"
          >
            Previous</button
          ><label class="size-field"
            ><span>Show</span
            ><NotesPageSizeSelect
              v-model="size"
              :items="pageSizes"
            /></label
          ><span>Page {{ page + 1 }} of {{ Math.max(totalPages, 1) }}</span
          ><button
            class="flat-button"
            :disabled="page + 1 >= totalPages"
            @click="nextPage"
          >
            Next
          </button>
        </div>
      </footer>
    </template>

    <template v-else>
      <div class="editor-toolbar" aria-label="Formatting toolbar">
        <button
          class="flat-button"
          aria-label="Back to notes"
          @click="closeEditor"
        >
          ← Notes
        </button>
        <span role="status" class="save-state" :class="editorLoading ? 'saving' : status">{{
          editorLoading
            ? "Loading…"
            : status === "saving"
              ? "Saving…"
              : status === "error"
                ? "Not saved"
                : "Saved"
        }}</span>
        <button
          v-if="status === 'error' && !conflictLatest"
          class="flat-button"
          type="button"
          aria-label="Retry save"
          @click="retrySave"
        >
          Retry save
        </button>
        <span class="toolbar-spacer"></span>
        <button
          class="flat-button"
          :disabled="!editor?.can().undo()"
          aria-label="Undo"
          @click="editor?.commands.undo()"
        >
          ↶</button
        ><button
          class="flat-button"
          :disabled="!editor?.can().redo()"
          aria-label="Redo"
          @click="editor?.commands.redo()"
        >
          ↷
        </button>
      </div>
      <div
        v-if="conflictLatest"
        v-dialog-focus
        class="note-conflict-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="note-conflict-title"
        aria-describedby="note-conflict-description note-conflict-preview"
        tabindex="-1"
        @keydown.esc.prevent
      >
        <section class="note-conflict-dialog card" tabindex="0">
          <h2 id="note-conflict-title">This note changed elsewhere</h2>
          <p id="note-conflict-description">The saved version is newer. Choose which version to keep.</p>
          <p id="note-conflict-preview" class="note-conflict-preview" tabindex="0">
            <strong>{{ conflictLatest.title || "Untitled note" }}</strong>
            <span>{{ conflictBodyText(conflictLatest) }}</span>
          </p>
          <div class="note-conflict-actions">
            <button class="flat-button" type="button" aria-label="Use saved version" @click="useSavedVersionAfterConflict">Use saved version</button>
            <button class="primary" type="button" aria-label="Keep my draft" @click="keepDraftAfterConflict">Keep my draft</button>
          </div>
        </section>
      </div>
      <div class="note-title-row">
        <input
          v-model="title"
          class="note-title-input"
          name="note-title"
          autocomplete="off"
          aria-label="Note title"
          :disabled="editorLoading"
          placeholder="Title"
          maxlength="240"
          @input="scheduleSave"
        />
        <div class="tag-editor"><LabelPicker :model-value="noteLabelIds" :labels="pickerLabels" label="Note labels" @update:model-value="updateNoteLabels" /></div>
      </div>
      <div ref="editorHost" class="rich-editor" :class="RICH_TEXT_CLASS">
        <EditorContent v-if="editor" :editor="editor" />
        <RichTextToolbar v-if="editor" class="note-toolbar" :editor="editor" :line-history="selected?.lineEdits ? lineHistory : undefined" @update:line-history="toggleLineHistory" />
      </div>
      <p class="note-body-count" aria-label="Note body character count">
        {{ bodyCharacterCount.toLocaleString() }} / {{ NOTE_BODY_MAX_CHARACTERS.toLocaleString() }} characters
      </p>
      <p v-if="selected" class="note-dates">
        Created {{ formatDate(selected.createdAt) }} · Updated
        {{ formatDate(selected.updatedAt) }}
      </p>
    </template>
  </section>
</template>

<style scoped>
.notes-page {
  max-width: 1200px;
  margin: 0 auto;
  color: var(--workspace-text);
}
.note-body-count {
  margin: 6px 0 0;
  color: var(--workspace-muted);
  font-size: 0.75rem;
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.notes-toolbar,
.editor-toolbar,
.notes-pagination {
  display: flex;
  align-items: center;
  gap: 16px;
}
.icon-button {
  width: 46px;
  height: 46px;
  border: 0;
  border-radius: var(--workspace-radius);
  background: var(--workspace-accent);
  color: var(--workspace-on-accent);
  font-size: 28px;
  line-height: 1;
  cursor: pointer;
}
.notes-toolbar {
  margin-bottom: 16px;
}
.notes-toolbar .icon-button {
  flex: 0 0 auto;
  margin-left: auto;
}
.search-field {
  flex: 1;
}
.search-field input,
.tag-editor input {
  width: 100%;
  border: 1px solid var(--workspace-control-border);
  background: var(--workspace-surface);
  padding: 9px 11px;
  font: inherit;
  border-radius: var(--workspace-radius);
}
.size-field {
  display: flex;
  gap: 8px;
  align-items: center;
  color: var(--workspace-muted);
  white-space: nowrap;
}
.size-field .v-select {
  width: 82px;
}
.note-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
  align-items: stretch;
  gap: 12px;
  padding-top: 8px;
}
.note-pin-button {
  position: absolute;
  top: 10px;
  right: 10px;
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
  border: 0;
  border-radius: 50%;
  color: var(--workspace-muted);
  background: transparent;
  cursor: pointer;
}
.note-card-link {
  position: absolute;
  inset: 0;
  z-index: 1;
  border-radius: inherit;
}
.note-card-link:focus-visible {
  outline: 2px solid var(--workspace-accent);
  outline-offset: -2px;
}
.note-row button {
  position: relative;
  z-index: 2;
}
.note-row .note-pin-button {
  position: absolute;
}
.note-pin-button:hover,
.note-pin-button[aria-pressed="true"] {
  color: var(--workspace-accent);
  background: var(--workspace-control-hover);
}
.note-pin-button[aria-pressed="true"] {
  background: var(--workspace-accent);
  color: var(--workspace-on-accent);
  box-shadow: 0 3px 8px rgb(0 0 0 / 16%);
}
.note-pin-button[aria-pressed="true"]:hover {
  background: var(--workspace-accent-strong, var(--workspace-accent));
  color: var(--workspace-on-accent);
}
.note-pin-button svg {
  width: 18px;
  height: 18px;
  fill: currentColor;
}
.note-row {
  position: relative;
  width: 100%;
  min-height: 142px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  border: 1px solid var(--workspace-border);
  border-radius: 10px;
  padding: 14px;
  background: var(--workspace-surface);
  transition:
    background-color 160ms ease,
    border-color 160ms ease,
    box-shadow 160ms ease,
    transform 160ms ease;
}
.note-row:hover,
.note-row:focus-within {
  background: var(--workspace-hover);
  border-color: var(--workspace-border);
  box-shadow: 0 5px 16px rgb(0 0 0 / 7%);
}
.note-row-main {
  min-width: 0;
  padding-right: 36px;
  display: grid;
  align-content: start;
  gap: 8px;
}
.note-row-main strong {
  display: -webkit-box;
  overflow: hidden;
  font-size: 16px;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}
.note-row-main span {
  display: -webkit-box;
  overflow: hidden;
  color: var(--workspace-muted);
  line-height: 1.5;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
}
.note-row-meta {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  justify-items: stretch;
  gap: 10px;
  color: var(--workspace-muted);
  font-size: 12px;
  white-space: nowrap;
}
.note-tags {
  display: flex;
  flex-wrap: nowrap;
  justify-content: flex-start;
  gap: 5px;
  max-width: 100%;
  overflow: hidden;
}
.note-row-meta > .note-tags {
  grid-column: 1 / -1;
}
.note-row-meta > time {
  grid-column: 1;
  align-self: center;
  justify-self: start;
  white-space: nowrap;
}
.note-row-meta > span:last-child {
  grid-column: 2;
  justify-self: end;
  display: flex;
  align-items: center;
  gap: 4px;
}
.note-tags i,
.note-tag {
  font-style: normal;
  color: var(--workspace-muted);
  background: var(--workspace-selected);
  padding: 4px 8px;
  font-size: 11px;
}
.note-tags i {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.notes-pagination {
  justify-content: space-between;
  padding: 18px 0;
  color: var(--workspace-muted);
  font-size: 13px;
}
.notes-pagination-summary,
.notes-pagination-controls {
  display: flex;
  align-items: center;
  gap: 10px;
}
.notes-empty,
.notes-error {
  padding: 30px 0;
  color: var(--workspace-muted);
}
.notes-error {
  color: var(--workspace-danger);
}
.editor-toolbar {
  border-bottom: 1px solid var(--workspace-border);
  padding: 0 0 12px;
}
.toolbar-spacer {
  flex: 1;
}
.save-state {
  color: var(--workspace-muted);
  font-size: 13px;
}
.save-state.error {
  color: var(--workspace-danger);
}
.note-conflict-backdrop {
  position: fixed;
  z-index: 1200;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgb(0 0 0 / 42%);
}
.note-conflict-dialog {
  width: min(100%, 440px);
  max-height: calc(100dvh - 40px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 24px;
  border: 1px solid var(--workspace-border);
  border-radius: var(--workspace-radius);
  background: var(--workspace-surface);
  color: var(--workspace-text);
  box-shadow: 0 18px 50px rgb(0 0 0 / 20%);
}
.note-conflict-dialog h2 {
  margin: 0 0 10px;
}
.note-conflict-dialog p {
  margin: 0 0 20px;
  color: var(--workspace-muted);
}
.note-conflict-preview {
  display: grid;
  gap: 4px;
  max-height: 96px;
  overflow: auto;
  overscroll-behavior: contain;
  overflow-wrap: anywhere;
}
.note-conflict-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
}
.note-conflict-actions button {
  min-height: 44px;
  touch-action: manipulation;
}
.note-title-input {
  width: 100%;
  border: 0;
  background: transparent;
  font: inherit;
  font-size: 26px;
  font-weight: 650;
  letter-spacing: -1px;
  padding: 0;
}
.note-title-input::placeholder {
  color: var(--workspace-muted);
  font-weight: 400;
  opacity: 0.65;
}
.note-title-input:focus {
  outline: none;
  box-shadow: none;
}
.tag-editor {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  align-items: center;
  border-bottom: 1px solid var(--workspace-border);
  padding: 0 0 14px;
}
.tag-editor input {
  border: 0;
  padding: 6px 0;
  width: 180px;
  flex: 1;
  min-width: 150px;
}
.tag-editor input:focus,
.tag-editor input:focus-visible {
  outline: none;
  box-shadow: none;
}
.note-tag button {
  min-width: 24px;
  min-height: 24px;
  max-width: none;
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  padding: 0 0 0 5px;
}
.label-suggestions {
  position: absolute;
  z-index: 2;
  top: calc(100% - 8px);
  left: 0;
  min-width: 220px;
  max-width: min(360px, 100%);
  display: grid;
  padding: 5px;
  border: 1px solid var(--workspace-border);
  background: var(--workspace-surface);
}
.label-suggestion {
  border: 0;
  background: transparent;
  color: var(--workspace-muted);
  cursor: pointer;
  padding: 8px 10px;
  text-align: left;
  font: inherit;
}
.label-suggestion:hover,
.label-suggestion:focus-visible,
.label-suggestion.active {
  background: var(--workspace-selected);
}
.rich-editor {
  min-height: 420px;
  padding: 20px 0;
}
.rich-editor :deep(.ProseMirror) {
  min-height: 380px;
}
/* The formatting toolbar stays in view above the floating tracker while a long note scrolls. */
.note-toolbar {
  position: sticky;
  bottom: calc(88px + env(safe-area-inset-bottom));
  z-index: 1;
  margin-top: 12px;
  border: 1px solid var(--workspace-border);
  border-radius: 8px;
  background: var(--workspace-surface);
}
.note-dates {
  color: var(--workspace-muted);
  font-size: 12px;
  border-top: 1px solid var(--workspace-border);
  padding-top: 12px;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
@media (max-width: 650px) {
  .notes-toolbar {
    align-items: center;
    gap: 8px;
    flex-direction: row;
  }
  .notes-toolbar .icon-button {
    margin-left: 0;
  }
  .search-field {
    min-width: 0;
  }
  .note-row-meta {
    display: grid;
    align-items: center;
  }
  .notes-pagination {
    align-items: flex-start;
    flex-direction: column;
  }
  .notes-pagination-controls {
    width: 100%;
    justify-content: space-between;
    gap: 8px;
  }
  .notes-pagination-controls .size-field {
    position: relative;
    z-index: 16;
  }
  .notes-pagination-controls .size-field .v-select {
    min-width: 82px;
  }
  .notes-pagination-controls .size-field > span {
    display: none;
  }
}
.note-row-main {
  flex: 1;
  color: inherit;
  text-decoration: none;
}
.note-tag {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.note-row-main:hover strong {
  text-decoration: underline;
}
.restore-spinner {
  display: inline-block;
  width: 12px;
  height: 12px;
  margin-right: 5px;
  vertical-align: -2px;
  border: 2px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  animation: notes-restore-spin 0.8s linear infinite;
}
@keyframes notes-restore-spin {
  to { transform: rotate(360deg); }
}
.note-row-meta {
  min-width: 0;
  max-width: none;
  white-space: normal;
}
.note-tags i {
  overflow-wrap: anywhere;
}
.icon-button:hover {
  background: var(--workspace-accent-hover);
}
.note-title-row {
  display: flex;
  align-items: center;
  gap: 18px;
  border-bottom: 1px solid var(--workspace-border);
}
.note-title-row .note-title-input {
  min-width: 0;
  flex: 1;
}
.note-title-row .tag-editor {
  flex: 0 1 42%;
  border-bottom: 0;
  padding-bottom: 0;
}
.rich-editor :deep(.ProseMirror) {
  scroll-margin-bottom: 180px;
}
@media (max-width: 700px) {
  .note-tag button {
    min-width: 44px;
    max-width: none;
  }
  .note-row-meta {
    max-width: 100%;
  }
  .note-row {
    min-height: 168px;
    padding: 16px;
  }
}
@media (max-width: 700px) {
  .note-title-row {
    align-items: stretch;
    flex-direction: column;
    gap: 0;
  }
  .note-title-row .tag-editor {
    flex-basis: auto;
    padding-bottom: 10px;
  }
  .floating-tracker-panel {
    max-height: calc(100dvh - 24px);
    overflow-y: auto;
    overscroll-behavior: contain;
  }
}
@media (prefers-reduced-motion: reduce) {
  .note-row {
    transition: none;
  }
  .restore-spinner {
    animation: none;
  }
}
</style>

<style>
.notes-page-size-menu .v-list {
  min-width: 82px;
  padding: 4px;
  border: 1px solid var(--workspace-control-border);
  border-radius: var(--workspace-radius);
  background: var(--workspace-surface);
  color: var(--workspace-text);
}
.notes-pagination .size-field .v-field {
  min-height: 44px;
}
.notes-page-size-menu .v-list-item {
  min-height: 44px;
  border-radius: var(--workspace-radius);
  color: var(--workspace-text);
}
.notes-page-size-menu .v-list-item:hover,
.notes-page-size-menu .v-list-item--active {
  background: var(--workspace-hover);
}
</style>
