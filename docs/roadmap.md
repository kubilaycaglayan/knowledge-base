# Knowledge Base UI roadmap

## Integrations

- [x] Log OAuth and discovery endpoints ahead of Spring Security with safe diagnostics, expose RFC 9728 path-suffixed `/.well-known/oauth-protected-resource/mcp`, reject `/oauth2/revoke`-invalidated OAuth tokens immediately on `/mcp` and in Settings, and prune invalidated grants and stale abandoned consent rows.
- [x] Restrict MCP OAuth reads to the intersection of the stored grant and the
  current access token's scopes, including after a reduced-scope refresh.
- [x] Cancel OpenAI consent without granting checked permissions or issuing an authorization code.
- [x] Use the application theme control and palettes across OpenAI login, account confirmation, and consent; default to the system preference.

- [x] Preserve HTTPS in OAuth login redirects behind the trusted reverse proxy.

- [x] Provide scoped, expiring read-only MCP credentials and a Streamable HTTP
  endpoint for AI clients; manage tokens in Settings. See [MCP setup](mcp.md).
  OpenAI connections require account confirmation, support account switching and user-provided labels, and remain separately revocable after web sign-out.
- [x] Add an isolated OAuth authorization-code + PKCE connection for the OpenAI
  plugin, selectable read scopes, refresh rotation/replay revocation, discovery,
  and per-user connection revocation. Production dashboard verification remains
  a deployment task.
- [x] Keep MCP report responses compact, fetch individual notes as plain text,
  and align the documented Codex server name with the plugin.

- [x] Set a clear 20,000-character limit for note bodies in the web editor and
  API; rich-text document metadata remains separate from the body-text limit.
  PostgreSQL no longer indexes the entire body in a B-tree, so full-length
  notes save successfully while remaining searchable through the trigram index.

- [x] Remove the floating timer's Discard session action and the Path and Note
  card Move up/Move down buttons; keep drag reordering for Paths and Notes.

- [x] Show an accessible loading status on the Sessions page until the first
  session-history request resolves; do not flash the empty state while data is
  still loading.
- [x] Page jumps in global search: typing a main page's name (Board, Logs,
  Notes, Calendar, Reports, Settings, …) lists it under Pages above the
  record results, matched instantly in the browser; Enter on the top match
  goes straight there without waiting for the record search. Cards follow
  Pages and precede the other record groups. Temporary `/development` tooling
  is excluded from authenticated navigation and page shortcuts.
- [x] Global search: ⌘K/Ctrl+K (or the header Search button) opens a search
  of every owned path, board, label, note, card, log, session, and calendar
  day from any page. Results are grouped by type with highlighted matches,
  snippets, Archived and path/label badges, and a per-type "Show more"; arrow
  keys move, Enter opens, ⌘/Ctrl+Enter opens a new tab, and every result is a
  real link. Records also match through their path and labels, and near-miss
  spellings are offered when nothing matches literally. Logs, Labels, and the
  Board card search moved their own shortcut to `/` (see
  `docs/global-search-acceptance-checklist.md`).
- [x] Every record has its own address: `/sessions/:id` and `/logs/:id` open
  the record in a dialog over its list (view, edit, remove, start again, show
  in list), `/paths/:id` and `/labels/:id` open their history,
  `/calendar?date=YYYY-MM-DD` selects a day, `/notes?archived=1&q=` opens the
  filtered notes archive, and `/board/archive` marks a linked archived card or
  board. Log times and session dates in the lists link to their addresses.

- [x] Replace the Calendar page's “New label” input with an “Add or create label” picker that searches every label, puts labels hidden from Calendar on a day as chips without changing their visibility, and creates new labels shown everywhere; the Labels list keeps showing only Calendar labels, and a label used on calendar days can still be hidden from Calendar (see `docs/calendar-label-picker-acceptance-checklist.md`).

- [x] Show when each note and board card body line was last edited, like git
  blame: the server stamps lines on save (V64 `line_edits`) and returns
  `lineEdits`. The web editors' "Line history" toolbar toggle (`?lines=1`)
  shows a locale-formatted time and date gutter, and lines not yet saved show
  "Unsaved".
  While the gutter is on, a polite live region announces the caret line's
  number and edit time to screen readers ("Line 2, edited …"), verified with
  Orca in CI.
- [x] Show per-line edit times in the iOS Notes editor: a Line history toggle
  lists each body line with its time ("Unsaved" for lines typed since the last
  save), with VoiceOver labels. `NoteLineHistory` runs its XCTest cases on
  Linux in CI.
- [x] Protect web Note edits from accidental navigation and conflicting saves:
  confirm before discarding an unsaved draft, keep autosaving if the user stays,
  and show the newer title and body when another window saves first so the user
  can choose the saved version or explicitly retry their draft against its
  version (see `docs/ototest/03-acceptance-checklist.md`, FLOW-09.12–09.13).
- [x] Gantt date controls work with keyboard input for moving/resizing scheduled
  cards and selecting a range on undated cards; phone-width touch can set a
  single date with a 44px target. The control recovers from lost pointer capture
  without saving a partial drag (see `docs/ototest/03-acceptance-checklist.md`,
  FLOW-08.18–08.19).
- [x] Build the iOS app and run its unit tests and the notes UI tests (Line
  history included) in an iPhone simulator on every push (CI job `ios`).
- [x] iOS: `NoteDocument.plainText` keeps each heading, paragraph, code line,
  and hard-broken line separate (it used to join a heading to the next line
  and drop hard breaks); `scripts/check-ios-note-document.sh` runs its XCTest
  cases on Linux in CI.
- [x] Web: the plain-text copy has one line per body line, and the Chrome
  extension edits the note body serialized to Markdown rather than that copy,
  so saving a web note from the extension (old notes included) no longer adds
  blank paragraphs between blocks and keeps lists, quotes, and code blocks.
- [x] The server derives every document note's plain-text copy (search and
  excerpts) from its body, and V65 rewrote existing notes' copies, so old
  blank-line and Markdown copies no longer show in excerpts or search.

- [x] Warm up the other pages in the background after the first load (route chunks plus the default Sessions, Paths, Labels, Notes, Calendar, Reports, and Logs data, and the saved board with its Kanban columns and Gantt window), with a 10 minute cooldown, quiet start delay, one-at-a-time requests, and no warm-up in automated browsers (see `docs/warmup-cache-acceptance-checklist.md`).

- [x] Keep report aggregation independent from the chosen date range; default the chart selector to the full range after date changes and allow focusing on available data (see `docs/report-range-selector-acceptance-checklist.md`).
- [x] Show the same range selector in bar and Sankey reports, preserving its selection across chart switches and filtering Sankey buckets and flows to the selected interval.

- [x] Standardize the nav bar on every page (same width in the board Gantt view, 10px bottom margin) and route the logo home without a page reload, reusing cached session data.

- [x] Keep the Gantt card list visible in full-width mode by allowing the timeline's clipping container to span the shell.

- [x] Simplify the timeline heading and add a Today icon between its date fields, preserving the visible window length.

- [x] Add “No marker” to web calendar label assignments to omit them from reports; keep “Marker” as the default.

- [x] Search labels by name with `/` focus (it was ⌘K/Ctrl+K until global search took that shortcut), Escape to clear, and a shareable `q` URL filter.

- [x] Open the label picker when any part of its control is clicked, including
  the “Choose labels…” placeholder and selected label chips; keep the chevron
  available to open or close it.

- [x] Share tracker fields, queued saves, and synchronization across web routes;
  persist idle selections per account and reconcile them in web, extension,
  and iOS clients, including reconnects and labels created on another client.
- [ ] Validate the shared idle-selection flow on an iOS simulator (requires macOS).

- [x] Expand timer and session descriptions to a 5,000-character limit with
  actionable validation errors.

- [x] Starting a new timer with a completed session's Start again button keeps
  its Path and labels while leaving the new description empty.

- [x] Preserve unfinished timer drafts across live snapshots and queue edits made during active saves.

- [x] ⌘/Ctrl+Enter in the web tracker's description starts the session with the
  typed text, or saves it and stops the running session; plain Enter adds a newline.

- [x] Pause a running session and resume it later from the web tracker. Pausing
  records the worked segment; the server keeps the paused total and context, and
  the resumed segment carries that total so the clock counts on
  (`docs/session-pause-acceptance-checklist.md`).
- [ ] Show paused sessions with Pause/Resume controls in the iOS app and the
  Chrome extension; they currently show a paused session as idle.

- [x] Rebuild native iOS authentication from the web design with password login,
  registration, Google SDK token exchange, and Keychain session persistence.
- [ ] Milestone 2: bring the iOS sign-in and unauthenticated flows to one-to-one
  parity with the current web behavior, states, accessibility, and regression
  coverage (see `docs/ios-milestone-2-sign-in-parity.md`).
- [x] Capture the Milestone 2 web auth state/token matrix and direct browser
  reference checks; native implementation and device acceptance remain open
  (see `docs/ios-auth-state-matrix.md`).
- [x] Implement the first mobile-web-derived iOS workspace milestone: Sessions,
  server-owned timer controls, scoped labels, paginated history, session editing,
  deletion confirmation, light/dark theme parity, and WebSocket/REST reconciliation.
- [x] Finish the aggregate simulator UI-test pass for the new Sessions editor on
  the local Xcode 26.5 runner: all 9 UI cases pass on iPhone 17 Pro.
- [x] Milestone 3: bring the iOS `/logs` page to parity with the current web
  behavior, states, grouping, labels, optimistic editing, accessibility, and
  regression coverage (see `docs/ios-milestone-3-logs-parity.md`).
- [x] Milestone 4: bring the iOS `/labels` page to parity with the current web
  behavior, scopes, colors, dialogs, destructive recovery, accessibility, and
  regression coverage (see `docs/ios-milestone-4-labels-parity.md`).
- [x] Present label visibility as “Don’t show in” in web and iOS label editors,
  with Calendar hidden for newly created labels and no existing-label migration.
- [x] Give labels created outside the Labels page (session tracker, Sessions,
  note tagging, extension, iOS Sessions) the same default: everywhere except Calendar.
- [x] Add a Notes tab to the Chrome extension with a title-only list, note
  creation, Markdown and plain-text editing, focused editor layout, editor-local scrolling,
  restoration of the open note when the popup is reopened, and a visible back
  button plus adjustable, remembered height in the note editor. Markdown
  shortcuts cover bold, inline and block code, lists, and quotes.
- [x] Show each label's history on the web Labels page (History icon button):
  first and last use, uses per kind, monthly tracked hours, hours of day, and
  related labels (see `docs/label-history-acceptance-checklist.md`).
- [x] Let the label color circle open a focused color palette on the web Labels
  page; choosing a color saves immediately without opening the label editor.
- [x] Let people pin labels in the Logs list label picker so frequent labels
  appear first; remember pins for the Logs view in the current browser.
- [ ] Show label history in the iOS app (the API is ready).
- [x] Add a separated related-records section to web label history, with paginated
  sessions, calendar dates, note excerpts, and logs.
- [x] Milestone 5: bring the iOS `/notes` page to parity with the current web
  behavior, rich-text editing, autosave/conflict recovery, labels,
  archive/restore, accessibility, and regression coverage (see
  `docs/ios-milestone-5-notes-parity.md`).
- [ ] Milestone 6: bring the iOS `/paths` page to parity with the current web
  behavior, path management, history, merge/remove recovery, accessibility,
  and regression coverage (see `docs/ios-milestone-6-paths-parity.md`).
- [ ] Milestone 7: bring the iOS `/calendar` page to parity with the current web
  behavior, date grid, day/range editing, labels, accessibility, and regression
  coverage (see `docs/ios-milestone-7-calendar-parity.md`).
- [ ] Complete live Google consent smoke verification with the owner's iOS OAuth client.

- [x] Preserve sign-in across deployment outages and API recreation, keep error
  dispatches from causing false sign-outs, and verify token continuity in smoke tests.

- [x] Establish the approved flat workspace design.
- [x] Extend its shared shell, typography, controls, and flat sections to Sessions,
  Paths, session labels, Timeline, Calendar, Notes, Reports, Imports, and authentication.
- [x] Add persistent light/dark selection, system default, early theme bootstrap,
  and theme-aware dropdowns, dialogs, date picker, and charts.
- [x] Show report Sankey data as chronological path-aggregate columns for days,
  weeks, or months, with flows between adjacent periods.
- [x] Keep the report date interval unchanged when switching daily, weekly,
  monthly, quarterly, and yearly chart aggregation.
- [x] Provide quarter date presets and rolling range presets independently of
  chart aggregation.
- [x] Add repeatable browser review for all routes and both themes, keyboard
  interaction, responsive layouts, and sparse/error/long-content states.
- [x] Allow Google-only accounts to add password sign-in from Settings while
  retaining Google OAuth sign-in.
- [x] Allow a path to be merged into another owned path from its edit controls,
  with searchable target selection, confirmation, and server-side session transfer.
- [x] Discard timers stopped before 2 seconds so accidental starts do not create sessions.
- [x] Preserve path and label colors, scopes, and assignments in Knowledge Base imports and exports.
- [x] Allow each path to override its Gantt bar text color, with automatic light/dark contrast as the default.
- [x] Include logs, timestamps, and label assignments in Knowledge Base imports and exports, including batch undo.
- [x] Add user-scoped native WebSocket timer snapshots with REST polling fallback for web and legacy clients.
- [x] Edit individual sessions directly from a path’s history dialog.
- [x] Compact rich-note cards, preserve clean rich-text clipboard output, keep
  mobile editing controls visible, and add pinned/custom-ordered paths.
- [x] Add timestamped, owner-scoped text logs with chronological groups and in-place editing.
- [x] Let users assign one or more reusable `LOG`-scoped labels to logs from the log timeline.
- [x] Add a persistent Clockify import toggle to the extension settings, gating
  both the floating report overlay and automatic imports.

Continue applying these foundations to future web features. Native iOS and
extension design work remains outside this web redesign; their API contracts,
compatibility identifiers, and server-owned timer rules remain unchanged.

- [x] Resolve the September 2026 timer, session, notes, mobile layout, and page-title regressions; acceptance criteria are recorded in `docs/bug-acceptance-checklists.md`.
- [x] Add hourly Neon snapshot refreshes alongside seven-day local backups, with explicit target confirmation, integrity verification, and documented disposable-database recovery.
- [x] Rename the Neon-specific backup settings to provider-neutral `BACKUP_DB_*` names (`BACKUP_DB_URL`, `BACKUP_DB_URL_POOLED`, `BACKUP_DB_CONFIRM`, `BACKUP_DB_ENABLED`) and the status file to `backups/backup-db-status.env`.
- [x] Add the first web-first multi-board vertical slice with user-owned boards,
  statuses, cards, archive/restore, path and `BOARD` label relationships, a
  mobile Kanban view, and a date-filtered Gantt view. iOS parity remains a
  later milestone.
- [x] Extend the board slice with shared Kanban/Gantt mutation reconciliation,
  cursor pagination and explicit page retry, stale-response protection,
  ownership/error tests, mobile/desktop Axe coverage, and disposable visual
  evidence.
- [x] Mark today across the Gantt chart and support dragging cards and resizing
  either date, with whole-day snapping, save failure feedback, and accessible
  date editing through the card dialog.
- [x] Keep every active board card in the Gantt name gutter regardless of dates
  or selected window, and keep the gutter sticky during horizontal scrolling.
- [x] Refine the web board: dialog-based board creation, flat single-row
  board tabs, per-column card creation through an optional card-create
  `statusId`, and a per-board settings dialog for the board name, status
  create/rename/reorder/archive, and board archival. Cards open in a flat,
  auto-saving editor (path, priority, status, date range, labels, title, body;
  ⌘/Ctrl+Enter closes) framed by the card's path colour.
- [x] Give every path its own board from birth (V45 backfills existing paths),
  named after the path and with its cards bound to it; a Show on board switch
  in the path edit form hides or shows it after an in-app confirmation. A
  single Manage boards gear opens a Boards dialog that lists every board,
  opens its settings (with a Back button to the list), and pins or
  drag-reorders any board, so custom boards can sit between path boards; board
  tab order stays independent of the Paths page. Merging paths moves board
  cards by status name.
  Acceptance: `docs/path-boards-acceptance-checklist.md`.
- [x] Let each Kanban column sort its cards by priority from a header toggle.
  The sort is stored on the status (V46) and applied by the server to card
  pages, so dense columns stay in order; sorted columns ignore in-column
  reordering. Board cards share the note body formatting, Add board lives in
  the Boards dialog, and untitled cards stay blank.
  Acceptance: `docs/board-column-sort-acceptance-checklist.md`.
- [x] Start a session from a board card: cards on path boards, or with a path,
  show the tracker's play button (the shared `TimerRunButton`) in their editor,
  and on the card itself while it is in the In Progress column, while no timer
  runs. A running timer hides the card buttons without shifting the cards. The
  button starts a timer for that path with the card title as the description.
  Acceptance: `docs/board-card-timer-acceptance-checklist.md`.
- [x] Closing a card's dialog rings that card on the board, and the ring
  fades out over 3 seconds (static, then removed, with reduced motion).
  Acceptance: `docs/card-close-highlight-acceptance-checklist.md`.
- [x] Rich-text formatting toolbar at the bottom of note and card bodies
  (text style, bold, italic, underline, strikethrough, lists, checklist,
  quote, code block), with paragraphs one line apart.
  Acceptance: `docs/rich-text-toolbar-acceptance-checklist.md`.
- [x] Card dialog layout: the path picker is a Vuetify select in the header,
  label chips show their names, there is no autosave text, and every header
  and footer control has its own slot on desktop and phone.
  Acceptance: `docs/card-dialog-layout-acceptance-checklist.md`.
- [x] Make board cards individually shareable: opening a card records its id
  and owning board in the board URL, and opening that URL directly loads the
  same card editor. Closing the editor clears the card selection from the URL.
- [x] Label board cards with `BOARD` labels from a searchable Vuetify chip
  picker in the card editor footer; cards show one compact, clipped row of
  label chips between the priority and the title.
- [x] Store user preferences on the server: the theme and Kanban width live
  in `user_preferences` (V48) behind `GET/PUT /preferences`, and the tracker's
  recent paths are derived from time entries. The browser keeps only the
  sign-in token and a first-paint cache.
  Acceptance: `docs/user-preferences-acceptance-checklist.md`.
- [x] Show every board at once: an icon-only All boards button left of the
  board tabs merges every tab board's columns by name, mixes their cards by
  position or priority, and badges each card with its board. Cards stay fully
  editable; dropping or adding a card into a column its board lacks creates
  that column, and the editor's Board select moves a card between boards.
  Column sort cycles Unsorted, Priority first, and Priority last (V49), and
  the Boards page serves boards it already loaded from the Pinia cache.
  Acceptance: `docs/all-boards-view-acceptance-checklist.md`.
- [x] Configure optional priority, status, and path chips beside Gantt timeline
  bars from board settings; save these display choices with the user's board
  preferences (V63).
- [x] Show an arrow at the timeline edge on the row of each dated Gantt card
  outside the visible dates; a left arrow starts the timeline at that card
  and a right arrow ends it at the card's end date.
  Acceptance: `docs/gantt-offscreen-arrows-acceptance-checklist.md`.
- [x] Highlight a Gantt card's label, row and bar for four seconds after it is
  created, gets, changes or loses dates, or has any other property edited;
  several changed cards stay highlighted at once.
  Acceptance: `docs/gantt-change-highlight-acceptance-checklist.md`.
- [x] Keep the Gantt width toggle fully visible in the timeline header, left of
  the vertical scrollbar, and keep that scrollbar visible at full width.
- [x] Hide or show the Gantt card list from a round toggle on the timeline's
  top-left edge, so the timeline can use the whole width; the choice is kept
  per browser.
  Acceptance: `docs/gantt-card-list-toggle-acceptance-checklist.md`.
- [x] Keep the timer WebSocket as the web's live channel in production: route
  `/ws/*` through the Cloudflare proxy (and standalone Vite), ping idle
  sockets every 30 seconds, and skip focus/visibility refetches while the
  socket is connected.
- [x] Pinning a note, path, or board puts it at the end of the pinned items
  (V52 `pinned_at`); pinning drops the manual slot and unplaced pins sort
  after placed ones in pin order.
- [x] Keep archived notes indefinitely: the nightly 30-day archive purge is
  removed, so no background job deletes notes and any archived note can be
  restored.
- [x] Keep an empty Notes archive understandable and navigable: show
  “No archived notes.” and leave the Active notes action available after the
  last archived note is restored.
- [x] Remember the Boards page state on the server: the open board, the
  Kanban/Gantt view and range, and the card search are stored in
  `user_preferences` (V53) and restored on `/board` after other pages,
  reloads, and new sign-ins; URL parameters still win. All boards is the
  default and the fallback for a board that left the tabs.
  Acceptance: `docs/board-state-acceptance-checklist.md`.
- [x] Remember ordered Gantt sort rules, including ascending or descending
  priority/date direction, in the user's board state (V55).
  Acceptance: `docs/board-state-acceptance-checklist.md`.
- [x] Store Gantt full-width state independently from Kanban width (V56).
- [x] Navigate Gantt time with native horizontal scrolling and render date cells
  only around the viewport, keeping the visible date stable across long journeys.
- [x] Lazy-load the Gantt scroll range: start at ±2 months and extend by two
  months near either end instead of a fixed multi-year scroll space.
- [x] Move Gantt date controls into the toolbar and combine path/board choices
  in its All boards dropdown.
# OAuth connection reliability

- OAuth connection pages permit the ChatGPT callback in their form policy; browser verification covers login and consent redirects.
