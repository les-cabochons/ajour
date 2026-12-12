# Library Docs

Use this file as the local index for important library choices. Check official docs before changing APIs or upgrading versions.

## Package Management

- pnpm workspace
- root command surface: `just`
- package manager: `pnpm@10.7.0`

## Web App

- React 19
- Vite 8
- TypeScript 5.8
- Tailwind CSS 4
- shadcn UI package
- Base UI React
- TanStack Router
- TanStack Router Devtools in development
- Remix Icon React
- date-fns
- zod
- ExcelJS
- react-markdown with remark-gfm and remark-breaks
- decode-named-character-reference, for character references in description frontmatter
- CodeMirror 6 (`@codemirror/state`, `view`, `language`, `commands`, `lang-markdown` and `@lezer/highlight`) for Markdown editing
- `@pierre/diffs` for Deck's diffs, with Shiki highlighting in the library's worker pool (`worker-portable.js`)
- `@tanstack/react-virtual` (3.14.26) for Deck's huge pull requests: the review page's rows and the guide tree's ticks, above their thresholds

## Web UI Usage

- Feature code should import app controls from `apps/web/src/components/ui`, not directly from Base UI, shadcn internals, or other primitive packages.
- Base UI is wrapped by local files such as `button.tsx`, `checkbox.tsx`, `dialog.tsx`, `dropdown-menu.tsx`, `context-menu.tsx`, `input.tsx`, `popover.tsx`, `select.tsx`, `switch.tsx`, and `tabs.tsx`.
- App-specific repeated surfaces live in `apps/web/src/components/app-surface.tsx`.
- The plugin settings form renders plugin fields through `apps/web/src/features/settings/plugin-settings-ui.tsx`. A secret field, of any type, is `secret-field.tsx`: it shows the saved secret's state, never a value. The connection form is `connection-form.tsx`, the Vault page `settings-vault-page.tsx`, and their rules (chips, last use, reminder dates, the Vault's groups and notices, a connection row's status) are pure modules in `apps/web/src/domain/plugins/`.
- Settings exposes installed capabilities through `/settings/plugins`; the catalog owns activation and links to `/settings/plugins/$pluginId`, where plugin-specific forms and connection actions live.
- Use `@remixicon/react` for icons. Keep icon imports in feature modules or local UI modules; do not inline custom SVGs for common actions.
- Render markdown text, such as backlog item descriptions, through `Markdown` in `apps/web/src/components/markdown.tsx`. It lazy-loads the parser from `markdown-renderer.tsx`, so do not import `react-markdown` elsewhere.
- Edit Markdown text through `MarkdownEditor` in `apps/web/src/components/markdown-editor.tsx`. It lazy-loads CodeMirror from `markdown-editor-view.tsx`, so do not import `@codemirror/*` elsewhere. It uses `markdownLanguage` without the `markdown()` helper, which would also load HTML, CSS and JavaScript highlighting. The text stays Markdown: markers are dimmed and the marked-up text is styled, and the editor never rewrites text the user did not touch. `preloadMarkdownEditor()` starts the download from an Edit button's pointer or focus.
- Use `Checkbox` from `apps/web/src/components/ui/checkbox.tsx` for app checkboxes, including indeterminate selection states.
- Render a diff's hunk through `DiffHunk` in `apps/web/src/components/diff-hunk.tsx`, a thin wrapper over `@pierre/diffs`'s `PatchDiff`, given the hunk's patch from the local API. It mounts each hunk when it nears the screen, through one shared `IntersectionObserver`, and lazy-loads the library with the first one, so do not import `@pierre/diffs` elsewhere. Lines wrap (`overflow: "wrap"`), and `styles/deck.css` gives them the app's mono face and change colors through the library's CSS variables. Show something after a line, such as a review thread, through its `annotations` and `renderAnnotation` (the library's line annotations, slotted into its shadow root), and highlight lines with `highlight` (its `selectedLines`). Its `data-hunk` attribute names the hunk's box for code that measures the page. Its lines are highlighted in two module workers of the library's pool, made by `components/diff-highlighter.ts` from `@pierre/diffs/worker/worker-portable.js?worker&url`, which takes each grammar from the page instead of bundling its own copies. Vite builds workers as ES modules (`worker.format`), so a worker can split into chunks.
- Virtualize a long list of rows whose heights vary through `@tanstack/react-virtual`'s `useVirtualizer`, as `features/deck/virtual-review-sections.tsx` and `features/deck/guide-tree.tsx` do. A list of fixed-height rows can stay on `visibleRows` (diagnostics events).

## Web Domain Modules

- Persisted local-state contracts and pure selectors: `apps/web/src/domain/local-state.ts`
- Workflow state normalization, the Done flag, CRUD and ordering transitions, and source state mapping reconciliation: `apps/web/src/domain/backlog/workflow-states.ts`
- Work-item hierarchy: every parent lookup and child index goes through `getWorkItemHierarchy` (`parentOf`, `subitemsOf`, `descendantsOf`, built once per work item list) or its helpers `getParentWorkItem`, `getDirectChildWorkItems` and `getDescendantWorkItems`, with `isSubitem`, parent validation and inherited mapping rules: `apps/web/src/domain/backlog/work-item-hierarchy.ts`. A synced item's identity is its source, connection and source id, keyed by `sourceIdentityKey` in `packages/shared/source-identity.ts`, which the local API's Sync review uses too. Never key or match synced items by source id alone.
- Source items (#362, ADR 0037): the items each sync reported around the backlog, kept under their own key outside the local state and Undo by `apps/web/src/lib/source-items.ts` (`useSourceItems`, `recordSyncedSourceItems`, `removeConnectionSourceItems`), with their pure rules in `apps/web/src/domain/backlog/source-items.ts`. Where a parent opens, as a backlog item or a source item: `resolveParentReference` in `apps/web/src/domain/backlog/work-item-references.ts`, the one reference rule. The local API splits a sync's answer into candidates and source items in `readSyncedItems` (`apps/api/src/server.ts`), so the items around the candidates, which plugins send as `contextItems`, never reach staging, done handling or the source states.
- A backlog item's action options, the same on every surface: `getBacklogItemActionOptions` in `apps/web/src/domain/backlog/backlog-item-action-options.ts`, read from the app's state by `readBacklogItemActionOptions` (`features/backlog/backlog-item-action-options.ts`). The tool "Open in" names: `getSourceToolName` in `domain/backlog/source-tool-name.ts`, never a product name in core. Subitem progress (closed, total, hours left) over entries: `getSubitemProgress` in `domain/backlog/subitem-progress.ts`.
- Work-item estimate normalization, display values, reversible logged-time adjustments, overrun tracking, and imported baselines: `apps/web/src/domain/backlog/work-item-estimates.ts`
- Manual work-item creation, hierarchy-aware edits, ordering, deletion, and estimate-conflict decisions: `apps/web/src/domain/backlog/work-item-transitions.ts`
- Which synced items have comments, the New divider, edited comments and page merging: `apps/web/src/domain/backlog/comments.ts`. The thread is `features/backlog/backlog-item-comments.tsx`, and each item's last visit lives in `lib/comments-seen.ts`, outside the local state.
- Backlog item status (settle, unsettle, archive, restore), priority changes and their source writes, snooze, the Returned mark and the sidebar's item order: `apps/web/src/domain/backlog/backlog-item-lifecycle.ts`
- Description frontmatter, the YAML-like block Ajour reads (decoding character references with `decode-named-character-reference`), its fields and its `timelog`: `apps/web/src/domain/backlog/description-frontmatter.ts`. Applying a timelog to an item's project and task, on save and when the user asks, and how an item differs from its timelog: `apps/web/src/domain/backlog/description-timelog.ts`. Which frontmatter sections are open lives in `lib/frontmatter-sections.ts`, outside the local state.
- Pull request fact reconciliation, local lifecycle, snooze, Returned, visibility and seven-day closure retention: `apps/web/src/domain/pull-requests/pull-request-lifecycle.ts`
- Deck's review page rules: a file's note, why a file shows no lines, a hunk's accessible name and its row count: `apps/web/src/domain/deck/review-diff.ts`. The guide or Files A–Z order, the section J and K go to, the page's local viewed marks and a guide tree tick's length: `apps/web/src/domain/deck/guide.ts`. Why the files show A–Z without a guide (`noGuideNote`), and a huge pull request's thresholds and rows (`virtualized`, `treeVirtualized`, `reviewRows`), are in `guide.ts` too. The summary's problem, sections and kind labels: `apps/web/src/domain/deck/summary.ts`, shown by `features/deck/pull-request-summary.tsx`. The page's changes are `features/deck/pull-request-changes.tsx`, read through `features/deck/use-pull-request-read.ts`, with `review-sections.tsx`, `virtual-review-sections.tsx`, `review-scroll.ts`, `thread-gutter.tsx` and `guide-tree.tsx`. An open ask, about a concern or a summary line, lives in `features/deck/deck-ask-sessions.ts`, above the rows, so it outlives its header; Regroup's states are `apps/web/src/domain/deck/regroup.ts`, shown by `features/deck/deck-regroup.tsx`; a revoked consent, told to every window by `lib/deck-consent-revocations.ts`, drops its answers. A test drives the real virtualizer in jsdom with `test-support/virtual-geometry.ts`.
- Deck's review bot and review policy (#986–#988, ADR 0028): `apps/web/src/domain/deck/review-policy.ts` holds the rules, their checks against Ajour's own facts, MUST NOT beating MAY and an unreadable fact holding a MUST NOT rule, and the instructions sent as `{{review.policy}}`. `domain/deck/review-bot.ts` holds which pull requests the bot reviews (one run per repository, `handoffMayRun` from `packages/shared/handoffs.ts` deciding what still runs), what it sends (`reviewBotSendPlan`), its signature, and the check that the draft is unchanged. `features/deck/review-bot-send.ts` runs a send against the code host, the guard and the store; `review-bot-runner.tsx` starts runs and sends, loaded by `review-bot-host.tsx` only once a repository has the bot. The list an MCP client's `list_pull_requests` reads is `domain/deck/agent-pull-requests.ts`.
- Synced work-item identity, local-decision-preserving merge, missing-item archive provenance, done-category archives, and estimate-sync updates: `apps/web/src/domain/backlog/work-item-sync.ts`
- Clock and decimal-hours formatting and hours-input parsing: `apps/web/src/domain/time/duration.ts`. Every hours field reads its text with `readDurationInput` and one of its limits (`ENTRY_DURATION_LIMIT`, `DAY_CAPACITY_LIMIT`, `PLANNED_HOURS_LIMIT`); no field parses hours on its own.
- Timesheet entry creation, editing, deletion and tombstones, ordering, marking as committed, and linked estimate adjustments: `apps/web/src/domain/time/timesheet-entry.ts`
- Committed copies, change detection (added, updated, deleted), the week's change list and the names an external timesheet matches: `apps/web/src/domain/time/timesheet-commit.ts`
- Submitted weeks: the one rule `isDateLocked`, their normalization, the write check every store write runs, Submit week and Reopen week: `apps/web/src/domain/time/locked-weeks.ts`
- Commit page lines (grouping, comment merging) and the week summary warnings: `apps/web/src/domain/time/timesheet-submission.ts`
- Timesheet import normalization, conflict detection, draft lifecycle, project/task recovery, and commits: `apps/web/src/domain/time/timesheet-import.ts`
- Timer hydration, single-active-timer enforcement, start/edit/cancel/save/continue transitions, elapsed duration, and continued-entry replacement: `apps/web/src/domain/time/timer-transitions.ts`
- Imported browser review preservation, timeline materialization, dismissals, commits, and rule creation: `apps/web/src/domain/time/timeline-transitions.ts`
- Project task budgets and consumption: `apps/web/src/domain/projects/task-budget.ts`
- What a task commits as (sent, Not known yet, Local only), the one resolver the Commit page and agent tools read: `apps/web/src/domain/projects/commit-target.ts`
- The time sync rules (#692, #694, #696, ADR 0018): which saved entries take part, the sync key, a round's changes from the synced copies, applying its answer, taking the other system's adds, edits and deletes through the entry transitions in `domain/time/timesheet-entry.ts`, putting back the edits and deletes made there in a submitted week, the entries it holds and why, starting and stopping with the Time entries switches, normalization and the connection's status line: `apps/web/src/domain/projects/time-sync.ts`. Sync review's held time entries: `features/settings/time-sync-review.tsx`. The runner beside the project source runner, which plans, sends and keeps each round as a `time_sync.round` job, and times the rounds (2 s after a store write, a check every 5 s while the window shows and every 60 s while it is hidden, at once while changes wait, backing off after a failure), keeping each connection's cursor in memory for checks (#843, ADR 0021): `apps/web/src/lib/time-sync.ts`. `features/layout/backlog-auto-sync-scheduler.tsx` starts it and shows its failures in the connection's toast.
- A managed project's budget card figures (Not counted yet, estimated Remaining, reconciliation): `apps/web/src/domain/projects/project-budget.ts`
- Project task import normalization: `apps/web/src/domain/projects/task-import.ts`
- Project task/workbook import transitions and the canonical transfer-row contract: `apps/web/src/domain/projects/project-import.ts`
- Format-neutral project dataset workbook adapter and built-in default shape: `apps/web/src/features/settings/settings-projects.ts`
- Excel workbook loading and the sheets a schema plugin imports from: `apps/web/src/lib/workbook-sheets.ts`
- Import tasks… on a project, through the picked schema plugin or column C: `apps/web/src/features/projects/project-task-import.ts`
- Project/task creation, hydration, ordering, edits, and archive transitions: `apps/web/src/domain/projects/project-transitions.ts`
- Persisted project icon contract: `apps/web/src/domain/projects/project-icon.ts`

Keep React rendering and runtime adapters outside these modules. For example, the persisted project icon contract lives in `domain`, while `ProjectIcon` rendering and uploaded-image preparation live in `apps/web/src/lib/project-icons.tsx`.

## Web Workflow Modules

- Time-entry draft seeding, metadata normalization, exact-duration preservation, validation, and save/relocation values: `apps/web/src/features/time/time-entry-editor.ts`. It also decides what Save and switching entries write. The one entry form, `features/time/time-entry-editor-form.tsx`, consumes this model in every host.
- Plugin settings reconciliation, background snapshot subscriptions, stale-response rejection, and serialized commands: `apps/web/src/features/settings/plugin-settings-workflow.ts`. Its React adapter is `use-plugin-settings-workflow.ts`; secret form drafts stay in the page and transports stay in `lib/app-api.ts`.
- Canonical backlog task editor fields, parsing, validation, drafts, patches, hierarchy exclusions, and time-note fallback: `apps/web/src/features/backlog/backlog-task-editor.ts`
- Project task draft seeding, budget and adjustment parsing, exact-duration preservation, validation, and what Save and switching tasks write: `apps/web/src/features/projects/project-task-editor.ts`. Project form drafts (display name following the full name, trimmed values): `apps/web/src/features/projects/project-form.ts`.
- Hierarchical project/task selection and capped mixed-term search for time entry: `apps/web/src/features/projects/project-task-picker.tsx` and `apps/web/src/features/projects/project-task-search.ts`
- Shared pointer-reordering session, geometry, row shifts, overlay positioning, and document state: `apps/web/src/lib/table-drag.ts`
- The renderer's wide events: `apps/web/src/lib/wide-events.ts` creates the emitter with the launch context; `lib/store-command-events.ts` runs each store command as its event, from the `STORE_COMMANDS` table in `lib/local-store.ts`, with the fields that need the state before and after in `lib/store-command-fields.ts`; `lib/app-boot.ts` emits `app.boot`; `lib/preference-events.ts` emits `preferences.update` for device UI settings; `features/feedback/app-error-handler.ts` emits `app.error`. See `docs/logging-strategy.md`.
- Keyboard shortcuts: `apps/web/src/lib/shortcuts.ts` is the registry (action id, keys, label, scope) with key matching, the text-field guard and key labels. Menus, tooltips and the palette read keys from it. `lib/shortcut-handlers.tsx` has the one window key listener (`ShortcutProvider`, mounted in the router root) and `useShortcut(id, handler, layer)`. A page handler wins over an app handler for the same action, so the Time page handles N and T while it is open and `features/layout/use-global-shortcuts.ts` handles them elsewhere. [, ], D and W only have Time page handlers. Pinned task digits are digit chords: they match `event.code` (Digit1 to Digit0) so Shift+digit works on every layout, the handler receives the digit, and they stay quiet while any entry editor is open (`lib/entry-editor-presence.ts` counts mounted editor forms) or a Week Grid cell (`data-grid-cell`) has focus. A digit chord wins over "?" when both match, so Shift+6 starts slot 6 on Canadian French layouts. Shortcuts with scope "item" (Edit, Delete, Move up, focus arrows and the others of "Focused rows and cards") stay out of the window listener (`APP_SHORTCUTS`): the focused row runs them through `lib/item-keys.ts`, only while the row itself has focus. Add a key to the registry only when its handler ships.

The backlog editor module is feature-local because its vocabulary and commands belong to the backlog workflow. The drag module is runtime-aware and cross-feature, so it belongs in `lib`.

### Backlog views

- Selection, filtering, grouping and ordering: `domain/backlog/backlog-view.ts`. Its `splitBacklogShelves` takes settled and archived items out of the groups for the Settled and Done shelves. Its `isBacklogReorderPeer` says which items a drag or Alt+Up and Alt+Down moves an item among under each ordering.
- Device-local preferences: `lib/backlog-view-settings.ts`. Ordering stays in local state.
- Page orchestration: `features/backlog/backlog-page.tsx`.
- Display controls and filters: `features/backlog/backlog-display.tsx`.
- Shared row/card controls: `features/backlog/backlog-item-surface.tsx`.
- Read-only details and immediate property pickers: `features/backlog/backlog-peek.tsx`.
- Pointer moves: `features/backlog/use-backlog-drag.ts`, using `lib/table-drag.ts`. It clamps the drop order and the drop line to the dragged item's peers.
- The sidebar's hover card: `features/backlog/backlog-item-hover-card.tsx`. What it shows, including where an item comes from and the pull requests whose title names it: `domain/backlog/backlog-item-summary.ts`. When it opens, moves and closes: `lib/row-hover-card.ts`.
- The Undo module also captures custom work-item ordering. Group moves and their order change form one undoable operation.

## Desktop

- Electron
- Electron Builder configuration in `apps/desktop/electron-builder.config.cjs`
- NSIS updater packaging and macOS DMG/ZIP update artifacts are produced through
  `apps/desktop/scripts/run-builder-command.cjs`
- desktop bootstrap in `apps/desktop/electron`
- GitHub release selection, tag-to-package-version mapping, and update
  availability checks: `apps/desktop/electron/update-check.cjs`
- Application update state, check-only polling, confirmed Windows downloads, track-bound cancellation,
  and installer handoff:
  `apps/desktop/electron/automatic-update.cjs`
- Update checks cross the context-isolated preload/IPC bridge; the renderer does
  not fetch releases or open arbitrary external URLs directly.
- Plugin sources (ADR 0012): reading `ajour.json` per host, signature and
  trust checks, hashed file downloads and packing:
  `apps/desktop/electron/plugin-sources.cjs`. The catalog over every source,
  its cache and built-in fallback: `apps/desktop/electron/plugin-catalog.cjs`
  and `apps/desktop/electron/plugin-catalog-seed.cjs`
- Catalog settings, the source list with pinned keys, and Allow installing
  unsigned plugins: `apps/desktop/electron/plugin-catalog-settings.cjs`. The
  unsigned install warning: `confirmUnsignedInstall` in
  `apps/desktop/electron/main.cjs`
- Plugin origins and Deactivate unsigned plugins: `apps/api/src/storage.ts`
  (`pluginOrigins`, `unsignedPluginsEnabled`)
- Main-process failures:
  - Every IPC channel registers through `apps/desktop/electron/ipc-listeners.cjs` (`ipc.handle`, `ipc.onMessage`, `ipc.answerSync`), so none can throw into main, a failed `sendSync` request answers null, and each call emits its wide event. The channel table, with each channel's event, is `apps/desktop/electron/ipc-channels.cjs`, which `just typecheck` checks against the catalog. `just typecheck` also checks main.cjs's registrations against the table (`apps/desktop/tsconfig.json`, loose JS checking). No code registers with `ipcMain` directly.
  - `apps/desktop/electron/window-recovery.cjs` reloads a crashed window, but the third crash within a minute asks Reload or Quit instead. It also asks about a hung window or a failed load.
  - `apps/desktop/electron/navigation.cjs` decides whether a navigation stays in the app, opens in the system browser, or is blocked.
  - `apps/desktop/electron/stop-within.cjs` bounds the local API stop before a quit or an update.
- Application menu per platform and build type: `apps/desktop/electron/app-menu.cjs`.
- Native right-click menus: `apps/desktop/electron/context-menu.cjs` validates the renderer's items and builds the object and edit menu templates; `apps/web/src/lib/native-context-menu.ts` turns an action set into those items.
  Action items send shortcut registry ids to the renderer over
  `ajour:menu-action`; role items run Electron roles in main. The renderer key
  listener stays the one binding path for registry keys. Single keys never
  become native accelerators: macOS shows them in the label, as "Day (D)", and
  Windows shows them unregistered. Production builds have no Reload or DevTools.

## API

- Local API lives in `apps/api`
- Plugin package validation and installation: `apps/api/src/plugin-package.ts`. Every archive-validation error carries the code `invalid_archive` (`INVALID_PLUGIN_ARCHIVE`); a Node system error is marked only on a path inside the extraction folder, such as a manifest or entrypoint the archive lacks, and never for a full, locked or busy disk.
- Plugin discovery, request/reply validation, and package mutation coordination: `apps/api/src/plugin-host.ts`
- Shared admission, quota, cancellation, timeout, termination, shutdown drain, `plugin_operation` events and result validation: `apps/api/src/plugin-operation-lifetime.ts`. Each plugin/data-shape manager owns a separate four-operation quota.
- The runtime port every plugin operation runs through (start, settle, terminate, for a plugin id and its package directory) and the result and error bounds: `apps/api/src/plugin-runtime.ts`. Both hosts take a `runtime`, and `createAppApiServer` and `startAppApiServer` take `pluginRuntime`.
- The standalone API's runtime, which runs nothing and answers "Plugins need the desktop app": `DesktopRequiredPluginRuntime` in `apps/api/src/plugin-runtime.ts`. The desktop app's runtime is the sandboxed renderer runtime below. No worker-thread runtime exists.
- The plugin method table, the arguments each export receives in order, derived from the shared operation contracts: `apps/api/src/plugin-methods.ts`.
- The in-process fake runtime for plain Node tests, never for the app: `apps/api/src/test-support/in-process-plugin-runtime.ts`.
- Connection credentials: `apps/api/src/connection-credentials.ts`. Every read or write of a secret value goes through it: which fields are secret (marked `secret: true`, and for redaction a stored key the manifest no longer declares, except Ajour's own), `mergeSecretsForSave` for a save (a secret left empty keeps the saved value, a new value replaces it, and a field listed in the request's `removeSecrets` is deleted; removing a field that isn't secret, or one the save also replaces, is a 400), `editableValues` for what a form may show, `connectionCredentials` for one request's secret values, redaction and plugin error message, and `pluginConnection` for the connection a plugin receives. Agent task settings marked secret follow the same save rules, and the runner's overview leaves their values out. Its second half works with the vault on a `SecretHolder` (a connection's config, or a plugin's agent task settings): `moveHolderToVault` moves plain-text secrets in (or seals a missing plugin's values whole, and splits them once it is back), `readHolderSecrets` reads them back and says why a holder pauses, and `splitSave` divides a save between the state file and the vault.
- The vault: `apps/api/src/secret-vault.ts`, the `SecretVault` port and `FileSecretVault`, which owns `app-api-vault.json`, its check value and the round trip that proves encryption. Its cipher in the desktop app is `apps/desktop/electron/secret-cipher.cjs`; tests use `apps/api/src/test-support/memory-secret-vault.ts`, a fake with injectable failures. The move at load is state version 8, `apps/api/src/vault-migration.ts`, which the storage also runs at runtime (`settleSecrets`). Plugin operations get their connection through `AppApiStorage.connectionForOperation`, which throws `ConnectionPausedError` for a connection whose secrets can't reach the plugin.
- Plugin error messages: `apps/api/src/plugin-errors.ts`. Every route that runs a plugin operation on a connection answers and stores a last error with `connectionCredentials(manifest, ...configs).errorMessage(error)`, which replaces each secret connection value with `[secret]`, including one a cut split, then bounds the message, and records the error with `unit.fail(error, { secrets })` using the same credentials' `secrets`, whose scrubber redacts the same values. A data shape operation has no connection and uses `connectionlessPluginErrorMessage`, which only bounds. Text a plugin writes in a successful result, such as a field's sync message or the connection summary, goes through the credentials' `redaction`, built once per connection and request. The overview redacts a stored last error and summary the same way. An operation's connection holds no secret (only the broker reads them, ADR 0010), so the host has two layers: the broker scrubs what a service sends back, and the host scrubs a plugin's own words with the connection's secrets, read from the vault only at that moment and dropped after (`scrubbingCredentials` in `server.ts` for a route's error and field messages, and the plugin host's `secretValues` option for the operation's event). Routes redact with the manifest the plugin host admitted the call with: each operation of `PluginManager` takes an optional `PluginAdmission` callback, which gets that manifest right before the plugin's run starts. For several texts of one connection in one request, reuse one `ConnectionRedaction` and call its `text` and `summary`: each secret's KMP table is built once, a secret longer than a text is read only for the cut rule, each text stays within `TEXT_WORK_BUDGET` and the whole request within `REQUEST_WORK_BUDGET`, and a text past either becomes `UNCHECKED_TEXT`. `connectionRedaction` gives it the request budget. The pure redaction (`ConnectionRedaction`, `redactSecretValues`, their helpers and the per-text budget) lives in `packages/wide-events/secret-redaction.ts`, which the wide-event error scrubber shares; `plugin-errors.ts` keeps the request budget, and `redactPluginText` for one text. The same entry point holds the redaction of a whole answer, which the credential broker uses: `secretEchoForms` gives the forms a secret is echoed in (URL-encoded, JSON- and HTML-escaped, base64, and for an address that is a secret its path and query and the parts of it that aren't common words), and `SecretBytesRedaction` finds them all in one Aho-Corasick pass, letters in any case, within `BYTES_WORK_BUDGET` bytes read and `MAX_FORM_BYTES` of forms; past either it checks nothing, and the broker drops the answer. Ajour's own connection field ids: `RESERVED_CONNECTION_FIELD_IDS` in `apps/api/src/connection-values.ts`.
- The credential broker, an API 4 plugin's only way to the network (ADR 0010, #389): `apps/api/src/credential-broker.ts` sends each request, follows the redirects the policy allows, scrubs the answer, applies the limits and records the `plugin.request` event and Access review's records. It re-exports its port, `apps/api/src/broker-port.ts`: `CredentialBrokerPort.forOperation`, the request, answer and error types, and `BROKER_LIMITS`. Where a request may go, by the admitted manifest and the connection (the URL from the saved address, the endpoint and access-choice match, the auth scheme's headers, the headers a plugin sets): `apps/api/src/broker-policy.ts`. A plugin's rate and request slots: `apps/api/src/broker-limits.ts`. Private-address ranges and address comparison: `apps/api/src/broker-addresses.ts`. The desktop transport and resolver, on Electron's `net` and a session of the broker's own: `apps/desktop/electron/broker-transport.cjs`. Plain Node tests send with `apps/api/src/test-support/node-broker-transport.ts`. On a save, the fields an API 4 plugin's validation answer can't change (the base address, the Basic user and the secrets) are `pluginNetworkFieldIds` in `packages/shared/plugin-api-4.ts`, applied by `api4SavedConfig` in `connection-credentials.ts`.
- The sandboxed renderer runtime, which runs every plugin, in development and packaged builds (ADR 0007, #390): `apps/desktop/electron/plugin-renderer-runtime.cjs` implements the runtime port, opens one hidden page per plugin, closes its session's exits, relays its worker's calls to the run's broker and reports blocked attempts. What a plugin's session lets through, the files its origin serves with their CSP, and who an IPC call comes from: `apps/desktop/electron/plugin-renderer-policy.cjs`. When plugins stay off at launch or for a renderer that isn't sandboxed: `apps/desktop/electron/plugin-sandbox.cjs`. Ajour's own page, page script, worker bootstrap and preload: `apps/desktop/electron/plugin-host/`. The real-Electron check with fixture plugins: `apps/desktop/sandbox-check/` and `apps/desktop/scripts/check-plugin-sandbox.mjs`. The release check of the official plugins in a packaged build: `apps/desktop/sandbox-check/official-plugins.cjs`, its packaging config `apps/desktop/plugin-release.config.cjs` and its launcher `apps/desktop/scripts/check-plugin-release.mjs` (`just plugin-release-package`, `just plugin-release-check`).
- Local API state file: `apps/api/src/storage.ts`. A write goes to a temp file beside the state file, is flushed, then renamed over it, so a crash leaves the last complete file; a rename Windows refuses for a moment is retried, and the file stays 0600 (`apps/api/src/atomic-file.ts`, which the vault file shares). Versions and migrations: `apps/api/src/state-migrations.ts`, numbered steps run in order from the version a file was written in, then the current version's normalization in `storage.ts`. A new version appends one step. Step 10 rewrites the official GitHub plugin's legacy saved addresses for plugin API 4 (#403). A step may be async and use the load's context (the vault and the installed plugins' manifests); one that can't finish returns `holdVersion(state)`, which keeps the file at the version before it, with what it did, until a later load completes it. The agent runner's part of the state: `apps/api/src/agent-runner-state.ts`.
- Ajour's own clones for reviews (#1005, ADR 0029): `apps/api/src/deck-review-clones.ts` clones a repository the user picked no clone of into the local API's data folder, holds it while a review reads it, measures it, and deletes it once unused for 14 days or past the review clones' own size limit. `deck-clones.ts` reads it through `prepare(entry, signal, { orAjours: true })`, which only a review handoff passes.
- The review bot's guard (#997, ADR 0028): `apps/api/src/deck-review-guard.ts` scans what a bot would send (credentials, this computer's secret values, long random strings, links off the pull request's host), then has a `deck.guard` turn of the agent runner judge it, failing closed: no consent, no answer within three minutes, or an unclear answer keeps the review a draft.
- Hand-off worktrees (spec #857, ADR 0022): `apps/api/src/worktrees.ts`, the only module of Ajour that runs git itself. It makes a worktree for a backlog item inside its repository folder, and takes it back when the start fails. It also reads a worktree's status, previews and runs a delete, and forgets a worktree whose folder is gone (#862). Add every new git call there, through its `Git` runner, never elsewhere. Records, the Start in setting and the status and delete shapes: `packages/shared/worktrees.ts`. Its tests run real git in a temporary repository through the routes, on the harness in `apps/api/src/test-support/handoff-worktree-harness.ts`: `apps/api/src/handoff-worktree-routes.test.ts` for hand offs and `apps/api/src/worktree-routes.test.ts` for status, delete, forget and open.
- Project data-shape manifest and dataset contracts: `packages/shared/project-data-shapes.ts`
- Project data-shape discovery and operation orchestration, for the data-shape plugins in development folders and those installed through the plugin host: `apps/api/src/project-data-shape-plugin.ts` and `apps/api/src/project-data-shape-host.ts`
- Standalone Workday shape plugin: `plugins/workday-project-data` in `les-cabochons/ajour-plugins`
- `@modelcontextprotocol/sdk`: the MCP server over Streamable HTTP in stateless mode, at `/mcp/ajour`. Transport, authentication and the tool table: `apps/api/src/mcp-server.ts`. Client tokens: `apps/api/src/mcp-clients.ts`. Sessions, questions and activity: `apps/api/src/agent-sessions.ts`. Tool schemas: `packages/shared/agent-tools.ts`. The renderer side: `apps/web/src/lib/mcp-bridge.ts` holds the bridge connection and `features/agents/agent-tool-runner.ts` runs the tools.
- Deck's service (#779, #782): `apps/api/src/deck-service.ts` reads a pull request's file list and both versions of each changed file through the code host plugin, three files at a time with a retry while the plugin host is at its four operations, and cuts the hunks with `fileDiff`, `parseDiff` and `hunkToPatch` from `packages/review-deck/diff.ts`. The diff text is written off the main thread, in `packages/review-deck/diff-worker.ts` (started by `DIFF_WORKER_URL` from `diff-job.ts`), through `apps/api/src/deck-diffs.ts`: one worker for opens and one for preloads, so an open never waits behind a preload, each ending after two idle minutes, or when a diff it is writing is stopped, its queued diffs going to a new one. Each file gets `DECK_FILE_MAX_EDIT_LINES` (2,000 added and removed lines, jsdiff's `maxEditLength`, when both its versions have lines: an added, deleted or emptied file costs only its length), so a rewritten lockfile is too large on every computer alike, and `DECK_FILE_DIFF_BUDGET_MS` (500 ms, jsdiff's `timeout`) as the backstop; a file past either is written as one too large to read, with git's `index` line of its versions' hashes, which the since-review signatures take in, and answered with `tooLarge` and its line counts. Its guide is built from the same diff text and file versions by `apps/api/src/deck-guide-builds.ts`: one build at a time, the pull request just opened before every queued preload and stopping one running (it runs again after), each with a two-minute limit, in the worker thread `packages/review-deck/guide-worker.ts`, started by `GUIDE_WORKER_URL` from `guide-job.ts` so the API never loads the pipeline itself. The worker stays for the next build and ends after two idle minutes, or when a running build is cancelled. Each worker answers only its own builds, so an ending worker never fails the next one's. Titles and rationales are cut to the wire's limits. The worker then runs the summary's rules (`summarizeRules`, `packages/review-deck/summary.ts`, #789) on the files the pipeline parsed: each concern's kinds and the summary's lines, from the diff's paths and changed lines. While the worker builds, the service reads the pull request's linked tickets (`getLinkedTickets`, null when the plugin lacks it or fails, and read again on the next open), and `guideOf` in `apps/api/src/deck-summary.ts` adds them: the guide carries the summary into the content cache. Tests build what the worker answers in process with `builtFrom` (`apps/api/src/test-support/deck-guides.ts`). A failed or timed-out build answers the diff with `guide: null`, and that pull request isn't kept, so the next open builds it again. A preload skips a pull request it can't read and fails only when none could be read. The service keeps the diff and guide of the pull request on screen in memory until another one opens, which stops the first one's reads and build, and up to 20 preloaded ones, which `POST /api/deck/:pluginId/connections/:connectionId/preload` reads one file at a time, waiting while a pull request opens. A missing version the file list names fails the open. A plugin without the operations (`PluginExportMissing`) gets a 404 `not_supported` the page shows as "doesn't show changes yet". Its open route is `POST /api/deck/:pluginId/connections/:connectionId/open`, and its wire shapes `packages/shared/deck.ts`. Tests pass `deckGuideRuntime` to hold builds in process.
- `@playwright/mcp`: the browser tools the agent runner gives a coding agent. Pinned to an exact version, never fetched with `npx @latest`. Owned by `apps/api/src/agent-runner/playwright-mcp.ts`. For Ajour's Chrome window (ADR 0032) the local API runs it in process with `createConnection`, behind `/mcp/browser` (`apps/api/src/browser-mcp.ts`), and launches Chrome with the `playwright-core` it pins (`apps/api/src/agent-runner/ajour-chrome.ts`); My Chrome still runs its CLI with `--extension`.

## Plugins

- The official plugin packages live in the standalone
  `les-cabochons/ajour-plugins` repository, one folder under `plugins/` each:
  the Azure DevOps and Jira backlog plugins, the GitHub code host, the ICS
  calendar and the Workday plugins.
- Each plugin compiles to local JavaScript modules and packages
  `plugin.json` plus `dist/` into one `.ajour-connector` archive.
- Development builds load configured plugin directories; production builds
  only install packaged archives into the managed user-data plugin directory.
  Both run plugins only in the sandboxed renderer runtime, and both admit
  only plugin API 4.
- Desktop archive installation crosses the restricted preload/IPC bridge and
  calls the API runtime directly; it is not an HTTP endpoint.
- `plugin.json` (plugin API version 4) declares its capabilities:
  `"capabilities": { "connector": {}, "codeHost": {} }`, with at least one.
  The backlog capability is declared under the `connector` key until plugin
  API 4.
  Connections belong to the plugin and serve every capability it declares.
- Every plugin exports `validateConnection(config)`. A backlog plugin also exports
  `syncConnection(connection, workItems)`. A backlog plugin that declares
  `"connector": { "settle": true }` also exports
  `listSettleStates(connection, { sourceId })` and
  `writeSettle(connection, { sourceId, state?, priority?, assignee? })`. One
  that also declares `"assign": true` sends each item's `assignee` and
  exports `searchAssignees(connection, { sourceId, query, limit })`, whose
  ids the write takes back. The contract is in `packages/shared/plugins.ts`.
  See ADR 0001 and ADR 0017.
- A code host exports one function per entry of `codeHostOperations` in
  `packages/shared/code-host.ts`, each called as
  `operation(connection, request)`. The API exposes them at
  `POST /api/code-hosts/:pluginId/connections/:connectionId/:operation`.
  The GitHub code host lives in `les-cabochons/ajour-plugins`. See ADR 0002 and
  ADR 0003.
- A team plugin declares `"team": { "apiVersion": 1 }` and keeps a team's
  shared projects in step. Its payloads, page bounds and the team-owned fields
  are in `packages/shared/team-sync.ts`; the `createTeam` result is in
  `packages/shared/plugins.ts`. It exports `createTeam(config, request)` and
  `syncTeamProjects(connection, request)`; the API exposes them at
  `POST /api/teams/:pluginId/create` and
  `POST /api/teams/:pluginId/connections/:connectionId/sync`. The sync rules
  are in `apps/web/src/domain/projects/team-sync.ts`. The first team plugin is maintained separately. See ADR 0006.
- The project source capability (spec #502, #504) is plugin API 4 only and
  read only: `packages/shared/project-source.ts` owns the snapshot shape,
  the sync request and result, and `parseProjectSourceSyncResult`, which
  names a bad field's path. The plugin exports
  `syncProjects(connection, { cursor, trigger })`, where `trigger` is
  `manual` for a sync the user asked for (#686); the API exposes it at
  `POST /api/plugins/:pluginId/connections/:connectionId/sync-projects`
  and keeps the cursor per connection (`StoredConnection.projectSourceCursor`).
  Saving the connection drops the cursor, and a sync that was running then
  answers 409 and keeps nothing, since its answer may be for the old settings.
  The SDK's sample is `packages/plugin-sdk/tests/sample-project-source/`.
  Nothing in Ajour names a product: the plugin supplies the source's label
  and URLs.
- The time sync capability (spec #685, #691, ADR 0018) is plugin API 4 only
  and needs `projectSource`: `packages/shared/time-sync.ts` owns a round's
  request, changes, remote entries and answer, and `parseTimeSyncAnswer`,
  which names a bad field, refuses a change left unanswered or answered
  twice, and refuses an unchanged answer to a request that is not a check:
  a cursor and no changes (#843, ADR 0021). The plugin exports `syncTimeEntries(connection, request)`; the API
  runs it at
  `POST /api/plugins/:pluginId/connections/:connectionId/sync-time-entries`
  while the Time entries switch is on, and keeps nothing of a round. That
  switch starts off (`capabilityStartsOff` in `packages/shared/plugins.ts`):
  the state file lists, per plugin, the switches that start off and that the
  user turned on (`enabledCapabilities`), beside those that start on and
  that the user turned off (`disabledCapabilities`). Turning it on
  validates each connection with `timeSync` on first
  (`checkConnectionsWith` in `apps/api/src/server.ts`). The example plugin
  answers rounds from an in-memory remote, `packages/example/plugin/time-sync.ts`.
  The window runs the rounds and keeps their state per connection
  (`LocalAppState.timeSyncs`): see the time sync rules under Web Domain
  Modules.
- Sync reports each item's `stateCategory` and `stateDone`. The plugin decides
  which categories are done, and also reports Ajour's items that reached one,
  so Ajour archives them. The API returns those as `doneItems` and never stages
  them for review.
- Plugin API 4 (spec #381) is the only plugin API Ajour runs. Its manifest schema and
  derived hosts are in `packages/shared/plugin-api-4.ts`. The request rules
  the broker and the SDK's fake share, which paths an endpoint pattern
  matches, the header denylist and which access choices are on
  (`connectionAccessOn`), are in
  `packages/shared/plugin-request-rules.ts`, which imports nothing. The
  access summary and the difference between two manifests, which consent on
  updates uses, are in `packages/shared/plugin-access.ts`; its zod schemas
  for the overview and the stored consent are in
  `plugin-access-schemas.ts`, and `apps/api/src/plugin-consent.ts` decides
  what an update does to activation. Packaged and development builds admit
  only API 4 packages; an API 3 package stays installed, inactive, with "This plugin needs an update". Desktop supplies the sandboxed renderer runtime;
  standalone refuses all plugin execution. Agent tasks run only their
  declared MCP tools.
- `tldts`: the Public Suffix List, private section included, for
  `@ajour/shared`. Only `plugin-api-4.ts` uses it, to refuse a derived host
  rule on a suffix where anyone can register a name, such as `github.io`, and
  a derived host outside the registrable domain of its rule or base host. The
  packaged app copies it into the internal API runtime
  (`apps/desktop/scripts/prepare-internal-api.cjs`).
- The plugin SDK, `packages/plugin-sdk` (`@ajour/plugin-sdk`), is built for
  npm: the contract types, the `ajour` global's types and the
  `createFakeAjour` test fake. `scripts/generate-contract.mjs` generates its
  `lib/contract.ts` from the shared schemas and copies
  `plugin-request-rules.ts` to `lib/request-rules.ts` and
  `type-overrides.ts` to `lib/type-overrides.ts`, and its tests fail while
  any is stale. The published files import nothing outside the package.
- A `typeOverrides` connection field's value, the text fields an item type
  uses instead of the connection's, is read and written by
  `packages/shared/type-overrides.ts`, which imports nothing so the SDK can
  copy it. The connection form's rows are `features/settings/type-overrides-rows.ts`,
  and the item types of a connection's synced items come from
  `domain/backlog/source-item-types.ts`, each with one item's `sourceId`.
- A backlog plugin that declares `"connector": { "itemTypes": true }`
  exports `describeItemTypes(connection, { types: [{ name, sourceId? }] })`
  and answers, per type, an optional `iconSvg`, its `fields` and, by
  overridden field id, the `suggestions` to propose (#848). The schemas are
  `backlogItemTypesRequestSchema` and `backlogItemTypesResultSchema` in
  `packages/shared/plugins.ts`; the API runs it at
  `POST /api/plugins/:pluginId/connections/:connectionId/item-types`, a read
  that no access choice gates. `TypeOverridesField` calls it once per
  opening of a saved connection's form (`describeBacklogItemTypes` in
  `lib/app-api.ts`), and `missingField` and `otherItemTypes` in
  `type-overrides-rows.ts` turn the answer into hints and the Add a type
  options. The example tracker, `packages/example/tracker/`, answers it from
  memory for the tests.
- A settle's change to the source is a `pendingSourceWrite` on the work item,
  set by `settleBacklogItem`, a move or `changeBacklogItemPriority`, and
  cleared by `completeSourceWrite` or
  `failSourceWrite` in `domain/backlog/backlog-item-lifecycle.ts`. Undo drops
  it with the rest of the settle, and a sync leaves its values in place.

## Shared

- Shared domain package: `@ajour/shared`
- Contains validation schemas, plugin contracts, timeline aggregation, activity normalization, rules, and time utilities.

## Wide events

- Package: `packages/wide-events` (`@ajour/wide-events`), with no dependencies. There is no path mapping: the local API imports its root files by relative path, as it does `packages/shared`. It runs in the browser and in Node. The model is `docs/logging-strategy.md`, and the privacy rule ADR 0011.
- Entry points: `index.ts` (`createEmitter`, the envelope types, the synchronous scope), `catalog.ts` (Ajour's event names and `defineCatalog`, where every field declares `operational` or `sensitive`), `sinks.ts` (`nowhere`, recording and console sinks, `sinkFromSwitch` for `AJOUR_WIDE_EVENTS`, `fanOut`, `createPrivacyFilter`), `local-log-file.ts` (`createLocalLogFile`, the desktop main process's local log file, Node only), `trace-context.ts` (`traceparent`), `scrub.ts` (`scrubErrorMessage`), `secret-redaction.ts` and `node.ts` (`asyncContextScope`, Node only).
- A new event name, with its fields and outcome reasons, goes in `packages/wide-events/lib/ajour-catalog.ts`.
- Routine work that found nothing to do, such as a time sync check every 5 seconds, ends with `unit.quiet()`: the local log file leaves it out unless it failed or took 2 seconds or more (`QUIET_LIMIT_MS`). A plugin method with a "nothing changed" answer gives its invocation a `quiet` test (`PluginInvocation.quiet`), which the operation and the main process's page calls read. See `docs/logging-strategy.md` (Quiet noops).
- The local API's emitter: `apps/api/src/events.ts`. Its tests pass a recording sink as `eventSink`.
- The desktop main process's emitter and launch context: `apps/desktop/electron/main-events.cjs`. main.cjs loads the package by file URL, as it loads the local API, and hands the launch context to the local API (`launch`) and the renderer (`runtime.launch`). The desktop tests run main.cjs slices with `events` from `apps/desktop/recording-events.ts` in their VM globals. The local log file's settings, sweeps and IPC channels: `apps/desktop/electron/local-logs.cjs` and `local-log-settings.cjs` (ADR 0014).
- The local API's route table and request seam: `apps/api/src/routes.ts`. A new route is an entry in `ROUTES`, with its event name, and a handler in `createAppApiServer`. A new plugin method needs a name in `PLUGIN_OPERATION_EVENTS` (`apps/api/src/plugin-host.ts`).
- The packaged app copies the package into its internal API runtime (`apps/desktop/scripts/prepare-internal-api.cjs`).

## Review Deck

- Package: `packages/review-deck` (`@ajour/review-deck`), a copy of Review Deck's grouping pipeline (#595). `VENDORED.md` records the upstream commit, the layout and every local change. Change the copied files only to carry an upstream change or a change listed there.
- Entry points: `pipeline.ts` (`runPipeline`, `buildDiff`, `mergeConfig`, the result types, and `createPipelineDeps`, Ajour's `PipelineDeps`), `diff.ts` (`buildDiff`, `fileDiff` with its budget, `parseDiff` and `hunkToPatch` alone, without the parsers), `diff-job.ts` and `diff-worker.ts` (the diff worker), `saved.ts` (the `saved-reviews` format 4) and `stack.ts` (stack detection and trunk patterns). `pipeline.ts` runs in Node only; `diff.ts`, `saved.ts` and `stack.ts` also run in the browser. The local API imports `diff.ts`: its stricter `noUncheckedIndexedAccess` doesn't accept the pipeline's copied files, which the package's own tsconfig checks. The web app imports `stack.ts` as `@ajour/review-deck/stack.ts` (local change 9 in `VENDORED.md`): `apps/web/src/domain/deck/stacks.ts` (#788) takes only its trunk patterns, `isTrunk` and `shortBranch`, and builds its own graph, one repository of one connection at a time, by their `headRef` and `baseRef`, because Review Deck's `stackFor` and `stackIndex` read the whole list for each pull request (quadratic), fold the case of branch names and know nothing of forks. The graph indexes heads in the base repository once, links each pull request to the one open pull request from the branch it targets (none when two are), marks cycles and what sits above them in one walk, and `deckStackIndex` reuses each layer's depth and height, so a list costs one pass. `DeckPage` finds them once per change of the list (`useMemo`); a render only orders each group's rows with `groupByStack`, one pass over them.
- The desktop app ships the package in its internal API runtime, with jsdiff, graphology, `web-tree-sitter` and only the `package.json`, licence and wasm of each grammar package (`apps/desktop/scripts/prepare-internal-api.cjs`). `apps/desktop/internal-api-package.test.ts` runs the shipped pipeline on a file of every language and expects every grammar to load.
- Every diff is built with `buildDiff` from both versions of each file, so hunk ids are Review Deck's `path#index`, with 3 lines of context.
- Dependencies:
  - `web-tree-sitter` parses source files, with one grammar wasm per language from `tree-sitter-typescript` (TypeScript and TSX), `tree-sitter-python`, `tree-sitter-go`, `tree-sitter-rust`, `tree-sitter-java`, `tree-sitter-c-sharp`, `tree-sitter-ruby`, `tree-sitter-php` and `tree-sitter-cpp` (C and C++). `createPipelineDeps` resolves each wasm from its npm package. Only the wasm files are used: the grammars' native bindings are never built.
  - `graphology` and `graphology-communities-louvain` cluster related hunks into concerns.
  - `diff` (jsdiff) builds the diffs with `structuredPatch`.

## Documentation Lookup Rules

- For third-party API or framework questions, fetch current official docs before changing code.
- Prefer codebase patterns over generic documentation examples when they conflict.
- Record any important project-specific usage decisions in this file or in a dedicated doc under `docs/`.

- Backlog refresh and freshness: `features/backlog/backlog-refresh.tsx` renders the controls; `lib/backlog-sync-status.ts` publishes manual and scheduled activity; `domain/backlog/sync-freshness.ts` defines the age and overdue rules. A `refresh` sync imports into the backlog without review and uploads estimates like any sync; its optional `sourceId` scopes imports without archiving other items. Plugin `syncConnection` receives an optional third-argument `{ sourceIds }` hint, which older plugins may ignore; the host still filters a scoped result and rejects an absent item.

- Backlog visit refresh: `features/backlog/use-backlog-refresh-on-open.ts` starts one refresh per page visit. It shares `backlog-refresh-workflow.ts` with the manual controls; the workflow and scheduler recheck active connections immediately before starting each queued sync.

## Terminal CLI

- `apps/cli/src/main.ts` parses arguments and dispatches commands; `commands/` implements commands through `AjourClient`, never web imports.
- `client.ts` owns MCP transport, initialize version and tool compatibility errors. `config.ts` stores the connection; `output.ts` stores the Undo token.
- `refs.ts`, `dates.ts` and `lookup.ts` resolve user references. `format/` renders terminal tables and machine formats.
- `resources.ts` reads the development manual and version. `scripts/bundle.mjs` replaces it with embedded resources for the standalone binary; `bundled.ts` starts that bundle.
- `scripts/sea.mjs`, `sign-macos.mjs` and `archive.mjs` build, sign and archive independent release assets. `bundle.test.ts` executes a copied bundle without adjacent docs or package manifests.
- `src/test-support/terminal.ts` drives the real local API with a scripted renderer bridge for CLI integration tests. Browser acceptance routes intercept only browser requests, not CLI subprocesses.
