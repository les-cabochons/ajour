# Architecture

Ajour is a local-first time-tracking workspace built as a pnpm monorepo. Keep architectural changes aligned with the privacy boundary in `docs/local-first-architecture.md`.

## Global agent instructions

`packages/shared/agent-instructions.ts` owns the fixed file ids, exact thread-naming
block and deterministic status and edit rules. Desktop main loads it from the
same internal runtime directory as the API. `electron/agent-instructions.cjs`
owns file I/O, with an injected home and environment for tests. It supports UTF-8 with or without
a BOM and BOM-marked UTF-16 LE/BE, and refuses unsupported encodings. Writes use
an exclusive temporary file beside the target and an atomic rename, preserving
the existing mode. Duplicate or broken markers and linked files are refused.
The user text outside the managed span stays unchanged. Add ends with a newline. An adjacent `ajour:padding` HTML comment records whether
Add supplied a preceding newline. Remove deletes that comment and only the padding
Add introduced, including when the block has a user footer. Older blocks without
this comment retain their surrounding whitespace.

The restricted preload exposes list, preview and apply IPC calls. Main's shared
IPC wrapper checks the window session; each handler also checks the active
window. Requests contain a known file id, an action or an opaque preview token,
never a renderer-selected path or replacement text. Main retains previews and
compares the current bytes before replacing the file. Applies run serially.
Events record IPC metadata only, never instruction contents or paths.

The catalog resolves `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `GEMINI_CLI_HOME`,
`OPENCODE_CONFIG_DIR`, `XDG_CONFIG_HOME` and `COPILOT_HOME` from main's environment.
Gemini appends `.gemini` to its replacement home and reads `context.fileName` from
its user settings without writing them. Malformed settings or multiple context
filenames refuse editing with a message. Codex uses a non-empty
`AGENTS.override.md` before `AGENTS.md`. OpenCode V1 falls back to
`~/.claude/CLAUDE.md` only while its own global file is absent, so Add warns that
creating its file stops reading those Claude Code rules. The list names that
fallback when it already holds the block. Files must pass `access(W_OK)` and,
on POSIX, belong to the current user. Read-only files remain visible without actions.
Main retains the resolved preview path and refuses confirmation if the target changes.
It does not edit managed policy files. Path references checked on
2026-11-16: [Codex](https://learn.chatgpt.com/docs/agent-configuration/agents-md),
[OpenCode](https://opencode.ai/docs/instructions),
[Claude Code](https://code.claude.com/docs/en/memory),
[Gemini CLI](https://geminicli.com/docs/reference/configuration/), and
[Copilot CLI](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions).

## Runtime Surfaces

- `apps/web`: React 19 + Vite renderer. This is the main product UI for timers, time entries, backlog, projects, settings, and local import review.
- `apps/desktop`: Electron shell that wraps the web renderer and provides desktop packaging/runtime bootstrap. Right-click menus are the system's: the renderer sends an action set as plain items over `ajour:show-context-menu` and gets back the picked id, and main shows the edit menu on text fields (`electron/context-menu.cjs`).
  - Links and navigation from the window follow one policy, in `electron/navigation.cjs` (decided in #331):
    - The app is matched by protocol and host, not origin. Node gives `app://` and `file://` URLs the same `"null"` origin, so an origin check let any non-web URL replace the app in the window.
    - Only `http:`, `https:` and `mailto:` links open in the system browser or mail app.
    - Every other scheme is blocked, including `file:`, `vscode:` and `msteams:`. Such links no longer open, and a malformed URL is blocked, never thrown.
    - `window.open` to the app's own address does nothing.
- `apps/api`: Optional local API for plugin configuration, backlog sync, the plugin runtime port and broker, and local import flows.
- `apps/cli`: the `ajour` terminal CLI (spec #525). It reaches the running app only through the MCP endpoint, as an agent client, behind one `AjourClient` interface (`src/client.ts`), so every write follows the app's action sets and Undo; it holds no lifecycle rule. It imports `packages/shared` only. `src/refs.ts` parses TASK, ENTRY, DURATION, DAY and RANGE and picks from what the read tools list; `src/format/rows.ts` is the one row shape writes and prints share, and `src/format/log.ts` builds `ajour log`'s table, summaries, TSV and CSV from the read tools' output, computing no rule of its own beyond totals and the pace against day targets; each write keeps its `undoToken` in `$XDG_STATE_HOME/ajour/last-undo`, written privately like the token, for `ajour undo`. `just cli <args>` runs it from the repo.
- `packages/shared`: Cross-runtime domain types, validation schemas, normalization, aggregation, rule evaluation, and plugin contracts.
- `packages/plugin-sdk`: `@ajour/plugin-sdk`, the SDK plugin authors build plugin API 4 plugins with, published separately from the app. It imports nothing from the app or other packages at runtime; its contract types are generated from `packages/shared`.
- `packages/wide-events`: the wide-event model every runtime emits through: the envelope, the catalog of event names with a privacy class on every field, the emitter, W3C trace context, the error scrubber and the sinks. It runs in the browser and in Node. See `docs/logging-strategy.md`.
- `packages/review-deck`: Review Deck's grouping pipeline, copied in its upstream layout (#595, `VENDORED.md`). It builds a pull request's diff from both versions of each file, with Review Deck's hunk ids, groups the hunks into a guide, reads and writes the `saved-reviews` format, and finds stacks. The web app ends Deck's stacks at its `stack.ts` entry point's trunk patterns, and builds the stacks itself, from the branches the code host plugins put on pull request facts (`domain/deck/stacks.ts`, #788). The Deck service in the local API (`apps/api/src/deck-service.ts`, #779) cuts a pull request's hunks with its `diff.ts` entry point, from file contents it reads through the code host plugin, up to 40 file versions a run with `getFileContents` (#1008), or one a run with `getFileContent` from a plugin version that doesn't export it, which the API remembers so it asks once, writing the diff text in a `worker_threads` worker (`diff-worker.ts` through `apps/api/src/deck-diffs.ts`), so the API's main thread never runs jsdiff, and each file past `DECK_FILE_MAX_EDIT_LINES` (2,000 added and removed lines, when both versions have lines), or past `DECK_FILE_DIFF_BUDGET_MS` (500 ms) as the backstop, comes back too large to compare, and keeps what it read and built in the content cache (`apps/api/src/deck-content-cache.ts`, #781): one entry per connection, repository, pull request, base and head, under `deck-cache` in the local API's data folder, three files named by a hash of the key (contents, guide, then the meta file that says the entry is whole), each written atomically. Over the cap of Settings › Storage, kept in the state file (1 GB by default), merged and closed pull requests are evicted first, as syncs mark them, then the least recently used, never the pull request on screen. A file that doesn't read back drops its entry, deleting a connection drops its entries, and no cache error or event carries the folder's path. An open that names the head the window's last sync saw is answered from the cache without the plugin, and after each sync the window preloads the pull requests on the user's plate (`selectPullRequestsToPreload` in `domain/pull-requests`). Draft reviews never live in the cache. A pull request with more than `DECK_GUIDE_HUNK_LIMIT` hunks (1,000, `apps/api/src/deck-service.ts`, #790) gets no guide build, cached or not, and its answer says why (`guideSkipped`). Its guide is built by the pipeline in a `worker_threads` worker (`guide-worker.ts`, #782), with the summary's rules (`summary.ts`, #789) run on the same parsed diff, one build at a time, the opened pull request's before queued preloads (`apps/api/src/deck-guide-builds.ts`), so neither the API's main thread nor the renderer runs the pipeline or the rules. The service adds the linked tickets it reads through the code host plugin (`getLinkedTickets`). An agent's regrouped guide (#794) is kept beside the built one, in its own `<id>.agent.json` part of the entry, and shown in its place until the user goes back to the built one; its concerns go to the same worker as a job with `concerns`, which skips the pipeline and runs only the summary's rules on them, so the main thread still runs neither. The desktop app ships the package and each grammar's wasm in its internal API runtime.
- MCP: the local API serves an MCP endpoint at `/mcp/ajour` for agents such as Claude Code and Codex. It is off by default, and each agent client has its own token (ADR 0004). The API forwards every data tool to the renderer over `/api/mcp/bridge`, except the four it answers itself: `list_scheduled_tasks`, `create_scheduled_task` and `delete_scheduled_task`, whose records it keeps (ADR 0030), and `list_commits`, which reads git in the repository folders (`apps/api/src/commit-log.ts`, ADR 0022). `features/agents/agent-tool-runner.ts` runs the rest through the object action sets with Undo. A work item tool's `item` is resolved first (`features/agents/agent-item-references.ts`, #1068): `domain/agents/item-references.ts` matches Ajour's id, the item's `sourceExternalId` or its URL against the stored items (an Azure DevOps URL by organization or collection and work item id), refuses a reference without a host that two trackers could hold unless `connection` names one, and for a reference none matches picks the connection `connection` names (among the cached plugins overview's backlog connections, so one with no item counts) or the one whose items look like it, and guesses the source id, or reads the external id out of a URL laid out as its items' addresses are, from one of its items; the window then runs that connection's one-item sync (`refresh` with `sourceId` and `externalId`, recorded with the `agent` trigger), which the local API matches on `sourceId`, else on the one item whose `externalId` matches, and resolves again before refusing. Every write tool's output carries the write's `undoToken`, or null. A write to a synced item's tracker goes at once with a null token (ADR 0034): `features/agents/agent-tracker-writes.ts` drops the action's undo and readies its pending writes (`localStore.writeSourceAtOnce`), awaits them through `sendSourceWritesNow` in `features/backlog/backlog-source-writes.ts`, says where they went in `trackerWrite`, and keeps each write the tracker took in `lib/mcp-writes.ts`, a small per-device record for Activity's "via Ajour MCP" marks. `delete_entries` (1 to 500 ids, through `localStore.deleteTimesheetEntries` in one action) and `discard_timer` (`localStore.cancelTimer` on the running entry) do what Delete and Discard do in the window, and refuse with the action sets' reasons; `undo` presses the Undo of the agent's last write through `localStore.undo` (`features/agents/agent-undo.ts`), as long as no later action replaced it and its toast is open (#531). `continue_entry` (`{ entryId }`) runs `localStore.continueTimesheetEntry` in one undoable action after the entry's action set allows Continue: today's entry resumes with its saved time, another day's starts a new running entry today with its task and note, and the running entry is refused ("Already running"). `start_timer` with no backlog item or project starts an empty entry, as S does, and takes `countedMinutes` for a late start; `start_timer` and `continue_entry` return the entry a Switch saved in `saved`, and `stop_timer` the saved entry in `entry`, so the terminal prints their rows without a second read (#536). `get_week_lines` (`{ weekOf, groupBy }`, `day-task` by default) returns the Commit page's lines from `buildCommitLines` in `domain/time/timesheet-submission.ts`, the same function the page calls: per line the project's full name and code, the name the task commits as (`getLineCommitTaskName`: what the Names choice's task plugin names it, its own name included; with no task plugin chosen, the first that maps it, else its own name), hours as a number rounded as the page copies them (`toDecimalHours`), comments merged with " | " and entry ids. Local time per task or per Local only project (`notSent`), Not known yet time (`waiting`), time per non-working day (`nonWorkingDays`, see `domain/time/working-days.ts`) and the running entry's time not saved yet (`running.unsavedMinutes`, so a continued entry's saved time counts once) come beside the lines, never in them, and `locked` says whether the week is submitted (#533). The reads carry what the terminal prints and resolves (#532): `list_time_entries` gives each saved and running entry an optional `commitsAs: { kind }` classification (`own`, `task`, `not-known-yet`, `local-only` or `unknown`), including archived projects and tasks, from `domain/projects/commit-target.ts`; without plugin names it uses the same `unknown` rule as `list_projects`. Older Ajour versions omit the field. It gives `targets`, each day's target in hours from `weeklyCapacityTargets` (`getDayTargetMs` in `domain/time/week-pace.ts`); `list_projects` gives each project's `fullName`, `displayName` and `localOnly`, and each task's `pinnedSlot` (1 to 10, key 0 is 10) and `commitsAs` (`local-only` and `not-known-yet` from `domain/projects/commit-target.ts`; otherwise `task` with the name `resolveCommitTaskName` gives under the Commit page's Names choice, as `get_week_lines` and the page name it, or `own`). `list_projects` waits at most `PLUGIN_NAMES_DEADLINE_MS` (2 s) for the plugins overview, since discovery can wait behind a plugin install; on a failure or past it, a task holding a plugin value that may rename it reads `unknown`, never its own name and never a name from the window's cached overview, which can be stale; every entry and the running entry carry a `shortId`; and `find_entries` (`{ idPrefix }`, 4 to 32 lowercase hex characters) returns every entry on any day whose short id starts with it, plus the running entry when its short id or its timer's does (a running entry that continues a saved one shows the saved one's short id); and `get_last_saved_entry` (no input) returns in `entry` the saved entry with the newest `usedAt ?? committedAt` on any day, never the running entry, or null, for the terminal's `last` and its idle status line (`getLastSavedEntryForAgent` in `domain/agents/agent-read-model.ts`). The short id is the UUID in the `_id` without dashes, or the whole `_id` when it has none; `packages/shared/entry-short-id.ts` derives it for Ajour and the CLI alike. The spec reads (#1084) answer from the process reading alone: `features/agents/agent-process.ts` builds `readProcess` from the same inputs as the Backlog page (the stored items, the cached plugins overview, else the local API's within `PROCESS_OVERVIEW_DEADLINE_MS` through `lib/within-deadline.ts`, which `get_work_item` waits for only when the user keeps process settings, the process settings, the live handoff marks and the source items), and `domain/agents/agent-spec-reads.ts` only shapes `list_specs`, `get_spec` and the `spec`, `with`, `needYou`, `blocking` and `noProcess` fields `get_work_item` adds; both lists page by the id of the last item returned. The writes that change who has an item (#1085), `set_work_item_with`, `assign_work_item` and `set_work_item_labels`, live in `features/agents/agent-with-tools.ts`, with their pure rules (the reason's marker, the stale-plan key, matching a person by name) in `domain/agents/agent-with-writes.ts`: `set_work_item_with` asks the same reading for the change (`withChangeOf`, which Settle's hand-back also uses), and each writes through `localStore.writeWorkItemToSource`, a pending source write without a settle, then the same at-once path. `set_blockers` (#1093) lives there too: `features/agents/agent-blockers.ts` resolves each blocker as an item reference and refuses one outside the item's connection, and the change rides the pending source write as the settle write's `addBlockedBy` and `removeBlockedBy`, so Edit work items holds it as it holds any settle write; `create_work_item`'s `blocked_by` resolves the same way and goes in the create request, linked by the plugin after the create. `refresh_work_items` (#1087, `features/agents/agent-refresh-tools.ts`) resolves each reference, asks the process reading whether each item is a spec, and hands the items to `refreshItems` in `lib/item-refresh.ts`, which `domain/backlog/item-refresh.ts` plans as one refresh of named items per connection (a spec with its tree's open items): `syncBacklogConnection` with `sourceIds`, which the local API passes to the plugin as its `sourceIds` and answers like a one-item refresh, archiving nothing and recording no connection sync, but as a read only: it masks every estimate upload, holds none, and applies updates and comment facts only to the items that came back. A reference Ajour hasn't synced goes in its connection's same read (`lookups`). Before each batch, `refreshItems` waits while a running sync of the connection sends one of its items (`syncCoversItem`), and a refresh of the whole connection waits for it in turn. Its status entry carries `sourceIds`, so it serves and shows as neither a sync of the connection nor of one item (`isConnectionSync`, `syncCoversItem` in `lib/backlog-sync-status.ts`). A spec is `refreshed` only when its whole tree came back, else `partial` (`itemRefreshOutcome`). The bridge waits up to 60 s for it (`BRIDGE_CALL_TIMEOUTS_MS`). The end of a handoff's turn runs the same refresh for the handed-off item's spec: `lib/handoffs.ts` tells `subscribeEndedTurns` listeners which handoffs went from Working to a stopped state (`endedTurns` in `domain/handoffs/handoffs.ts`), and `RefreshesSpecsAfterTurns` in the app shell refreshes them, one on its way and one waiting per spec, on connections `mayRefreshAutomatically` admits. Sessions, questions and the activity list live in API memory (`apps/api/src/agent-sessions.ts`).

`get_week_lines` accepts optional inclusive `from` and `to` bounds. The renderer filters the week's entries and running time before building sections and exclusion summaries, so partial-week task totals never include days outside the CLI range. The output's `weekOf` and lock state still refer to the week's Monday. The CLI requests every touched week before printing any lines.

`get_week_lines`, `get_week_changes` and `get_week_status` require fresh plugin naming metadata through the same two-second `PLUGIN_NAMES_DEADLINE_MS` deadline as `list_projects`. A failed or overdue load refuses with "Ajour couldn't read the plugins' task names. Try again." rather than substituting own task names. The MCP endpoint preserves the refusal as a tool error, and the CLI exits 1. Optional plugin properties for writes retain their existing loader.

## Agent runner

The agent runner starts a coding agent CLI for a plugin agent task, such as "Enter in Workday". It lives in the local API (`apps/api/src/agent-runner/`). One run at a time: a second plugin task's `POST /api/agent-runs` answers 409.

`POST /api/agent-runs` also takes a core task, `{ task: "deck.guide" | "deck.ask" | "deck.chat" | "deck.guard", pullRequest, head, message? }` (`coreTaskRunRequestSchema` in `packages/shared/agent-runs.ts`, #778). A core task is a turn of the pull request's conversation (`agent-runner/conversations.ts`): one conversation at a time, for one pull request, its tools bound to one head at a time, with its own short prompts (`prompts.ts`) and none of the timesheet rules. A turn is sent only while its repository is allowed with the conversation's agent for what it sends (`admitsTurn`): the code, or for a `deck.guide` turn the description and linked tickets too. A turn for another pull request or timesheet chat, or with another CLI or model, closes it, and so do 5 minutes without a turn; the provider's conversation ID is remembered, so coming back resumes it. A turn about a new head keeps the conversation: it rebinds the conversation's client to that head and tells the agent the head changed. A resume that finds no conversation sends the turn once more to a new one, and its `ended` event says `historyLost`. Claude Code keeps one warm process across turns, a user message per turn on stdin (`--input-format stream-json`), and `--resume` after the process ended. Codex runs `exec` per turn and `exec resume` on the thread after, since only `exec` leaves the user's config out. OpenCode keeps one warm `opencode acp` process, which speaks the Agent Client Protocol on stdio: a `session/prompt` per turn, `session/cancel` to interrupt and `session/load` after the process ended (#792). ACP reports neither a failed MCP server nor a provider error, so its codec also reads OpenCode's log on stderr (`ConversationCodec.readError`): a failed server fails the turn as Claude Code's init status does, and a provider error cancels the prompt, which OpenCode otherwise never answers, and fails the turn with the provider's message. A conversation and a turn have separate lifetimes, and the app has one agent slot (`turn-slot.ts`): a plugin task's run holds it for the whole run, a turn only while it runs, and an idle conversation never. A run that finds a turn running waits for it, and a turn that finds the slot busy answers `state: "waiting"` and streams a `waiting` event. Turns stream `agent-turn` events (`agentTurnEventSchema`: `waiting`, `started`, `text` pieces, `ended`, and `conversation-closed`) on the window's event stream, which `/api/handoffs/bridge` opens with MCP off. `POST /api/agent-turns/:turnId/cancel` stops a turn: a waiting one at once, a running one by the CLI's interrupt, then by ending its process after 5 seconds. A turn whose CLI prints nothing, on stdout or stderr, for 10 minutes fails as stalled. A turn that ends its process (a stall, a failed MCP server, a cancel the CLI ignores) ends once that process finished, and the next turn starts a new one. Runs and conversations start their CLI through `agent-runner/cli-process.ts`, which ends a process that exited but never closed a grace period later (#341), as when a Windows `.cmd` shim's child keeps the pipes. A conversation's client is bound to its pull request and head (`StoredMcpClient.pullRequest`): `mcp-server.ts` lists no data or session tool for it and refuses a call to one as `outside_pull_request`. It works while MCP is off, unlike every other client but a timesheet chat's (ADR 0021, ADR 0025), and the storage revokes any such client a crash left when it loads the state file. Its one tool that writes is `submit_guide` (#794), always listed, since a warm CLI lists tools once, and answered by `apps/api/src/deck-guide-runs.ts` only while the conversation's running turn is a `deck.guide` turn (`AgentRunner.runningTurnOf`): it checks the guide with `deck-agent-guide.ts`, gives a refusal back to the agent with the rule it breaks, up to five times a turn, and saves the first valid one with the pull request's cache entry as `madeWith: "agent"`, naming the provider, then ends the turn (`AgentRunner.completeTurn`: the CLI is interrupted and the turn counts as done, `stop_reason: completed`). It checks the problem against the linked tickets the turn quoted, read again for it. A guide turn the CLI ends done with no guide saved ends `failed` (`turnDoneFailure`, reason `no_result`). `POST /api/deck/:pluginId/connections/:connectionId/regroup` starts that turn, written from the guide on screen, its first 160 changed lines, and the description and linked tickets read again through the code host; `…/guide` reads the guide shown, and `…/guide/revert` drops the agent's. Without a clone the user picked, a review handoff reads Ajour's own clone of the repository (#1005, ADR 0029): `apps/api/src/deck-review-clones.ts` clones it with the user's Git sign-in into `deck-repos/<hash>` in the local API's data folder, keeps it in the machine-local state with its last use and size, and deletes it after 14 days unused or past its own size limit, never one a review reads or one that lists a worktree. `deck-clones.ts` then fetches and checks out in it as in the user's clone. The review bot's guard (#997, ADR 0028) is a `deck.guard` turn: `POST /api/deck/review-guard` scans what the bot would send, then gives the texts to the agent, which may read the pull request's hunks, makes no write, and answers only REVIEW or SUSPECT; anything else keeps the review a draft. MCP clients the user created (ADR 0027) get Deck's tools too: `list_pull_requests`, which the window answers over the bridge from the list Deck shows, the reads (`read_pull_request`, `read_hunks`, `read_file`, `read_threads`, `read_guide`) for a pull request on that list only, `add_draft_comment` into the user's draft review, labelled with the client's name, and `propose_verdict` for a review bot run; a timesheet chat's client doesn't. They ask no per-repository consent: the user chose the client, and Deck's list bounds what it reads. The chat (#796, ADR 0024) adds a `deck.chat` turn per message, `POST /api/deck/:pluginId/connections/:connectionId/chat` (`deck-asks.ts`'s `chat`, the ask's consent and clone, its chip's anchor written out from what Deck holds), and seven more conversation tools, `add_draft_comment`, `post_comment`, `reply_to_thread`, `resolve_thread`, `submit_review`, `edit_title` and `set_draft`, also always listed and answered by `apps/api/src/deck-chat-writes.ts` only while the running turn is a `deck.chat` turn at the binding's head: each runs its code host operation through the pull request's plugin, connection, access choice and admission (`deckCodeHostWrite` in `server.ts`), title and draft only when the page said the user authored the pull request, a reply or a resolve only on one of the threads the pull request's conversation, read again through the plugin, holds, `submit_review` only as a comment review (a verdict is refused), and each post under one submission across the agent's tries, named by the conversation, the pull request and what it posts, with the first try's time on a later try so the plugin finds what it left, and a draft comment goes to the window over the bridge as the `deck_add_draft_comment` call, sent with a claim: the window claims it with `POST /api/mcp/bridge/claims` and adds it to the draft review (`agent-tool-runner.ts`) only once `McpBridge.claim` grants it, which it does only while the API still waits for the call, its turn still runs and the consent holds (`deck-chat-writes.ts`'s check, the same as each write's last one). Each write comes back as an `action` turn event (`agentTurnActionSchema`), the chat's action line. In a chat turn `submit_guide` saves the agent's guide without ending the turn and sends a `regroup` action. No tool merges, and a call of any tool name that says merge is refused as `merge_refused`. The action line's Delete calls the code host's `deleteComment`. The agent panel's timesheet chat (ADR 0025) sends `{ task: "timesheet.chat", chat, message, context? }` (`timesheetChatRequestSchema`) to the same route, which answers 201 with the turn and its `chat`, with no Deck consent: each chat is its own conversation, keyed `timesheet:<chat>`, sharing the one-at-a-time rule with Deck's, so a chat's turn replaces a pull request's conversation and the reverse, and each resumes. Its turn prompt adds the page's context, today, the week shown and the selected entry ids, to `CORE_TASK_PROMPTS["timesheet.chat"]`, after the conversation's own `TIMESHEET_CHAT_PROMPT`. A message may carry up to 4 images (`images`), and then the turn says how many and adds `TIMESHEET_CHAT_IMAGE_GUIDE`, which fills a week from a calendar screenshot with one `create_entries` call. Each conversation adapter says how its CLI takes them (`ConversationAdapter.images`): Claude Code as image blocks in the turn's user message, OpenCode as ACP image blocks when its initialize answer advertises `promptCapabilities.image` (else the turn fails with a sentence), and Codex as `--image` files in a folder of the turn's own, removed when it ends. A CLI that can't is refused at the start with 400 "<Label> can't read images. …", and the overview's `clis[].images` says which can. A turn sent again after a lost history sends its images again. Its client (`StoredMcpClient.timesheetChat`) lists every data tool and the log tools, as a user-created client, but no session tool: a call to one is refused as `outside_chat`. It too works while MCP is off and is revoked with its conversation. Each data tool call it makes while one of the chat's turns runs reaches the window with `turn: { turnId, conversationId }` (`BridgeToolCall.turn`), so the window shows the write in that chat; any other is refused as `chat_turn_ended` before it reaches the window. Turning MCP off fails the window's pending tool calls, except a timesheet chat's, but keeps its stream, which carries the turns. Each turn emits `agent.turn` and each conversation `agent.conversation`, without the prompt, the user's words or the answer. Each CLI has an adapter in `apps/api/src/agent-runner/adapters/` (Claude Code, Codex and OpenCode). A run gets its own MCP agent client and agent session. The client's token travels only in the `AJOUR_MCP_TOKEN` environment variable, never in a file or an argument, and Ajour ends the session and revokes the client when the CLI exits. A plugin API 4 task's run client carries the data tools its task declares (`StoredMcpClient.tools`, #396): `mcp-server.ts` lists only those and the session tools, and refuses a call to any other as `tool_not_declared`, whatever the CLI's flags say. API 3 tasks stay inactive. User-created clients keep every tool. The CLI never gets the window token, another `AJOUR_` variable or a setting marked secret: a secret fills neither the prompt nor the week link: a task whose prompt uses one is refused, and a week link that uses one is left out of the overview (`weekLinkRefusal` says why). Stop, a stall and quitting end the CLI process only; ending every process a run started, and nothing else, is #341. Playwright MCP is bundled as an exact-pinned dependency of `apps/api`, never run through `npx`. With Ajour's Chrome window (ADR 0032) the local API owns the browser: `AjourChrome` (`agent-runner/ajour-chrome.ts`) launches one Chrome with Ajour's profile folder (`agent-browser-profile` in the data folder) through Playwright's persistent context, and `BrowserMcp` (`browser-mcp.ts`) serves Playwright MCP in process at `/mcp/browser`, one Streamable HTTP session per CLI process, every session on that one Chrome. The CLI reaches it as an HTTP MCP server carrying its client's token (`AJOUR_MCP_TOKEN`, as for `/mcp/ajour`); only a client Ajour allowed the browser, a run's or a conversation's in that mode, is served, and it loses the browser when its run or conversation ends. A tool call runs only while its client drives the agent slot (`AgentRunner.drivesBrowser`): the running plugin run, or the conversation whose turn runs; another is refused as `not_driving`. A session starts on its owner's last page (`AjourChrome.session`, #1048): a timesheet chat's, by its conversation key, which outlives the conversation, or a plugin run's, freed when the run ends; an owner with no page gets a page no one has, or a new tab. Chrome stays open between answers and runs, and closes when Ajour quits, when the user closes it, or after 15 minutes with no client allowed and no window the user opened from Settings (`POST /api/agents/browser/open`). In My Chrome mode the CLI still starts Playwright MCP's CLI with `--extension`, run through the app's own Node (`playwright-mcp.ts`). Plugins declare tasks with `agentTask` in `plugin.json`. A task is a prompt file and settings, and no plugin code runs. A plugin's tasks share their settings by ID: the local API stores one set of values per plugin and saves them through `POST /api/agents/plugins/:pluginId/settings`. The renderer shows Settings › Agents (`features/settings/settings-agents-page.tsx`), the task settings on the plugin's page (`features/settings/agent-task-settings.tsx`) and the Commit page's `AgentTaskButtons`, one set per placement (`commit-week`, `submit-week`), both reading `lib/agent-runner.ts`. Spec: `docs/specs/2026-10-15-ajour-agent-runner-design.md`. Plugins can add text properties to projects (`projectProperties`) and tasks (`taskProperties`); overrides live on `LocalProject.pluginProperties` and `LocalProjectTask.pluginProperties` in local state, and `get_week_changes` and `get_week_status` send them resolved, with `projectFullName`. A task property that defaults to the task's name maps the task to another one in the plugin's tool, such as a local task committed as a Workday task. `LocalProjectTask.commitAs` (Not known yet or Local only) and `LocalProject.localOnly` keep time out of the commit; every reader asks `domain/projects/commit-target.ts`.

The runner's version probe (`cli-path.ts`, `defaultReadVersion`) and launch both
resolve the executable through `process-spawn` before starting it with
`shell: false` and `windowsHide: true`. A refused launch returns the existing
400 refusal with its reason and releases the run's client and work folder.
A refused version probe returns no version and never executes the shim. Its
plain-English refusal reason reaches Settings › Agents through CLI status.

## Process spawning

`apps/api/src/process-spawn/index.ts` owns `resolveSpawn(executablePath, argv, env)`.
It returns a fresh command, argument list and environment, or a refusal reason.
On Windows it resolves complete recognised npm, pnpm, Yarn Classic, Yarn Berry
and T3 shim templates to a native `.exe` and literal prefix arguments. Unknown
or changed shims are refused. npm and pnpm reject batch files and other
script-host inputs as Node entry points; extensionless Node scripts remain
supported. Yarn targets `node.exe` with an absolute script path first, followed
by optional literal words, or a non-interpreter `.exe` with no prefix. The script
need not exist as a file because Plug'n'Play paths can point inside zip archives.
Prefix values must be separated by spaces, cannot end in a backslash, and cannot
name batch files or other script-host inputs. T3 targets only `T3 Code.exe` or
`T3 Code (Nightly).exe`, with a Node script prefix. Every resolved Windows
command refuses known command interpreters and script hosts. Executable paths,
resolved targets and Node PATH entries require a drive-letter or UNC prefix.
Node candidates must be files; case-insensitive environment lookup follows
Node's sorted-key precedence. There is no shell fallback. NUL is refused on all
systems; Windows also refuses lone surrogates and excessive command lines.
Other systems keep the original command and arguments. Callers own cwd, stdio,
timeouts, cancellation and process cleanup. This module performs no approval or
sandboxing. Its Windows fuzz tests run in the API unit suite through the existing
Windows workspace test job in `.github/workflows/tests.yml`.

## Product Boundary

The default workflow is local-first:

- timers, time entries, projects, tasks, backlog items, settings, and workspace metadata stay local
- automatic activity capture is not part of the supported baseline workflow
- any future sync or external sink must be explicit, opt-in, and privacy-scoped
- never upload tracking data, private notes, raw URLs, query strings, hashes, meeting subjects, organizers, locations, or full window titles by default
- MCP is an explicit external sink: turning it on and creating a client send local data to that client's model provider (ADR 0004).
- A timesheet chat message is the same opt-in for its chat, with MCP off (ADR 0025). The images it carries, such as a calendar screenshot, go to the agent with that turn only: the local API holds them in memory while the turn goes, writes them to the conversation's temporary folder only for a CLI that reads them as files, and removes that folder's copy when the turn ends. No event, log, stored state or remembered session holds them; `agent.turn` counts them in `image_count`.

## Data Flow

The web app owns the daily workflow:

- `apps/web/src/domain`: pure web-domain contracts, calculations, normalization, and selectors
- `apps/web/src/lib`: persistence, runtime adapters, hooks, and cross-feature application services
- `apps/web/src/features`: workflow orchestration and feature UI
- `apps/web/src/components`: reusable app surfaces and UI primitives

Features read and write local state through `apps/web/src/lib/local-store.ts`, with hooks in `apps/web/src/lib/local-hooks.ts`. Persisted state contracts and pure selectors live in `apps/web/src/domain/local-state.ts`.

For state-changing workflows, keep deterministic transition rules in a focused domain module. Return the updated records and an explicit operation result, then let `local-store.ts` persist that state. Inject ID and clock functions when a transition creates records or timestamps.

Current deep domain modules demonstrate this boundary:

- `domain/backlog/work-item-transitions.ts` owns manual work-item creation, hierarchy-aware mapping changes, ordering, deletion, and estimate-conflict decisions.
- `domain/backlog/backlog-item-lifecycle.ts` owns backlog item status: moves between workflow states (a done state closes the item, leaving one reopens it), settle, unsettle, archive, restore, priority changes with their source write (`changeBacklogItemPriority`, which every priority surface goes through), which open subitems a close or settle takes along, snooze, the Returned mark, and the sidebar's item order.
- `domain/backlog/workflow-states.ts` owns the workflow: the default states, the Done flag and the rule that one done state always remains, ordering, how source states map onto workflow states per source project (with the connection's mapping as the fallback), automatic mapping of new source states, and the write rules that plan what a move writes to the source.
- `domain/backlog/priority.ts` owns the priority levels: Urgent, High, Medium, Low and No priority. Backlog plugins map their source priority values to levels (`urgent`, `high`, `medium`, `low`) on sync and back on a settle write, so Ajour stores only levels. A synced item's priority change uses that settle write too (ADR 0015).
- `domain/pull-requests/pull-request-lifecycle.ts` owns provider-neutral pull request reconciliation, local settle and snooze choices, Returned, enabled-connection visibility and closed-item retention. Sync facts exclude bodies and diffs.
- `domain/backlog/work-item-sync.ts` owns backlog import, merge, disappearance, reactivation, and estimate-sync transitions.
- `domain/backlog/description-timelog.ts` owns what a description's timelog does to its item's project and task, on save and when the user asks; `domain/backlog/description-frontmatter.ts` reads the block. The store applies the timelog in every work item command that writes a description.
- `domain/projects/project-transitions.ts` owns project and task creation, legacy hydration, ordering, edits, and archive state.
- `domain/projects/team-sync.ts` owns shared projects: which team-owned fields a round sends against each record's last-synced copy, how a result merges per field while keeping local changes, held same-name arrivals, and sharing, linking, unsharing and disconnecting. `domain/projects/team-link.ts` reads stored team links back. See ADR 0006.
- `domain/projects/project-budget.ts` owns a managed project's budget card figures: Not counted yet, the estimated Remaining, the reconciliation with the user's hours, and the entries they read (including deleted ones). Pure; nothing it computes is stored. See ADR 0016.
- `domain/projects/source-sync.ts` owns managed projects: how a project source snapshot links projects by code, stages name-only matches for review, links tasks by name, locks the source-owned fields, archives what left the source and restores what came back. It sits next to `team-sync.ts`, not inside it, because a project is managed or shared, never both. See ADR 0016.
- `domain/projects/time-sync.ts` owns the time sync of saved and running entries (#692 to #695, ADR 0018): which entries take part, the changes a round sends against each entry's synced copy, what a round's answer does to the copies and refusals, what it takes from the other system's listing, a running entry started there included, and starting and stopping with the Time entries switches. It changes entries only through `timesheet-entry.ts` and `timer-transitions.ts`, and its state, `LocalAppState.timeSyncs`, is not part of Undo. The sync key rule, `entrySyncKey`, lives in `timesheet-entry.ts`, which both transition modules read. `lib/time-sync.ts` runs the rounds.
- `domain/projects/task-merge.ts` owns Merge into… (#507): which merges it refuses, how entries, the running entry, pins and stars move, which committed copies go stale, and the merge suggestions with their closeness measure. Suggestions are computed and never stored; the "Not the same" answers live per device in `lib/task-merge-dismissals.ts`.
- `domain/time/timesheet-entry.ts` owns manual entry creation, edits, deletion with its tombstone, ordering, marking as committed, the migration of stored submission fields, and the corresponding work-item estimate adjustments.
- `domain/time/locked-weeks.ts` owns submitted weeks: the one rule `isDateLocked`, Submit week and Reopen week, and `assertNoLockedWeekWrite`, which `writeState` in `lib/local-store.ts` runs before every write, so no command, Undo or agent tool changes a submitted week. A refused write throws `LockedWeekError`. Every state write saves a new `revision` inside the state JSON, in one atomic write, then copies it to the hint key `ajour.local-state.revision`. A window's revision is always the one inside the state it read or wrote. Before each write, Submit, Reopen and Undo included, `writeState` reads only the hint. When the hint is missing or differs, it reloads the state, and refuses the write with `LockedWeekError` or `StaleWindowError` if the revision inside changed. A hint that cannot be written is removed, so other windows reload instead of trusting it. A stale window never erases a lock, and a refused Undo stays available for a retry. Desktop recovery saves through the same check: when storage changed while it ran, it runs once more on the fresh state. Known limit: Two browser tabs of the web build that write within the same moment can still overwrite each other: the check reads the hint, then writes, and the browser gives no lock between tabs. The desktop app has one window, so it is not affected.
- `domain/time/timesheet-import.ts` owns import normalization, conflict detection, draft review, project/task recovery, and single or batch commit.
- `domain/time/timer-transitions.ts` owns timer hydration, start/edit/cancel/save/continue behavior, elapsed-time calculation, and replacement of continued entries. A running entry always starts on today, and a counted time correction restarts its count from the corrected value.
- `domain/time/timeline-transitions.ts` owns imported browser review preservation, timeline materialization, dismissal, idempotent commits, and rule creation.
- `domain/time/calendar-suggestions.ts` owns calendar suggestions (ADR 0005): turning fetched calendar events into suggestions per local day, the Settings filters, decisions per occurrence (added while its entry exists, or dismissed, kept 90 days), event rules per recurring meeting (remembered project and task, or hidden), adding several suggestions as entries in one change, and removing a connection's calendar data. `lib/calendar-suggestions.ts` fetches each enabled calendar connection's range into an in-memory cache and refreshes it on its interval while the window is visible. The agents' calendar tools (#1167, `features/agents/agent-calendar-tools.ts`) read the same cache a Monday-to-Sunday week at a time with `loadCalendarWeeks`, as the Day and Week pages do, and build the suggestions with the same function; `domain/agents/agent-calendar-suggestions.ts` names each by its day and a hash of its key, so a write reads that week again.
- `domain/local-state-undo.ts` records which records an action changed (projects, time entries, timers, import drafts, work items, workflow states, source state mappings, calendar decisions and event rules) and restores them for Undo. It refuses a restore when any of those records changed again since. After a time entry action, a work item changed again since gets the inverse logged time instead of its old values. `local-store.ts` keeps the last 30 actions' undos, in memory, behind tokens, and `features/feedback/undo-toast.ts` shows the newest one's toast and walks back through the rest for Cmd+Z. Unsaved composer drafts that Escape keeps live in `lib/composer-drafts.ts`, in memory too. Sync review dismissals live in the local API, so `AppApiStorage` keeps the last one in memory the same way.

These modules are the Interface between workflow orchestration and persistence. Keep their behavior deterministic and free of browser APIs. A domain module should be deep enough that removing it would force meaningful rules back into several callers; avoid shallow one-function wrappers that only rename an operation.

Feature and runtime seams follow the same principle:

- `features/backlog/backlog-task-editor.ts` is the canonical editor model for the backlog item form in the side panel and the narrow dialog. It owns field seeding, parsing, validation, change detection, the new item or changed-field patch that Save writes, and the subitem total and synced value resets.
- `lib/table-drag.ts` owns the shared pointer-reordering lifecycle and geometry. Features supply identity, rendered row references, visual state, and the persistence command that commits an order.

Do not duplicate semantic editor rules between responsive renderers. Do not register feature-local pointer move/up/cancel listeners for table reordering; extend the shared interaction Interface when behavior must change across reorder surfaces.

Shared package logic should handle reusable domain behavior:

- timeline aggregation and bucket logic
- activity normalization
- rules engine behavior
- plugin validation schemas and shared types
- date/time utilities that must stay consistent across runtimes

The local API is a boundary for plugin-driven work. Plugin behavior should produce import candidates or explicit updates that the local app can review and store.

## Plugins

Plugins use the API 4 sandbox and credential broker defined by ADR 0007 and ADR 0010.

### Process broker

`processConsentGate` checks activation and declared consent before the unsigned
process gates on every broker call, including the check immediately before spawn.
The API state keeps `unsignedPluginProcessesEnabled`, defaulting to false for
older files, beside `unsignedPluginsEnabled`. `pluginProcesses` keeps acceptance
by plugin id and package identity. A package replacement clears acceptance in the
same state mutation that records its origin. Installed unsigned packages key
acceptance on their version and install time, so an update or reinstall at the
same version needs acceptance again. Development directories use file hashes
and their directory, with cached hashes invalidated by file metadata changes:
size, mtime, ctime and identity, including inode and device. This change detection
is best effort, which is acceptable because development builds are for plugin
authors. Edits to the managed plugin folder by other programs running as the
user are out of scope under ADR 0007's same-user code boundary. The API rejects
an acceptance submitted from a page for a different package.

The host supplies development status, which always requires both gates even when
an installed plugin with that id has a signed origin. Other packages use the
catalog's `isSignedPlugin` rule. Access review receives the gate state from the
API and shows the same refusal reason as the broker. Declared schemes use this same gate.

`ProcessBrokerPort.forOperation(caller)` in `apps/api/src/broker-port.ts` gives
one runtime operation access to declared commands, undeclared capture commands and approved links. The runtime supplies
the plugin id and manifest. The host closes this access when the operation ends,
including cancellation and timeout. `ajour.open` delegates approved links to main.
The SDK's `ajour.process.run` follows the
worker, host page, preload invoke, main and API path used by `ajour.http`. The
page replaces the worker's run id and main accepts only its sender's own runs.

`ProcessBroker` validates typed argument slots and conditional groups. A
`connection-url` slot is filled by the host, never the plugin: during a handoff
operation (`detectTools`, `startHandoff`, `readHandoffStates`, `listThreads`,
and opening a thread) whose caller carries `connectionId`, the server's `connectionAddress`
reads the connection through `brokerConnection` and `connectionBaseAddress`
(`broker-policy.ts`), so the address obeys the broker's https and on-premises
rules. A value the plugin passes for that slot is `invalid_request`; an
operation without a connection, or an address that can't be read, is
`connection_refused`. The manifest refuses the slot without
`network.baseAddress` or a tool that uses a connection, and as the slot a
conditional group tests. A `hook-url` slot is filled the same way from a
start's hook URL (see Handoff hooks). Folder
slots resolve repository ids through `FolderResolver.resolve`, which returns an
absolute path or refuses. The server and process broker share the repository-folder
resolver and its `protectedRepositoryFolders` roots. It rechecks canonical paths,
filesystem identities and ancestors, and refuses local UNC and device paths.
The broker resolves only saved folder ids. It checks project ownership when the
caller supplies `projectId`; current operations have no project context until
handoff #719 supplies one. Canonical paths inside or containing protected roots
are refused. Executables come from the user's PATH, including
the macOS login PATH, or a user override persisted in API state. Every spawn
passes through `resolveSpawn` with an argv list and `shell: false`. Children
inherit no `AJOUR_` variable. Declared commands start in the repository folder their `cwd` slot resolves to (#761), else in the one their first `folder` argument resolves to, or at the filesystem root when they have neither; launch modes require one. A `cwd` slot resolves through `FolderResolver` like a `folder` argument and never joins argv. Undeclared commands use the resolved `cwdFolder` when supplied, otherwise the filesystem root. They never inherit Ajour's working directory.

Capture returns an exit code, stdout and stderr. Each stream is bounded at 1 MB.
The declared timeout defaults to 60 seconds and cannot exceed 600 seconds. Four
calls may run concurrently per plugin across operations. Timeout, excess output
and operation completion stop the owned process tree with Windows taskkill or a
POSIX process group. The broker checks activation and consent before starting;
the unsigned process gates above also apply. Undeclared commands require `processes.undeclaredCommands: true`, covered by consent, and follow the
command modes below. Detached and terminal launches use the declared mode.
Session commands open through `ajour.process.session` (see Process sessions).

`GET /api/plugins/:pluginId/processes` returns user overrides, the last started process time
and refused count. `POST` accepts `{ executable, path }`, with an absolute path
or null to remove the override. These routes use the API's window authentication;
plugins cannot call them. The settings UI is a follow-up. Each call emits one
`plugin.process` event with declared identifiers and outcomes, never arguments,
stdin, output or paths. Process activity gathers in memory and flushes with broker
activity, including at shutdown. Only a started process updates the last run time.
Data shape plugins cannot declare processes and receive no process broker.
Process access has the credential limitations of ADR 0019.

Backlog, code host, calendar, team and project source are capabilities of installable
plugins. A plugin declares one or more in its manifest, and its connections
serve all of them. A project source (`projectSource`, plugin API 4) is read-only:
`syncProjects` returns a snapshot of projects, tasks, assignments and budgets, or
reports it unchanged, and Ajour never writes back (ADR 0016). A time sync
(`timeSync`, plugin API 4, only beside `projectSource`) is the one exception,
for time entries only: `syncTimeEntries` applies up to 20 changes in order and
lists the remote entries of a window (ADR 0018), or answers a check, a cursor
and no changes, unchanged (ADR 0021). Its Time entries switch starts
off, and turning it on validates each connection with `timeSync` on. A connection field may name the capability it configures, so the connection
form hides it while that capability is off. `validateConnection` receives the
capabilities that are on as its second argument and checks only their access.
A calendar is read-only: `listCalendarEvents` returns event facts for a date
range through `POST /api/calendars/:pluginId/connections/:connectionId/:operation`,
and Ajour never stores the events (ADR 0005). The route's request event,
`calendar.fetch`, holds ids, range, count and outcome, never a title.
Secret values live in the vault (#388, decided in #233), never in the state
file:

- **The port** is `SecretVault` in `apps/api/src/secret-vault.ts`. The desktop
  app passes a `FileSecretVault` through `startAppApiServer`'s `vault` option:
  `app-api-vault.json` beside the state file, written atomically and only by
  the API in main, its entries encrypted by Electron's async `safeStorage`
  (`apps/desktop/electron/secret-cipher.cjs`). An entry holds the plugin, the
  connection (null for agent task settings), the field (null for a sealed
  whole config), the ciphertext, and when it was set and last used, plus an
  optional expiry. The state file keeps `secrets: { fields }` on a connection,
  and `agentRunner.pluginSecrets` per plugin.
- **Checks:** the vault proves encryption with a round trip at its first use,
  after `ready`. A check value it keeps tells a vault encrypted under a lost
  key. When the check fails, each entry is tried once: those that decrypt
  stay usable and the check is never replaced; when none does, every entry is
  unreadable at once, and the first new secret writes a new check. An entry
  that fails alone is marked alone. A failed decryption isn't tried again
  before the next launch, and an unreadable entry is kept until it is
  replaced or removed. Each ciphertext holds its plugin, connection and field
  ids with the value, so one moved to another entry's place doesn't decrypt
  there. A write reads the saved file back and decrypts what it wrote.
- **Never lost to a bad read:** a read of the vault file that fails with
  `EBUSY`, `EPERM`, `EACCES` or `EAGAIN`, as while an antivirus scan holds it
  on Windows, is tried again for about 1.5 s. A file that still can't be
  read, or that a newer version saved, is never replaced: the vault reports
  `unavailable` with the reason and refuses every change until the next
  launch. A removal is refused the same way, with `VaultUnavailableError`
  ("Ajour can't change saved secrets right now: <reason>. Restart Ajour and
  try again."), never answered with zero: deleting a connection, removing a
  secret with `removeSecrets` and uninstalling a plugin then change nothing,
  so the state never forgets a secret the vault still holds. An uninstall
  checks this before it removes the package. A malformed entry is unreadable
  alone, and the file keeps it, and any entry or property this version
  doesn't know, as it was. An empty or blank file is no vault yet. Only a
  file that isn't a vault at all is kept aside, under a name of its own,
  before a new one is saved; the status then says so (`unreadable`, "The
  secrets file was damaged and set aside."), apart from a lost key.
- **Dropped fields:** a field an update drops from the manifest, or stops
  marking secret, stays in the vault and stays secret: the state file's
  `secrets.fields` keeps it. A key a plugin's validation answers with that the
  manifest doesn't declare goes to the vault too, so the standalone API, which
  has no vault, refuses that save with the same 400 as a secret field.
- **When it can't:** without encryption, or without a vault, as in the
  standalone API and the vite dev server, a save that sets a secret is refused
  with a 400 (`vault_unavailable`). A connection whose secret can't be read,
  or still waits in plain text, is paused: its operations answer 409
  (`secret_unavailable`). The pause says `vault_unavailable`, with the
  reason, whenever the vault can't be used, then `secret_unreadable`, then
  `not_in_vault` (`decideSecretPause` in `connection-credentials.ts`). A
  connection without secrets always runs. The overview reports `vault` and
  each connection's `secretFields` and `paused`. A save of a connection whose
  config was sealed and not split yet is refused with the same 409, so it
  can't drop the sealed entry; one whose sealed entry can't be read replaces
  it.
- **What the window sees (#393):** the overview lists each secret field with
  its state (`saved`, `unreadable`, `rejected`) and when it was set, last used
  and its reminder date (`expiresAt`, set by a save's `secretExpiry`), a
  missing plugin's sealed config, and the plugin's agent task secrets. A group
  stands in for a plugin that isn't installed with `missing: true`. The state
  file also records which fields were `rejected` (the service answered 401:
  `markSecretsRejected`, called when a failed plugin call carries
  `httpStatus: 401` on its `PluginOperationFailure`, which the runtime takes
  from a `status`, `statusCode` or `httpStatus` property of the error it threw;
  the broker will set it from the response; it passes `readAt`, when the
  call read its secrets, and a secret saved after that isn't marked, so a late
  401 can't fault the token the user just replaced) and `removed` (the user deleted
  them). Either pauses a connection (`secret_rejected`; `secret_removed` when
  the manifest requires the field), until a save gives the field a new value.
  A save's reminder dates reach the vault only when one differs from the
  date it holds (`splitSave`'s `currentExpiry`), so a vault that can't be
  changed still takes a save of other settings.
  `POST …/connections/:id/secrets/remove` deletes secrets without validating
  the rest of the connection, `POST /api/vault/retry` opens the vault again,
  and `DELETE /api/plugins/:id/data` removes the connections and secrets of a
  plugin that isn't installed.
- **The move:** state version 8 (`apps/api/src/vault-migration.ts`) moves each
  plain-text secret, of every plugin, active or not, and of agent task
  settings: encrypt, write, read back, and only then drop it from the state
  file. A failure keeps the plain text and holds the file at version 7, so the
  next launch tries again. The values of a plugin whose package is missing are
  sealed whole, as one entry, and split when the plugin comes back. A stored
  key the manifest doesn't declare, Ajour's own fields excepted, moves as a
  secret, the rule redaction uses, so a renamed field never stays in plain
  text. The storage runs the same move at runtime, for an update that marks a
  field secret. There is no downgrade.
- **Use:** `AppApiStorage.connectionForBroker` decrypts a connection's
  secrets, for one credential broker request, and records the use. Nothing
  else decrypts a secret. `connectionForOperation` gives a plugin operation
  the connection's editable settings and no secret: it only checks that the
  secrets the connection needs can be read, and pauses it when they can't.
  No code path hands a secret to plugin code.
- **Deletion:** removing a connection or uninstalling a plugin deletes its
  entries; deactivating keeps them.
- **App names and data folders:** development builds take the app name
  "Ajour Dev" before `ready`, so on macOS their key is a keychain item of its
  own, and keep their data in `appData/Ajour Dev`, beside the release's
  `appData/Ajour`. Release builds never change either. `AJOUR_USER_DATA_PATH`
  points any build at another folder, as a worktree's checks do with a temp
  folder. A development build pointed at the release's folder can't read the
  release's secrets on macOS, but it doesn't harm them: the release build
  still decrypts their entries, even after the development build saved a
  check value of its own.

A plugin may echo a secret connection value in an error. Every route that runs
a plugin operation turns the error into a message with the connection's
credentials from `apps/api/src/connection-credentials.ts`, the one module that
reads and writes secret values: each secret value of the connection becomes
`[secret]`, then the message is cut to 1,000 characters. A stored config key
the manifest no longer declares counts as secret, except Ajour's own fields,
and a value with spaces at its ends counts trimmed as well, because the host
trims the message. All matches are found in the original message, so secrets
that overlap go whole, and a `[secret]` already there stays as it is. The
plugin runtime cuts a long error before redaction, an uncaught asynchronous
throw included, and marks the cut with "…", so the start of a secret that the
cut split becomes `[secret]` too. An API 4 plugin never receives a secret, so
this protects against a service that echoes one back. No response, stored last error or log
carries a plugin's raw error. Redaction follows the secret fields of the
package the call ran: the plugin host hands each route the manifest it
admitted the call with. An update that lands while a request waits counts, so
one that marks a field secret tightens redaction, and one that drops
`secret: true` loosens it, as it does for every later call. A request builds
one redaction per connection and reuses it for every text, so each secret's
table is built once. Each text has a work budget, counting one step per
secret it is checked against and the characters read, and is dropped as soon
as it passes it. The request has a total budget that counts every text's
work, a dropped text's included. Once that is spent, every later text that
could hold a secret is dropped at once. A text shorter than every secret and
not cut needs only one comparison to redact, but if it is longer than 1,000
characters it is still cut, which reads up to 1,000 characters per secret and
counts like any other work, and once the request is spent it is dropped
instead of cut. So a request costs at most its budget, plus a constant per
text. A dropped text, whether its own length or
the connection's secrets made it too costly, is replaced whole by "Hidden
because it couldn't be checked for secrets.", and such a summary is dropped.
Text the plugin writes itself in a successful result is redacted the same
way: a field's sync message, and the connection summary. A save redacts the
summary before storing it, against the submitted, previous and normalized
configs, because normalization may drop a value the plugin swapped out. It
drops an entry whose key holds a secret, and a summary of more than 50
entries. The overview redacts the stored summary and last error again each
time it returns them, against the values the state file keeps: it decrypts
no secret, so the move into the vault redacted both with each secret it
took out. Content the plugin copies from its source tool, such as
titles, descriptions and comments, passes as it is. When the plugin is no
longer installed, nothing says which stored values are secret, so it shows
"Hidden because this plugin is no longer installed." instead, and no summary.
The rules in this section apply to every such plugin, which must remain
physically and logically separate from the application. A plugin owns its
requests and its data mapping: field discovery, and what it reads from and
writes to its external system. Ajour owns the credentials and the transport
(ADR 0010): an API 4 plugin never sees a secret and reaches the network only
through the credential broker below. A plugin
must ship a manifest, a runnable entrypoint, its assets, and all required
runtime dependencies without importing Ajour repository source or other
application internals.

Plugin loading depends on the application build:

- Development builds may point directly to a plugin directory so plugin
  authors can iterate without packaging an archive. The active directory can
  be selected on Settings → Debug or supplied through
  `AJOUR_DEV_PLUGIN_DIRS`; changing it restarts only the parent-owned
  internal plugin host. Production builds never expose or honor this setting.
- Production builds must not load loose plugin directories. They install one
  packaged `.ajour-connector` archive selected from the local filesystem,
  validate it, and copy it into an application-managed plugin directory.
- Archive installation is a desktop capability exposed through the restricted
  Electron preload/IPC bridge. The parent process owns the native single-file
  chooser and reads the selected archive; the renderer does not submit paths or
  archive bytes. The loopback HTTP API must not expose a plugin installation
  route because installed plugins execute with the user's local permissions.
- Both modes use the same manifest and versioned host protocol. Development
  plugins must not receive capabilities that packaged production plugins do not
  have.
- Production plugin archives are distributed separately from the app and
  are not silently installed from bundled repository packages. Uninstall is a
  desktop capability on the same restricted IPC boundary as installation. It
  cancels that plugin's running operations, closes its renderer, removes the managed package and its
  saved connections, credentials, staged imports, and backlog source statuses, and
  preserves already imported application-owned backlog items. Development
  directory plugins can be deactivated but never deleted by the app.

The host must not import plugin code into the API or Electron main context.
Every plugin operation runs in a dedicated module worker inside Ajour's hidden
host page, under Chromium's OS sandbox. There is no Node worker thread, no
plugin process and no other runtime. Ajour admits only plugin API 4, in
development and packaged builds alike (`parsePluginManifest` in
`plugin-package.ts` has no build-dependent policy). API 3 packages, including
paused team sync, stay installed and inactive with "This plugin needs an
update". Their connections and non-secret settings remain, and nothing about
them is rewritten except the GitHub addresses below. The standalone API passes
no runtime, runs no plugin and answers "Plugins need the desktop app". The
catalog installs every kind of plugin, schema packages such as
`workday-project-data` included; the built-in catalog snapshot lists the six
official API 4 plugins, ICS among them.

**The upgrade to API 4 rewrites one kind of saved value, once.** State version
10 (`toVersion10` in `apps/api/src/state-migrations.ts`, #403) rewrites the saved
`hostUrl` of the connections of the plugin with id `github` when its host is
`github.com` or `www.github.com`, in any scheme, case, port or path
(`http://github.com`, `https://www.github.com`, `https://github.com:8443`), to
`https://github.com`, and a connection summary's `host` with it. API 3 read all
of those as GitHub.com and sent them to `api.github.com`. API 4's broker keeps
the scheme and host the user saved, and its manifest schema lets a derived-host
rule match only the host itself or its subdomains, so these forms could not
reach it. The step skips a `github` whose recorded origin is a plugin source
that is not the official one; a file install or an unrecorded origin counts as
the official plugin. GitHub Enterprise addresses, other plugins and every other
field, tracked items included, are left as they are. Applying it again changes
nothing. Other plugins need no rewrite: an Azure DevOps connection saved with a
project URL keeps working through the manifest's `organization` derived host.
Both the plugin host and the data-shape host run every operation through one
runtime port, `apps/api/src/plugin-runtime.ts`: start, settle and terminate,
for a plugin id and its package directory. The operation lifetime
(`plugin-operation-lifetime.ts`) keeps admission, quota, timeout, cancellation, wide events and result validation
around it. There is no Node worker runtime. Tests may run
plugins in process with a fake, which only tests may import: dependency-cruiser
keeps the API's own code out of `apps/api/src/test-support/`. The lifetime
terminates each run with why it ended, `settled`, `timeout` or `cancelled`,
so a runtime that keeps a process per plugin closes it on a timeout only. A
run may also end `crashed`, with its process's cause (`crashed`, `oom`,
`killed`, or `memory` for a ceiling), or `runtime_unavailable`, a refusal
recorded as such, never as the plugin's error. The arguments each plugin
export receives come from one method table, `apps/api/src/plugin-methods.ts`,
derived from the shared operation contracts.

An API 4 plugin reaches the network only through the credential broker,
`apps/api/src/credential-broker.ts` (#389, decided in #219, #229 and ADR
0010). The plugin host runs an API 4 operation only on a runtime that says it
keeps the plugin to the broker (`runsPluginApi4`).
The operation receives its connection without the secrets and with its
access choices that are on, and its invocation carries a broker for that one
operation, which the host closes once the operation settles.

**The sandboxed renderer runtime** (#390, decided in #231 and ADR 0007) runs
API 4 packages in development and packaged desktop builds.
`startAppApiServer` receives it through `pluginRuntime`. There is no
API 3 runtime or fallback to Node workers.

- **The renderer** (`apps/desktop/electron/plugin-renderer-runtime.cjs`): one
  hidden `WebContentsView` per plugin, owned by main and never attached to a
  window, with `sandbox`, context isolation, no Node and DevTools only in
  development builds, on the in-memory partition `ajour-plugin:<id>`. Its
  origin is `ajour-plugin://<id>`, a standard secure scheme with no other
  privilege, served only from the installed package by that session's
  `protocol.handle` (`plugin-renderer-policy.cjs`): no path leaves the
  package, links included, and every file carries the CSP `default-src
'self'; worker-src 'self'; connect-src 'none'; frame-src 'none'` (with no
  object, base or form), `no-store` and `nosniff`. Ajour's own files sit
  under `/.ajour/` (`electron/plugin-host/`).
- **TypeScript source** (#437): the handler serves a package's `.ts` or
  `.mts` file as `text/javascript`, stripped by `node:module`'s
  `stripTypeScriptTypes` in strip mode, and caches the output per file by
  its real path and the hash of its source, until the plugin's renderer
  closes (uninstall and update end in a close). A file over 2 MB is
  refused like a non-erasable one, since stripping is synchronous in main. A file with non-erasable syntax (an enum, a
  namespace, a parameter property) answers 500, so its import graph fails
  before any module runs, and the run fails with a reason naming the file.
  The worker imports the entrypoint as a module, so relative `.ts` imports
  load through the same handler. Hashes and signatures stay on the files as
  installed.
- **Plugin code runs in a dedicated worker**, one per operation, started by
  Ajour's page script from Ajour's bootstrap, which gives it the SDK's
  `ajour` global. `ajour.http` and `ajour.publicFetch` are messages to the
  page, which relays them through the preload's one function, `invoke`, on
  the IPC channel `ajour:plugin-renderer`, to the broker of that run. The
  page pulls its commands (start, stop) through the same function. Which run
  a call belongs to comes from the worker that sent it, and main finds the
  run only among the sender's own.
- **Exits closed** on each plugin session: `webRequest` cancels everything
  but `ajour-plugin://<id>/`; a dead proxy (`http://0.0.0.0:0`) with
  `<-loopback>`; WebRTC limited to `disable_non_proxied_udp`; no service
  worker (the scheme doesn't allow them, the CSP blocks them, and a worker
  has none to register); permission request and check handlers, device
  pickers and downloads refused; navigation, redirects, `window.open` and
  `<webview>` refused.
- **IPC identity:** a call is taken only from a view the runtime registered,
  from its main frame, read synchronously: attached, with no parent, the
  view's main frame by its ids, on origin `ajour-plugin://<id>`. Anything
  else is refused as `foreign_sender`, and the plugin comes from the sender,
  never the message.
- **Ids that read as an IP address** (all digits, or `0x` followed by hex
  digits, such as `2130706433`) are canonicalised to another host in the
  plugin's origin, so the origin checks above never match and the plugin's
  page is refused: such an id fails closed instead of reaching a different
  origin. An id with a dot, such as `127.1`, never passes the id pattern.
- **Failing closed** (`plugin-sandbox.cjs`): `--no-sandbox`,
  `--disable-gpu-sandbox`, `--single-process`, `--remote-debugging-port` or
  `-pipe`, `--inspect` in any form, an attached inspector,
  `ELECTRON_DISABLE_SANDBOX`, or a system other than Windows and macOS turn
  every plugin off at launch. So does a renderer whose process, read from
  `app.getAppMetrics()` after Ajour's page loaded and before plugin code
  runs, isn't `sandboxed`, isn't `untrusted` on Windows, or is another
  plugin's. Every run then settles `runtime_unavailable`,
  the overview reports `sandbox: { state: "off", reason }` and every plugin
  as off, and there is no override.
- **Blocked attempts**: a request the session cancelled, a CSP violation the
  bootstrap reports, a denied permission or device, a download, a
  navigation or `window.open` emits `plugin_renderer.blocked` with the kind
  of exit and counts as a blocked attempt in the broker's records
  (`PluginRuntimeHost.recordBlocked`), at most 20 a second per plugin. The
  renderer goes on.
- **Lifecycle** (#391, decided in #217). Each run carries its plugin's
  `lifecycle`, the Advanced section over the manifest's `runtime`: "Load
  when needed" or "Always ready", and the memory ceiling (the user's, the
  manifest's, or 256 MB; 64 MB to 2 GB). A renderer reads its ceiling as it opens,
  so a new ceiling takes effect at the next start; Start applies at once,
  through the ready list. A "Load when needed"
  renderer opens at its plugin's first call and closes 2 minutes after its
  last. The API sends the runtime the whole list of plugins to keep ready
  (`PluginRuntime.keepReady`) as it starts and after every change to it
  (activation, the Advanced section, an install, a suspension, Turn back
  on): those open now and never close for being idle, and one taken off
  closes once idle. The API also names the plugins that can't run now,
  turned off or suspended (`keepReady`'s `stopped`), and their renderers
  close at once. A renderer also closes at a timeout, when its package
  moves, and as Ajour quits; main samples each open renderer's memory
  every 5 s (`app.getAppMetrics`, private bytes on Windows, the working
  set elsewhere) and closes one above its ceiling, its runs failing
  `crashed` with `memory`. A settled or cancelled run stops its own worker
  only. Main holds each page's `WebContentsView`: one nothing holds is
  collected, and its page closes with the runs in it.
- **Limits and the crash budget** live in the API. The lifetime runs at
  most 4 operations of one plugin at once and refuses a fifth as
  `capacity`. API 3 packages never run.
  A crash (any `render-process-gone`) or a memory kill reaches the API
  through `PluginRuntimeHost.recordStopped`, a timeout from the lifetime
  itself; `PluginStopBudget` (`apps/api/src/plugin-stop-budget.ts`)
  suspends a plugin at its third stop within 10 minutes. A cancel never
  counts. A suspended plugin's operations are refused at once as
  `suspended`, it leaves the "Always ready" list, and the overview reports
  `suspended: { cause, at }` until `POST /api/plugins/:id/resume` or a
  restart: the budget is kept in memory only. Nothing restarts a crashed
  renderer eagerly; the next call opens it.
- **Quit**: `stopAppApiServer` refuses new requests, then gives the
  requests that run plugin operations and the operations themselves up to
  5 s to finish (`pluginDrainMs`) while the agent runner stops, cancels
  what is left, and main closes every renderer. Then `ProcessBroker.shutdown`
  ends the capture children and every process session's tree, and only
  after it the broker activity is flushed.
- **Orphans**: main records each live plugin renderer's process id and
  start time in `plugin-renderers.json` in user data
  (`plugin-renderer-sweep.cjs`). Right after the single-instance lock, the
  launch's sweep ends a recorded process that still runs once the system
  says it is the same program, started then (`Get-Process` on Windows,
  `ps` on macOS), so a process that took a freed id is never touched, and
  waits on the ids it ended. No plugin renderer waits for it: it reads the
  record before any renderer of the session opens, so a new process never
  passes for an old one. The record keeps the last session's entries in the
  file (`hold`) until the sweep has dealt with each one (`release`), so an
  entry it couldn't settle, such as when a cold computer takes longer than
  15 s to answer, is still there for the next launch to try again.
  Chromium ends every child when main dies, even on a forced kill (#217),
  so this guards what that misses.
- The real-Electron check `apps/desktop/scripts/check-plugin-sandbox.mjs`
  (`corepack pnpm --filter @ajour/desktop check:plugin-sandbox`) proves the
  above with fixture plugins: `sandbox-check/main.cjs` the sandbox, the
  malicious plugin's ways out and its attacks on the broker, and
  `sandbox-check/lifecycle.cjs` the start modes, limits, crash budget, an
  infinite loop, a fork bomb, the quit drain and the sweep across a forced
  kill of main, and a second Ajour started beside the first.
  `sandbox-check/process-attacks.cjs` (#725) turns the malicious plugin
  (`fixtures/fixture-escape`, a development plugin, so unsigned) on the
  process broker, through hand offs of a project, so the broker runs with a
  project as a real hand off does. It checks that each attack is refused or
  harmless: declared commands, undeclared commands and declared links
  before the unsigned process switch and the plugin's acceptance; an
  undeclared command without `processes.undeclaredCommands`, and a package
  that adds it without new consent, which the host refuses before any call;
  shell metacharacters in a `text` slot, which reach the fixture's echo tool
  unchanged (on Windows through an npm `.cmd` shim written by
  `sandbox-check/fake-tool.cjs`) and write none of their markers, the values
  a `text` slot refuses, and a `.cmd` launcher the broker doesn't know; a
  `folder` id of another project, a folder that became a junction to
  Ajour's data folder, a path and an unknown id; undeclared, `file:`,
  `javascript:` and https-with-credentials links, with only the declared
  scheme reaching main's `openPluginLink`; `AJOUR_` variables, which the
  echo tool's output shows the child has none of, and no event holding an
  argument or an `AJOUR_` value, every string in the events compared to the
  value itself (`sandbox-check/event-values.cjs`), since JSON escapes the
  `\` and `"` of `C:\repo` or `a"b c"d`; Unicode format, control and separator
  characters in an undeclared argv or name; and the command modes: Always
  ask asks even for an allowlisted command, and in Auto an allowlisted
  command runs, inline code asks and the window's Deny refuses it, and a
  command off the allowlist asks and is denied when the window goes away
  without answering. It is seam 3
  (#392): `.github/workflows/plugin-sandbox.yml` runs it on Windows and
  macOS, and on Linux, where it checks only that plugins stay off, as
  informational. The `Tests` workflow runs it for pull requests that touch
  `apps/desktop`, `apps/api`, `packages`, the workflows, the lockfile or the
  workspace and TypeScript configuration, and the `Plugin sandbox gate` job
  there is the one check to require: it passes when the suite passed or was
  skipped. A push to main runs it in the nightly release workflow, and the
  stable release workflow runs it on the promoted commit; neither publishes
  unless it passes on Windows and macOS.
- The **official-plugin release check** (#403, seam 3) runs the official
  plugins in a packaged build: the six that came over from API 3, and
  `agent-handoff` (#725). `just plugin-release-package` builds a
  test-only package of the desktop app
  (`apps/desktop/plugin-release.config.cjs`, entry
  `sandbox-check/official-plugins.cjs`, never part of a release), and `just
plugin-release-check` runs it, with `AJOUR_PLUGINS_CHECKOUT` (a checkout of
  `ajour-plugins`), `AJOUR_PLUGINS_COMMIT` (default `releaseCommit` of
  `sandbox-check/release-baseline.json`) and
  `AJOUR_PLUGIN_RELEASE_EXECUTABLE` (the packaged executable). The check packs
  each plugin folder at that commit, installs it as a user would, and drives
  it through the real app API, broker and renderer runtime against fixture
  services reached by virtual host names. It covers Jira, GitHub, Azure
  DevOps, ICS, the Workday agent and the Workday project data shape, and the
  cases only Ajour's real broker can prove: an ICS secret address through 1, 2
  and 3 HTTPS redirects, an unsafe redirect target refused, and neither the
  address nor a redirect address reaching the plugin, logs or UI; an Azure
  DevOps connection saved with a project URL; each legacy GitHub address
  form rewritten once and still syncing; and connections made on API 3 staying
  installed and inactive with their settings. `agent-handoff` is installed
  as the signed catalog installs it (the check doesn't verify a signature),
  so it runs signed, in Auto, and drives a fake `t3`
  (`sandbox-check/official-plugins/fake-t3.cjs`, the plugin's recorded
  outputs of t3 v0.1.10) that `official-plugins/handoff-cases.cjs` puts
  first on PATH, as an npm `.cmd` shim on Windows, before the API reads any
  PATH. Outside Windows it also points `SHELL`, which the broker's
  login-shell PATH read honours (`apps/api/src/agent-runner/cli-path.ts`),
  at a stand-in that runs the command without a profile, so no profile can
  reorder or drop the tool's folder. Through the real API,
  broker and renderer it detects the tool and its version, starts a hand
  off whose argv, title, branch and stdin prompt reach `t3` intact, records
  the thread's link, and maps T3's statuses to Working, Needs you, Ready,
  Failed, Done (settled or archived), Unknown (no server) and Gone, and `t3`
  runs only declared commands, with no `AJOUR_` variable, and no wide event
  holds the prompt, title, folder or link, compared value by value
  (`sandbox-check/event-values.cjs`), since JSON escapes a Windows path. CI
  runs it on Windows (`.github/workflows/plugin-release.yml`, called by
  `Tests` for pull requests that touch `apps/desktop`, `apps/api`,
  `packages` or the workflows, and for every push to main, held by the
  Plugin sandbox gate), against `ajour-plugins` at the pinned
  `releaseCommit`. The macOS package and its CI job stay with #614.

- **The port** is `CredentialBrokerPort.forOperation(caller)`
  (`apps/api/src/broker-port.ts`), with the plugin id from the runtime,
  never from the plugin, the admitted manifest and the plugin method. A
  request names a connection, a derived host, a method, a relative path, a
  query, headers and a body, never a URL or a credential. The transport and
  the resolver are injected through `startAppApiServer`: main passes
  `net.request` on in-memory sessions of its own, with manual redirects and
  no credentials or cache, and `session.resolveHost`
  (`apps/desktop/electron/broker-transport.cjs`). A pinned request goes on
  `ajour-broker-pinned`, whose only route is the pinning tunnel
  (`broker-pinning-tunnel.cjs`, below); any other on `ajour-broker`, which
  follows the system proxy and PAC. Without a transport, as in the
  standalone API, every request is refused: plugins need the desktop app.
- **The connection** is looked up among the caller's own connections only,
  so another plugin's id and an unknown one give the same error. Its secrets
  are read from the vault for each request. A validation sends with the
  connection being saved, under a `pending-` id that only its own operation's
  broker knows; it is never stored. The same rules hold for both: on-premises
  counts only while the manifest allows it, and only the access choices that
  are on stay, an id the manifest no longer declares dropped
  (`connectionAccessOn`). The save takes the secrets from the form, since the
  plugin's answer never holds one, and the base address and the Basic user
  too (`pluginNetworkFieldIds`): a validation answer that changes them is
  ignored, not refused, because the validation's requests went to
  what the user entered, so a plugin can't send the saved credential to an
  address or as a user of its choosing. Of the rest of its answer only the
  declared fields stay.
- **The policy** (`apps/api/src/broker-policy.ts`): the URL is built from
  the saved base address and never climbs above its path, or from a derived
  host (`deriveHostAddress`); the path must match an endpoint of the host
  with the shared matcher (`endpointPatternMatches`), and an endpoint behind
  an access choice needs the choice on, read at dispatch; headers must be
  listed, and the fixed denylist always wins. A same-origin redirect is
  followed with the credential, up to 3, only where the plugin could send
  the request itself: under the base path, to an endpoint of the host for
  the method the redirect leads to, with its access choice on. Any other
  comes back as the 3xx, and so does every redirect of a request that asks
  for `redirect: "manual"` (a secret address refuses it instead), as a
  create does, since what a followed redirect answers isn't the create's
  answer. A secret address follows https redirects to any
  host, up to 3, to an address of 4,096 characters at most, and never hands
  back its final address. Like a base address, a secret address and every
  address it redirects to must hold no user name or password: a saved one is
  refused with `invalid_address` before any request (`webcal://` is read as
  `https://` first), a redirect to one with `redirect_refused`, and a connection
  save refuses it with a message that names the field and not the address
  (`secretAddressHoldsUserinfo`, `broker-policy.ts`), since the plugin never
  sees the address and can't check it. `ajour.publicFetch` reaches only declared public
  hosts, over https, without credentials.
- **Private addresses** are refused unless the connection is on-premises: a
  flag Ajour owns (`onPremises`), allowed only when the manifest says
  `allowOnPremises`. The broker resolves the host once per request and per
  redirect, refuses it when any address is private (loopback, private,
  link-local, unique local, carrier-grade NAT, multicast, reserved, and
  every IPv4-mapped IPv6 address, `broker-addresses.ts`), and otherwise pins
  the exchange to those addresses (`connectTo`), so nothing is sent to a
  name that resolves privately, as wildcard DNS such as `127.0.0.1.nip.io`
  does, and a name that rebinds after the check can't move the request.
  `net.request` can't be told where to connect, so the pinned session's
  only proxy is a CONNECT tunnel main runs on loopback, with no bypass, not
  even for loopback: for each CONNECT it opens a TCP connection to an
  address pinned for that host and port, and never resolves a name.
  `setProxy` resolves before Chromium applies those rules (#460), so main
  reloads the proxy config and sends nothing on the session until
  `resolveProxy` names the tunnel as its route. A host
  with no live pin gets 403 and nothing is connected, so another program on
  this computer can reach through it only a public address the broker is
  reaching then; anything but a CONNECT is closed unanswered. A pin holds
  IP addresses only (the tunnel would otherwise resolve a name), the tunnel
  holds at most 64 connections, gives up on an address that doesn't connect
  within 10 seconds, and ends with the app at `will-quit`. TLS runs
  inside the tunnel, so the Host header, the server name and the
  certificate check stay the name's. The real-Electron check
  (`sandbox-check/broker-pinning.cjs`) proves it. Its event says
  `answer_address: "pinned"`. What isn't pinned is judged by the address
  that answered, when the transport can tell (ADR 0010): an address
  literal, which can't rebind, and a request through a system proxy, where
  the proxy connects. Through a system proxy the address that answers is
  the proxy's and isn't judged; the resolver names the proxies' own addresses
  from the PAC answer, so an answer from any other address, as when a PAC
  file falls back to `DIRECT`, is judged as an unproxied one, and when a
  proxy's name doesn't resolve no proxied answer is judged. Nor is the name
  judged when the system resolver has no address for it and a proxy answers
  for it, so the broker then refuses a name that is no public domain name:
  a single label such as `intranet`, or one ending in `.local`, `.internal`,
  `.lan` or `.home.arpa`, as a secret address's redirect could otherwise
  reach the internal network through the proxy (on-premises connections
  are exempt). A public-looking name that only the proxy resolves, such as
  `127.0.0.1.nip.io` on a network whose local DNS can't resolve it, passes
  that check and the proxy then connects to wherever it resolves: no list
  of such names is robust, and refusing every name this computer can't
  resolve would break the proxies that exist to resolve them, so it is a
  stated limit (ADR 0010). A PAC file's fallback to `DIRECT` connects where the proxy
  would have, unpinned, so a name that rebinds then is caught only by the
  check of the address that answered, after the request was sent. And
  when `webRequest` gives no `ip` for an unpinned request, only the check
  before it held: the request goes on, and its event says
  `answer_address: "unknown"` (`checked` and `proxy` otherwise).
- **The answer** loses `Set-Cookie`, `WWW-Authenticate` and any header that
  holds a secret, and every secret of the connection is replaced by
  `[secret]` in the body, whatever its type, with the shared redaction
  (`SecretBytesRedaction` in `packages/wide-events/secret-redaction.ts`), in
  its changed forms too: URL-encoded, JSON- and HTML-escaped, base64, the
  Basic credential, and for a secret address and each address it redirected
  to, the address after its scheme, its path and query alone, and each path
  segment or credential query value that isn't a common word (#338). A bare
  host is not scrubbed: only the address after its scheme, the path and
  query, the segments and the values are, so an answer may still name the
  host of a secret address. Letters match in any case. One pass covers every form, so an 8 MB answer full of
  matches takes tens of milliseconds; an answer it can't check within its
  budgets is dropped (`unchecked_response`). Errors are the broker's own, so
  a transport's message, which can name the address, never reaches the
  plugin.
- **Limits:** 4 MB per request body, 8 MB per answer, 20 s per request, 6
  requests in flight per plugin with 64 waiting, and a rate of 10 a second
  with bursts of 60 (`BROKER_LIMITS`, `apps/api/src/broker-limits.ts`).
- **Audit:** each request emits `plugin.request`, and the state file keeps,
  per plugin and per connection, the last request and the requests the
  policy refused (`blockedCount`), with the last one's time, for Access
  review (#394). A way out the sandbox closed (#390) is recorded apart, as
  `blocked_direct` (`directBlockedCount`), and isn't a request. The records
  gather in memory and are written once per 30 s at most, and as the API
  stops, so a crash loses one window at most. A limit, a paused connection
  or a plugin turned off isn't a refusal.
- **Process declarations (#712):** API 4 validates `processes` with bare
  executable names, typed argv slots, conditional groups and declared app
  schemes. `DeclaredCommand` is the parsed contract for #713. This ticket
  adds no execution. Access summaries keep the argv shape and a canonical
  policy, including executable names, for consent comparison. Added or changed
  command policies and added schemes hold an update off. Removed declarations
  do not. Changed policies ask conservatively, even when they narrow access.
  Older consent records default to empty command and scheme lists.
- **Consent:** the state file keeps `pluginConsent`, per plugin, the version
  the user turned on and the access summary it had
  (`packages/shared/plugin-access.ts`). Turning a plugin on writes it; an
  update decides against it (`apps/api/src/plugin-consent.ts`). Enablement
  itself compares it with what the installed package reaches now:
  `AppApiStorage.isPluginEnabled`, the operation gate and the overview treat
  a plugin that reaches more as off, so a package changed under Ajour, by an
  update stopped half way or in a development directory, never runs with
  access the user didn't allow. A record that doesn't parse is dropped.

`/api` is the window's private channel. Whoever starts the local API
generates a per-launch window token and keeps it in memory: Electron main, the
vite dev server behind `just start`, or the standalone API, which reads
`AJOUR_APP_API_WINDOW_TOKEN`. Main adds it to the window session's requests to
`/api` through `webRequest`
(`apps/desktop/electron/window-api-token.cjs`), and in the browser vite's dev
proxy adds it to the page's same-origin requests, so page JavaScript never
sees it. Every `/api` route but `/api/health` refuses a request without it
with a bare 401 (`apps/api/src/window-token.ts`) and a request without an
allowed Origin with a 403, and a request without a Host header is refused.
The window's requests carry an Origin: the desktop window's are cross-origin,
and the dev proxy adds one to a same-origin GET. `/api/health` answers anyone,
so main can tell whether another Ajour holds the port. There is no token for
scripting `/api`: scripts and agents use `/mcp` with an agent client, and the
agent runner never passes the window token to a CLI (ADR 0004).

The guarantee differs by runtime. In the desktop app, `/api` answers only the
window: main injects the token on the default session, which the window must
stay the only user of, and page JavaScript never sees it. Under `just start`,
the vite dev proxy keeps out web pages (it adds the token only when
`Sec-Fetch-Site` is `same-origin`, and the origin allowlist applies) but not
local programs, which can reach the proxy as a page would. That is acceptable
for development. Malware running as the user stays out of scope.

Development plugin loading and browser-origin authorization are separate
permissions. The local API accepts browser requests only from exact configured
origins, in addition to the window token; enabling loose development
directories must never broaden that allowlist. Plugin manifests and entrypoints must remain regular files within
their canonical plugin directory without traversing symbolic-link ancestors.

Plugin code runs in a sandboxed renderer, not in the API or in main, and holds
no credential (ADR 0007 and 0010). It has no Node, no filesystem and no network
of its own: its one way out is a call to the broker, which enforces the
manifest's declared hosts, endpoints and headers and the connection's access
choices. A worker thread would run with the current user's permissions, so
Ajour has none.

Plugin activation is local API state. Deactivating an installed plugin keeps
its package, saved connections, staged imports, and already imported backlog
items intact, but blocks manual sync and excludes its connections from the web
auto-sync scheduler. Reactivation restores those sync paths without requiring
the plugin to be configured again.

A plugin that declares more than one of backlog, code host, calendar and
team also gets one switch per capability, stored as a per-plugin deny-list next to the
plugin's own activation. Turning a capability off blocks only its routes and
scheduler work and cancels only its running operations; the plugin switch still
gates all of them.
An update that adds a capability starts it off, so updating changes nothing
until the user turns it on. That default is saved before the package change
ends, while plugin operations still wait, so nothing runs the new capability
first. Turning a capability off or on waits for the
check inside the plugin host's operation gate, which runs after an operation
registers, so an operation started meanwhile either sees the new state or is
cancelled.

Each capability has its own automatic sync on the connection's interval. Auto
sync imports backlog items straight to the backlog instead of staging them for
review; the reserved `pullRequestAutoSync` field syncs pull requests. A
connection saved before that field existed keeps following auto sync, which is
what auto sync meant for its pull requests.

The plugin system also has one persisted master activation gate. Turning it off
closes plugin renderers, cancels active project-data-shape operations, hides
data-shape capabilities from consumers, and makes every installed plugin
inactive. It does not rewrite individual activation choices, so turning the
system on restores the user's previous per-plugin configuration. Catalog
browsing, managed downloads, manual archive installation, and Debug-directory
configuration remain available while execution is disabled.

The desktop main process owns the plugin source boundary (ADR 0012). It reads
each source's `ajour.json` and `ajour.json.sig` from the source's host,
verifies the Ed25519 signature against the pinned or official key, strictly
validates the listing, caches the last good listing and its images below
Electron user data, and gives the renderer only normalized metadata and local
data URLs. It refreshes at launch and on a configurable interval (15 minutes
by default, with launch-only refresh available). A built-in snapshot of the
official source keeps the catalog usable until that source was read once.
A download reads the plugin's files at the commit the listing names, checks
each against its SHA-256, packs them for the managed-package installer, and
installs them inactive until the user activates them. Every unsigned install,
from a source or a file, needs the user's Allow installing unsigned plugins
setting and passes a warning dialog shown by the main process. The local API
records each plugin's origin, and refuses to run unsigned plugins while the
user deactivated them.

## Project Data Shape Plugins

Project import/export separates canonical data, data shape, and file format:

```text
Ajour projects and tasks -> selected data shape -> Excel, CSV, or JSON
```

Ajour always provides a built-in default shape. Project import/export must
continue to work when the plugin host is unavailable or no data-shape plugins
are installed. Optional plugins declare a versioned `projectDataShape`
capability. They map the imported file's sheets, read as rows of plain cells,
to canonical import candidates, and may declare format-neutral datasets with
typed columns to export canonical projects. A shape without datasets only
imports. Shapes do not receive the local store and cannot persist projects.
See ADR 0013.

The web app owns file selection, downloads, and format adapters. Excel is the
current adapter: `lib/workbook-sheets.ts` reads a workbook into sheets for
import, and `features/settings/settings-projects.ts` writes datasets for
export. The API validates manifests, requests, datasets, and results, and runs
each shape operation in the plugin's sandboxed renderer, which closes after
the operation (see below). Deterministic project merge rules
and persistence remain in the web domain and local store. A file whose shape
names no project imports only through Import tasks… on a project, into that
project.

A shape is a plugin API 4 package declaring `projectDataShape`, with no network,
no connection fields and Load when needed. Its dataset contract stays at
version 1. Legacy data shape API 1 packages stay installed and cannot execute
("This plugin needs an update"). Both development and packaged builds run
shapes through the sandboxed renderer runtime, and the catalog installs them
like any plugin.
The data-shape host runs only the packages the plugin host holds, and only
when the plugin host would run them: the plugin's switch, the unsigned plugins
setting, consent to what it reaches, the "keeps stopping" suspension and the
package-change guard, through `PluginManager.admitPackageOperation`, which
applies the plugin host's own gate. A shape that is off is neither listed in
Projects import and export nor run. A package change waits for a running shape
operation, and a switch, the unsigned setting or an uninstall cancels one. The
plugin host holds the development plugin directories (Settings > Debug,
`AJOUR_DEV_PLUGIN_DIRS`), so a shape in one is held and gated the same way; a
folder it doesn't hold is not read. A shape may also declare no connection
access.

Provider-specific shape plugins are maintained outside Ajour. The Workday
implementation lives in `les-cabochons/ajour-plugins`, imports no Ajour source,
and targets this versioned host protocol. Ajour does not compile or bundle it.

The desktop runtime must acquire Electron's single-instance lock before
starting the local API or any plugin operation. A second launch should focus
the existing window and exit so concurrent application versions do not share
the API port, state file, or installed-plugin directory.

The window owns the local data (localStorage) and answers the MCP data tools
over the bridge, so closing it must not end it (#534). While "Keep Ajour
running when the window closes" is on, the default, main turns the window's
`close` into a hide (`closeActionOf` in `apps/desktop/electron/keep-running.cjs`),
and the local API, the plugin host and the MCP bridge stay up until Quit. A
quit, an update install (`gracefulQuitStarted`) or a Windows session end
(`query-session-end`) lets the close through. A second launch, the Dock and the
tray show the same window. Main keeps the setting, and whether the first
close's notice has shown, in `window-settings.json` in user data, since it
needs them before the window exists; the renderer reads and changes it over
`ajour:get-window-settings` and `ajour:configure-window-settings`.

The tray icon (`createTrayController`) shows the running entry. The renderer
sends the entry's timer, title, start and saved time over
`ajour:set-tray-state` only when they change (`DesktopTrayState` in
`features/layout/desktop-tray.tsx`, from `getRunningEntryTrayState`); main
counts the time and moves the tooltip each minute itself, so a hidden page's
throttled timers never hold it back. The tray's Stop sends
`ajour:tray-action` with the timer the menu showed, and the renderer runs its
own `localStore.saveTimer`, never a second stop in main. No event holds the
title: `tray.set_state` records only whether an entry runs.

`apps/desktop/scripts/check-keep-running.mjs` checks it in the real app on
Windows and macOS (`.github/workflows/desktop-lifecycle.yml`): an MCP client
starts and stops an entry while the window is hidden, the window shows it
when the tray opens it, and the tray's Quit ends every process.
`apps/desktop/lifecycle-check/main.cjs` starts Ajour's main with the app data
folder in the check's temp folder. A development build that loads the built
renderer (`app://local`, no `AJOUR_DESKTOP_RENDERER_URL`) lets that origin call
the local API, as a release build does.

Release builds flip the Electron fuses decided in #231, through `electronFuses`
in `apps/desktop/electron-builder.config.cjs`. `NODE_OPTIONS`, `--inspect` and
the file protocol's extra privileges are off, and the app loads only from
`app.asar`, whose integrity is checked. The release workflows read the fuses
back with `apps/desktop/scripts/check-fuses.cjs` and fail when one differs. Two
exceptions remain:

- Run as Node stays on: in My Chrome mode the agent CLI starts Playwright MCP
  with Ajour's own binary and `ELECTRON_RUN_AS_NODE=1`
  (`agent-runner/playwright-mcp.ts`), so anyone who can start the binary can
  still run Node code as Ajour. Ajour's Chrome window no longer needs it: the
  local API serves Playwright MCP over HTTP itself (ADR 0032). #415 tracks
  the extension mode, the last user, so release builds can turn it off.
- Integrity covers `app.asar` only, that is main and preload. The renderer
  (`dist-desktop`) and the local API (`internal-app-runtime`) load from extra
  resources, which the asar-only fuse doesn't restrict and integrity doesn't
  check. They are loose files in the per-user install folder, so a process
  that can write there can change code that main imports. Same-user malware is
  out of scope, and run as Node being on already gives such a process equal
  power.

## Routing

Routes are declared in `apps/web/src/router.tsx` with TanStack Router.

Primary surfaces:

- `/time/$date`
- `/backlog`
- `/deck` and `/deck/$itemId` (Deck, the pull request view), visible while a code host plugin is enabled
- `/projects`
- `/projects/$projectId`
- `/settings/*`

Keep new top-level routes rare. Prefer extending the existing feature areas unless the workflow clearly needs a separate navigation destination.

## State And Persistence

Use the existing local store model before adding another persistence layer. Store durable user data as explicit domain records with stable IDs and timestamps. Keep transient UI state in React state unless it needs to survive reloads.

When adding fields to persisted state:

- update the persisted contract in `apps/web/src/domain/local-state.ts`
- add migration/default behavior for missing historical values
- update tests around serialization or derived behavior when risk is non-trivial

The local API's own state file is versioned the same way: numbered steps in
`apps/api/src/state-migrations.ts` run once each, in order, and a step that
can't finish holds the file at the version before it. Version 8 moves secrets
into the vault, 9 gives every connection read-only access, and 10 rewrites the
official GitHub plugin's legacy saved addresses for plugin API 4 (see the plugin
host section). Version 14 adds hand-off worktrees and where a hand off starts
(see Hand-off worktrees). Version 15 adds `scheduledTasks` (see Scheduled
tasks).

Desktop bootstrap is recovery input, not an authoritative replica. Apply it once,
merge projects by stable ID so local references remain valid, normalize the merged
state before writing it, and preserve the full in-memory result if browser storage
cannot be written.

## Logging

Follow `docs/logging-strategy.md`: one wide event per unit of work per runtime, through the runtime's emitter from `packages/wide-events`, not scattered debug strings. Events never hold content (ADR 0011).

Every command of the local store emits one event, named in the store's typed command table (`STORE_COMMANDS` in `lib/local-store.ts`).

Events go nowhere by default; `AJOUR_WIDE_EVENTS=console` prints them for a developer. Any sink that sends them elsewhere must be explicit, opt-in and filtered by each field's privacy class. The first is the desktop's local log file (ADR 0014), built into the main process and off until the user turns it on: main's events and the local API's share its sink, and its privacy filter reads each field's class from the catalog.

## Dependency Direction

- Apps can depend on `@ajour/shared` and on `packages/wide-events`, whose root files the local API imports by relative path and the web app through `@ajour/wide-events`. `apps/web/src/domain` never imports the emitter: the store, lib and feature seams emit.
- `packages/shared` and `packages/wide-events` must not depend on app packages.
- `apps/web/src/domain` must stay pure and must not import React, `features`, or `lib`.
- `apps/web/src/lib` may depend on `domain`, but must not depend on `features`.
- `apps/web/src/features` may depend on `domain`, `lib`, and `components`.
- UI components live under `apps/web/src/components`.
- Feature-specific UI and helpers live under `apps/web/src/features/<feature>`.
- Put pure cross-feature web behavior in `domain`; reserve `lib` for runtime-aware helpers, persistence, adapters, and application services.
- Keep plugin transport and authentication in runtime adapters; pass validated candidates and updates into pure domain transitions.

## Verification

Use `just` as the command surface:

```sh
just test
just typecheck
just build
```

## Terminal distribution

`apps/cli` ships beside the desktop installers as independent Node 24 single executable applications for Windows x64, macOS arm64 and x64, and Linux x64. It never runs through Electron or adds files to the desktop installer. `scripts/bundle.mjs` uses Vite's Node build to embed the CLI version and Markdown pages, bundle shared schemas, zod and the MCP SDK, and emit one CommonJS file. `scripts/sea.mjs` injects it into the host Node binary with postject. `scripts/archive.mjs` includes generated `dist/man` and `dist/completions` when present.

`.github/workflows/cli-release.yml` builds and executes every target on its native runner for PR dry runs and both desktop release workflows. Releases sign Windows with `WIN_CSC_LINK` and `WIN_CSC_KEY_PASSWORD`, and sign and notarize macOS with the desktop's Developer ID and Apple API credentials. PR runs use no signing secrets. The desktop release publish job waits for these archives and downloads them with the installers through `release-package-*`.

The desktop app installs the command from Settings › General › Terminal (spec #567; Windows in #568). Main owns it: `apps/desktop/electron/cli-command.cjs` reads the release of the app's own version from the GitHub API, follows each download redirect itself over `net.request` (`manual-redirect-fetch.cjs`, since `net.fetch` hides redirects) and refuses one off HTTPS, checks the SHA-256 against the asset's `digest`, unpacks with the system `tar` by absolute path, checks `ajour -V`, and moves the files into `%LOCALAPPDATA%\Ajour\bin`. `cli-path.cjs` reconciles that exact folder entry in the raw user `Path` in HKCU\Environment through conditional PowerShell writes, preserving REG_SZ or REG_EXPAND_SZ. A failed `WM_SETTINGCHANGE` broadcast is logged and does not undo a successful registry write. The install has no journal. It stages a verified binary and a `share` tree containing manuals and completions, renames the previous files to `.old-<id>`, and atomically writes `cli-command.json` as its commit. The record includes content digests for both entries so an interrupted upgrade cannot mistake new files for the old committed install. `reconcile()` restores files matching those digests, removes an uncommitted first install, makes PATH follow the record, and cleans staging and unlocked old files. Locked old files never authorize a rollback. Reconciliation runs at launch, before installation and on Retry; a failure is shown and blocks installation until a subsequent attempt succeeds. PATH is ensured after the commit; its failure keeps the committed files and Retry reconciles without downloading again. Quitting calls `stop()`, which aborts a download and waits up to 5 s for a swap under way. The download is written whole, looping on `bytesWritten`, and its SHA-256 is read back from disk before tar runs. The renderer passes no path or URL over `ajour:install-cli-command`. Only an unpackaged app honours `AJOUR_CLI_RELEASE_ORIGIN` and `AJOUR_CLI_INSTALL_DIR`, which `apps/desktop/scripts/check-cli-command.mjs` uses to prove it in the real app on Windows CI; it saves the runner's Path to a backup file in the temp folder before anything changes, restores the exact snapshot only while its own write is current, otherwise removes only its folder entry, and deletes the backup after verification.

The release steps (asset lookup, HTTPS-only redirects, the 120 MB cap, the streaming SHA-256 and the unpack) live in `cli-release-asset.cjs`, which takes an asset name and binary; it also computes the development build's local release origin. The Windows and macOS install and the Linux build for WSL (#604) both use it. On Windows x64, Settings › Terminal also adds the command to WSL 2 distros. `ajour:add-cli-command-wsl` passes only a distro name across IPC, and main uses it only when the name is in its own `wsl.exe --list --verbose` list, read with `WSL_UTF8=1` for Settings or an Add and cached for 30 s, never at launch. Docker Desktop's distros are left out, and a WSL 1 distro is refused with `wsl1_unsupported` (#611). Add downloads `ajour-<version>-linux-x64.tar.gz` into `bin\linux`, staged and swapped like the Windows files, with a pending marker and `.old-<id>`. It then runs `wslpath -u`, the build's `-V` and a link script in the distro through `wsl.exe -d <name> --exec`, every value passed as its own argument. The link script links `~/.local/bin/ajour` and refuses anything else there. The record gains `wsl: { version, digests, distros }`, written last. `reconcile()` makes `bin\linux` follow `wsl.digests` without entering any distro, and `refuseForeignFiles` covers `linux`. `ajour:remove-cli-command-wsl` (#605) also passes only a distro name, which main uses only when it is in a fresh read of its list or in the record's `wsl.distros`. It runs `wslpath -u` and an unlink script through the same `wsl.exe -d <name> --exec`, values as arguments: the script deletes `~/.local/bin/ajour` only while it links to that path. The record then drops the distro, which commits the removal. A distro WSL no longer lists is dropped without entering it. With the last distro, the record loses `wsl`, and a pending marker naming `bin\linux` with its digest lets reconcile delete it. Removing the command first deletes the record and, through reconcile, `bin\linux`, then unlinks each recorded distro best effort: the state's `notice` names the links left, and `cli_command.remove` counts them in `wsl_links_left`. The deleted record is the commit, and nothing on disk names the distros after it, so they're read before it goes and unlinked even when that reconcile throws; Retry repeats the reconcile from disk. One rule, `removalIn`, decides each recorded distro for both removals: unlink a listed one, keep a link when WSL couldn't list, skip one it no longer lists. Both WSL operations and Remove go through the controller's one `running` chain. `followAppVersion()` (#570) follows `ajour.exe` first, then, when `record.wsl.version` isn't the app's, the Linux build (#606), each under its own `cli_command.follow` event with `target`. Only a needed Linux follow reads WSL's list, fresh, and enters a distro: the first recorded one WSL still lists on WSL 2, where `wslpath -u` and `-V` run on the staged build before it's swapped into `bin\linux`, so a failing build never replaces a working one. With no recorded distro listed, the record loses `wsl` and reconcile deletes `bin\linux`. With only WSL 1 ones listed, nothing can check the build (#611): the follow is refused with `wsl1_unsupported` before any download, and the record and `bin\linux` stay. The swap's renames are retried at 50, 100, 200, 400 and 800 ms (the controller's `sleep` seam, which quitting cuts short) on EBUSY, EPERM or EACCES: right after `-V` ran the staged build through `/mnt/c`, Windows holds its folder for a moment (under 300 ms in the real-app check). A rename that still fails (a running Linux ajour holds the files through `/mnt/c`) keeps the old build and the record, and refuses nothing of `ajour.exe`'s, which committed before. A missing release asset on either build sets one retry timer, scheduled before the follow reports its end; other failures wait for the next launch. The state's `wsl.pending` and an `updating` or `error` row with `operation: "follow"` show it, and that row's Retry goes through `ajour:install-cli-command`, which repeats a failed follow as it does for `ajour.exe`. The NSIS uninstaller (`installer/cli-command.nsh`) deletes `bin\linux` by an exact file list that `installer-cli-command.test.ts` derives from `archive.mjs`'s packaged inventory and its exported `binaryName`, with the Linux build's `linux.old-<id>`, staging and pending leftovers, removing only empty folders. It never enters a distro.

## The plugin guarantees

- **G1, hard and tested, for plugins that start no process:** no plugin can
  obtain any credential, its own or another plugin's, by any path. A plugin
  with a `processes` block is outside G1, declared commands and every command
  mode included (ADR 0019). The broker in main holds every credential, a
  plugin's connection reaches it without secrets, and the renderer has no
  Node, no network and no storage of its own. A release claims G1 only after
  the malicious-plugin and lifecycle suites (`check:plugin-sandbox`) and the
  official-plugin release check pass in a packaged build on Windows and macOS.
- **G2, best effort:** a plugin can misuse the access it was given. The limits
  are stated, never claimed as prevented:
  - A plugin may send what it read to any endpoint its manifest allows. The
    allowlist, the hosts shown in Access review and the audit events reduce
    this; they don't stop it.
  - GitHub's `POST /graphql` is one endpoint with a query language behind it.
    The allowlist can name the endpoint, not the data a query reads, so a
    plugin granted GitHub reaches all that its token reaches.
  - The broker's DNS-rebinding window (ADR 0010): a pinned request connects
    only to the addresses the broker checked, but one through a system proxy
    or to an address literal is judged by the address that answered, after
    the request was sent. A name that rebinds meanwhile is refused only
    afterwards, and a name only the proxy can resolve is judged by its text.
    Credentials still attach only to hosts the user configured, so G1 holds.
  - Code that already runs as the same user stays out of scope. DPAPI and the
    keychain protect secrets from other users, not from other apps of the same
    user, and release builds keep the Electron `runAsNode` fuse on (#415), so
    anyone who can start Ajour's binary can run Node code as Ajour.
  - Agent tasks run through their declared MCP tools and reviewed prompts; the
    external coding agent is not a plugin renderer and is not sandboxed by
    Ajour.
- **Plugins that start processes (ADR 0019).** A plugin with a `processes`
  block reaches the user's programs through the process broker. G1 holds only
  for plugins that start no process: a process runs as the user, and on
  Windows DPAPI doesn't protect the vault from the user's own programs. G2
  widens. Access review and the mode's warning say this, and a release claims
  G1 only for plugins without process access:
  - Declared commands run as approved with the plugin's access.
  - Undeclared commands follow the plugin's command mode: Always ask, Auto
    (asks for what the rules or the command reviewer mark risky) or Accept
    everything, which removes the last per-command check. Every mode is outside G1.

- **Access review says it truthfully.** All executable plugins, ours included,
  run in the same sandbox and reach the network only through the broker. So
  "Ajour enforces it" is true on every plugin page that shows it: it covers the
  declared network policy, the credential use and the access choices, and says
  nothing about what a plugin does with data it may read. Plugins with a
  `processes` block are the exception to credential isolation. Their commands
  run as the user and can reach every plugin's credentials, not only their own
  (ADR 0019). Access review and update approval state this exception. Plugins
  built for an older API do not run.

## Compact desktop timer panel

The desktop tray panel, specified in [#609](https://github.com/les-cabochons/ajour/issues/609), is a trusted blank child window of the main renderer. `features/layout/desktop-tray-panel.tsx` renders it through a React portal. It starts no second app, local store, agent bridge or sync scheduler. Its hooks, action dispatch and canonical entry form run in the owning renderer. The child preload exposes no desktop bridge and reads no bootstrap state. Existing main-window IPC sender checks stay in place.

`apps/desktop/electron/tray-panel.cjs` owns native visibility, placement, dismissal and destruction. The owner alone sends ready, hide and open-main commands through `ajour:tray-panel-command`. Child navigation and child-created windows are blocked. The default session serves only the app and this trusted child; plugin renderers keep their isolated partitions.

`components/ui/portal-container.tsx` supplies the child document to shared popup wrappers. The normal app uses their default container. Each window renders the same Undo toast manager in its own document. Cross-document events use the element's owner document rather than assuming the main window's Node constructor.

## Repository folders

API state version 11 adds `repositoryFolders`, with stable ids, project ids, names, absolute paths and optional last-use timestamps. Only the local API file stores these per-device records. They never enter renderer project records, bootstrap or team sync. `FolderResolver` in `apps/api/src/repository-folders.ts` resolves ids for the process broker, rechecks real paths at use, and refuses Ajour's user-data and install directories and their descendants. It also resolves the id of a worktree Ajour made inside a repository folder (see Hand-off worktrees). Removing a repository folder forgets its worktree records too, and deletes nothing.

The restricted `ajour:choose-folder` IPC accepts only a project id from the active main frame. Main opens the native directory chooser and calls `addRepositoryFolderForServer` directly. HTTP exposes list, remove and remember-use routes under `/api/projects/:projectId/repository-folders`; POST to the collection refuses paths and directs callers to the chooser. Removal deletes only the mapping. No directory is deleted or scanned.

## Declared launch modes and plugin links

The process broker validates every command and resolves its executable through
`process-spawn`. Capture remains owned by the operation. Detached and terminal
launches return `{ started: true }` after spawn, ignore stdio (except while
delivering stdin) and unref the child. Except while delivering stdin, Ajour
never kills those children when an operation ends or the app quits.
Both launch modes require a resolved repository folder argument and use the first
folder argument as cwd.

A detached command that declares `stdin: "text"` pipes only stdin; stdout and
stderr stay ignored. `startUnowned` writes the text in 64 KB chunks, waiting for
`drain`, ends stdin and only then unrefs the child and returns. The `end`
callback fires once the child has read the input: on Windows all of it, even a
small one, and on POSIX whatever doesn't fit in the pipe buffer. So the start
returns only once the child has read its input. The 1 MB request limit is the
one capture stdin has. Until stdin ends Ajour owns the child: a write error,
such as EPIPE when it exits early, refuses with `stdin_failed`, and an ended
operation refuses with `operation_ended`. A child that hasn't read its input
within `stdinDeliveryDeadlineMs` (10 seconds) also refuses with `stdin_failed`.
That deadline is shorter than the operation's 30 seconds, so a child that never
reads is a refusal rather than a timeout, which would count toward suspending
the plugin. Each failure stops the child and everything it started, through
`endProcessTree` in `process-tree.ts` (`taskkill /T /F` on Windows, the process
group on POSIX), the helper capture uses too, so it never runs on part of its
input. The `plugin.process` event carries only the reason, never the text or
argv. Terminal commands refuse stdin, in the manifest and at run time, because
the terminal app owns the process.

`process-launch.ts` opens a terminal command in the app chosen in Settings ›
General › Terminal (`TerminalChoice`: the app, and where main found it). On
Windows: Windows Terminal (`wt -d <folder> -- <command>`, looked up on PATH at
launch), WezTerm (`wezterm-gui start --cwd <folder> -- <command>`) and
Alacritty (`alacritty --working-directory <folder> -e <command>`). Alacritty
joins what follows `-e` with plain spaces, so Ajour quotes each value that has a
space itself. Each re-joins argv, so
executable paths, the terminal's own path, resolved launcher prefixes,
arguments and cwd must use the strict terminal allowlist: non-empty ASCII letters,
digits, spaces and `. _ - : / \ @ + = , ~ ( )`, with no trailing backslash.
Only manifest literals may start with a dash. Invalid values return `invalid_request`
with a terminal-mode reason. Missing Windows Terminal asks the user to install it.
On macOS, private executable `.command` files use POSIX single-quoted arguments,
and the chosen app gets only the script's path, so no value reaches its command
line: `open -a <app> <script>` for Terminal, iTerm2 and Ghostty, which run the
`.command` scripts they declare, and `open -n -a <app> --args <script>` for kitty,
WezTerm (`start --`) and Alacritty (`-e`), which run it as a program in a new
instance. Through `open -a` kitty asks to confirm every script, WezTerm runs one
only while it already runs, and Alacritty declares no document types. Each script is deleted after five minutes, never at broker
shutdown; the next launch sweeps script directories older than an hour.
`apps/desktop/electron/terminal-settings.cjs` lists the installed apps (macOS
bundles in `/Applications` and `~/Applications`, Windows executables on PATH or
under Program Files), persists the choice on this computer through restricted
IPC, migrates retired choices, and hands the API the default while the chosen
app is missing. The `plugin.process` event of a terminal command carries
`process.terminal`. Linux has no terminal choice.

`OperationProcessBroker.open` checks activation and consent for HTTPS and the
process gates for declared custom schemes. It calls an injected main-process
`openExternal` port. The worker relays requests through its owning operation;
no renderer opens links itself. The page-content policy in `navigation.cjs`
is unchanged. Main checks HTTPS or the manifest schemes again before opening.
A plugin may open at most five links in a rolling minute across operations.
`plugin.open` records the approved scheme, never the URL.

## Process sessions

A declared command with `mode: "session"` and `idleTimeoutSeconds` (1 to 3600)
is a program the broker keeps running for its plugin to talk to one line at a
time, such as Codex's `app-server` speaking JSON-RPC on stdio (#743). Access
review says "Keeps a program running and talks to it" with the idle timeout;
the timeout is part of the command's policy, so adding or widening a session
needs consent again.

`OperationProcessBroker.session` carries four actions, relayed on the same
worker, page, preload, main and API path as `run` under the `session` message
type. `open` goes through `ProcessBroker.run` with the session flag, so the
gates, argument kinds, executable resolution, git environment and `AJOUR_`
scrub are the ones capture uses; only `session.open` opens a session command,
and `run` refuses one. The child starts with piped stdio, detached on POSIX so
it leads a process group, in its `cwd` slot's folder, else the first folder
slot's folder, or at the filesystem root. `ProcessSessions` in `apps/api/src/process-sessions.ts` then
owns it under a 192-bit random id.

A session belongs to the plugin and package that opened it, not to the
operation: a later operation of the same plugin and package uses the id, and
any other caller is refused with `session_ended`, as for an unknown id. A
plugin keeps at most 2, counting opens under way and sessions whose program
exited but whose output no read has taken. `send` writes one line of at
most 1 MB with Ajour's newline, refusing NUL and line breaks, and refuses more
than 4 MB the program hasn't taken. `read` returns up to 1000 stdout lines,
waiting up to 30 s for one but never past the operation's remaining time, which
`PluginOperationLifetime` hands the broker through `setRemainingTime`; the
operation's end interrupts the wait. Between reads Ajour keeps 2 MB and 10,000
lines, dropping the oldest, drops a line over 1 MB, and keeps the newest 64 KB of
stderr in UTF-8, cut between characters; `dropped` reports either loss once.

Ajour ends the tree, with `endProcessTree` in `process-tree.ts` as capture
does (taskkill `/T /F` on Windows, the process group on POSIX), on `close`,
after the idle timeout without a send or read (a read waiting for a line holds
the timeout off, which counts from its end), and when the gates refuse: every
call rechecks `processConsentGate` and the server's `sessionGate`
(suspension, or another package of the plugin), and a 2 s timer rechecks them
for open sessions, which covers the unsigned switch, a revoked acceptance or
consent and suspension. The package check (`session-package-gate.ts`) keeps
the package it found per plugin while the plugin holds a session, since
finding it reads every plugin folder and a development package's files; the
server forgets it on an install, a replace or an uninstall, and a recursive
watch on a development package's folder forgets it on any change there.
Suspension is asked on every check. The server also ends a plugin's sessions
at once when it is turned off, uninstalled or replaced
(`ProcessBroker.endSessions`). At quit the server calls
`ProcessBroker.quitting` before it stops the plugins, so the gates their stop
turns off end nothing as a gate: `ProcessBroker.shutdown` ends every session
with `ended_by: "quit"`. An open whose operation ends while its program starts
ends the program and is refused. A program that exits by itself has the rest of
its process group ended on POSIX (`endProcessGroup`), and keeps its unread
lines until a read reports `exited` or for 60 s, holding its place meanwhile.
An `error` from the child once it started ends its tree, and the session
counts as exited only when the child is gone. Session processes are not yet
recorded for the launch sweep (#749). Each session emits one
`plugin.process` event at open and one at its end, never a line, stderr or the
id.

## Handoffs

The handoff capability, spec #710 and ticket #719, gives a backlog item threads
in an external coding tool. `packages/shared/handoffs.ts` defines the operation
requests, answers and local records. API 4 manifests declare tools under
`capabilities.handoff.tools`; handoff participates in activation and access consent.

`apps/api/src/handoff-state.ts` owns state transitions. `handoffs.ts` coordinates
starts and refreshes. The storage's version 12 migration adds local handoffs, and
version 13 their tool switches (see Tool switches).
Prompt and settings content reaches the plugin for a start and is never kept in
the handoff record. Only successful starts create records. History keeps the last
50 common-state changes with their time and optional native status and label, capped
at 64 and 200 characters. Native results are limited to 4 KB of serialized UTF-8;
ordinary checks add no history. Existing native history is compacted on load.
Removing a record does not stop or delete its external thread.

Refreshes batch by plugin, tool, project and connection. The project comes from
the saved record and binds the operation's process broker, so folder slots
cannot resolve another project's folders.

A tool may declare `connection: "required"` (default `"none"`, ticket #745); the
manifest then needs `connectionFields` and `network`. Such a tool's operations
follow the connection-first pattern of every networked capability:
`detectTools(connection)`, `startHandoff(connection, request)` and
`readHandoffStates(connection, request)`, in `plugin-methods.ts`; a tool without
one keeps its old arguments. The host refuses a tool's operation without the
connection it needs, with one it doesn't use, or with another plugin's. The
start route takes an optional `connectionId`; otherwise `Handoffs` uses the pick
saved in `handoffToolConnections` state (GET and POST
`/api/plugins/:pluginId/handoffs/connections`), else the plugin's only
connection. The record keeps `connectionId`, since a session id is only
meaningful on its server. Detection runs once without a connection for the
other tools and once per picked connection for its tools. Deleting a connection
removes it from the picks and refreshes its handoffs, which pause as unknown
with a reason through the same path as a removed tool; an older record whose
tool now needs a connection pauses too. The connection reaches the plugin
without secrets, and its requests go through the credential broker, so an
on-premises loopback server stays inside G1. The API's 15 second tick checks which records are due:
30 seconds while visible, 120 seconds while hidden. Done and gone stop automatic
refresh after 24 hours since their last common-state change. Manual refresh still
checks them. A failed read preserves state and retries at the normal cadence.
Each batch takes its own time and enters one FIFO queue. A manual refresh waits
for the active batch, before the tick enqueues its next one. Concurrent ticks
are skipped. No window means hidden cadence; disconnect resets visibility.
Unavailable plugins, disabled capabilities and removed tools become unknown once,
with a native label explaining why. Their plugin reads stop until availability
returns. Refresh runs every batch and returns `{ handoffs, failures }`, with each
failure's plugin, tool, project and reason. All failed is HTTP 409, partial success
is 200, and an unknown single-record refresh is 404.

### Tools that don't follow state

A tool declares `followsState` (default `true`, ticket #759). With `false`,
`Handoffs.start` saves the record as `started` and gives the start no hook.
Whether a handoff is read is its tool's current `followsState`, never the
record's state: every refresh, the tick included, takes `started` records
too, and `refreshRecords` resolves the tool per batch. A missing plugin, a
removed tool, an inactive capability or a deleted connection pauses a batch
as `unknown` with the reason, `started` records included, without a read.
Otherwise a tool that doesn't follow state turns the batch's records that
aren't `started`, or are paused, into `started` and loses their hook tokens,
with no read and no `handoff.refresh` unit when nothing changes; a tool that
follows state reads them all, and a `started` record the plugin didn't
answer for, or whose read failed, becomes `unknown`. A record that was
`started` gets no hook token back: regular checks only. POST
`/api/handoffs/:handoffId/refresh` refuses with 409 while the record's tool
doesn't follow state (`refreshRefusal`). `started` is a common state only
the host gives: `handoffUpdateSchema` takes a tool's states,
`handoffReportedStateSchema`, without it. Since `readHandoffStates` is called
only for tools that follow state, a plugin whose tools all set `false` may
leave the export out; the host checks exports only when it calls them. On
the web, `isHandoffFollowed` applies the same rule to Refresh, the
item-open refresh and the chip, which shows a `started` record whose tool
follows state as Unknown.

A tool declares `hooks: true` (default `false`) when its threads post the
start's hook URL. `checkHandoffConnections` refuses it unless the plugin
declares a command with a `hook-url` slot (`declaresHookUrl`) and the tool
follows state. `handoffToolFeatures` in `packages/shared/handoffs.ts`
derives each tool's features for the plugin's page from `followsState`,
`listsThreads`, `hooks`, `closesThreads` and `ownWorktree` alone. A tool
declares `ownWorktree: true` (ticket #859) when it makes its own git
worktree. Ajour then makes none for it: its start runs in the repository
folder, and Start in decides whether the request carries a branch and a
source (#863, see Hand-off worktrees).

The authenticated window routes are GET and POST `/api/handoffs`, POST
`/api/handoffs/refresh`, POST `/api/handoffs/:handoffId/refresh`, POST
`/api/handoffs/:handoffId/close`, DELETE `/api/handoffs/:handoffId`, POST
`/api/handoffs/visibility`, and POST
`/api/plugins/:pluginId/handoffs/detect`. Detection carries a project id too.
The start request carries item identity, prompt, title and optional branch;
template filling belongs to #720.

### Tool switches

Each handoff tool has an on/off switch (ticket #760), kept per device in
`handoffEnabledTools` state: the ids of each plugin's tools that are on,
behind GET and POST `/api/plugins/:pluginId/handoffs/tools` (`{ enabled }`,
and `{ toolId, enabled }` to change one tool, so two switches flipped at once
can't undo each other). A tool not listed is off, so every tool starts off and
one a plugin update adds is added off; an id the manifest no longer declares
counts for nothing. The POST refuses a tool the manifest doesn't declare
(400), and a plugin without the capability is 404, as for the connection
picks. Uninstalling the plugin removes its switches; team sync never sends
them. The overview gives each handoff plugin's `enabledHandoffTools`, which
the web's `listHandoffTools` reads, so the menus, the split button and
detection see only the tools that are on, while the Handoffs card still names
every tool's threads.

`Handoffs` checks the switches itself: `start` refuses a tool that is off
(409, `tool_off`), `detect` asks the plugin only when a tool is on and
keeps only the answers for tools that are on, `findThreads` lists only tools
that are on, and `adopt` refuses a thread of a tool turned off since its
listing (409, `tool_off`). Refreshes, hooks, Open, Close and Remove ignore the switches: turning a tool
off keeps its handoffs, which are the user's records. Tools that run each
other, such as T3 Code running Codex and Claude Code threads, are not
filtered against each other: each tool that is on shows its own listing.

The version 13 migration adds the switches. It turns on, once, each tool that
has a handoff record on this device, so an existing user keeps the button
they hand off from, and nothing else: a device that never handed off starts
with every tool off. The step never runs again on the file, so a tool turned
off afterwards stays off. An uninstall keeps handoffs, so the step can turn
on tools of a plugin removed before the upgrade; a fresh install (not an
update) clears the plugin's switches, so its tools start off.

### Found threads

A tool that declares `listsThreads: true` (ticket #724) answers the optional
`listThreads({ tool, folder: { id }, since?, limit })` with
`{ threads: [{ threadId, title, link?, resume?, native, updatedAt? }] }`, one
repository folder at a time, connection first for a tool that uses one. The
host bounds the answer as a state read's: at most `limit` (1 to 200) threads,
each once, titles up to 500 characters and native state up to 4 KB; it drops a
link that isn't HTTPS or a declared scheme, and a resume that names no declared
command. POST `/api/handoffs/threads` takes `{ projectId, workItemId, keys }`
when the item page opens. `Handoffs.findThreads` lists each folder of the project per tool
and connection at most once every five minutes, failed or not, shares a listing
under way, and keeps the last listing in memory only, never on the tick.
`selectThreadOffers` in `packages/shared/handoff-threads.ts` keeps the threads
whose title holds one of the item's keys in brackets, exactly and
case-sensitively (`threadTitleNamesKey`), where `[#12]` counts as `[12]`. It
skips those linked to any handoff and those dismissed for this item, offers a
thread listed in several folders once, sorts the newest first and keeps at most
1,000. The keys come from `getHandoffItemKeys` in
`apps/web/src/domain/handoffs/handoffs.ts`: the item's `sourceExternalId` (the
key a hand off sends as `item.key`) and the key the item shows
(`getWorkItemKey`), so a GitHub issue answers to `acme/api#12`, `12` and
`#12`, and a local item to nothing. Two items of a project that show the same
key, such as issue 12 of two repositories, are both offered a thread titled
`[12]` until it is linked to one. POST `/api/handoffs/adopt` names the plugin,
tool, connection, folder and thread; the API takes the thread from its last
listing, never from the window, and refuses while the plugin can't run, once
the tool no longer declares `listsThreads`, when that listing is over 30
minutes old, and for a thread it didn't list or that is already linked. It
saves a record with state `unknown` (`adoptHandoff` in `handoff-state.ts`),
then refreshes it at once, or, for a tool that doesn't follow state, saves it
`started` and doesn't. POST `/api/handoffs/threads/dismiss` stores "Not
this one" in `handoffThreadDismissals`, keyed by plugin, tool, connection,
thread id and work item, newest 2,000 kept; uninstalling the plugin removes
them.

Backlog items live only in the window (Product Boundary), so the API can't
look an item up, derive its keys or check its project; it takes the item id,
project and keys from the window. Its caller is the user's own window behind
the window token, so the checks below catch a window bug that pairs one item
with another's project or keys, not a hostile caller, which could read the
same threads through the project's folders anyway. The route takes up to
4 distinct keys, each one `itemKeySchema` accepts: up to 500 characters a
title's bracketed token could hold, so no brackets, no surrounding space, no control, format or line separator
characters; `getHandoffItemKeys` leaves out a key that fails it rather than
send it. `Handoffs.checkItemProject` binds an item to the projects of its
handoffs: once it has any, finding and linking its threads in a project none
of them is in is refused (409). An item moved to another project finds threads
there after a hand off from there. Adopt also takes the folder from
`projectId`'s own folders, so a linked record's project and folder always
agree.

Start links must use HTTPS or a manifest-declared open scheme. JavaScript, file,
data, VBScript, blob and about links are always refused. Resume commands must be
declared. Refresh drops unsafe links and non-HTTPS pull request URLs.

Snapshots publish on the SSE bridge after visible changes and on attach.
`checkedAt` is excluded from change detection. The web store reuses unchanged
records and per-item arrays, including when only `checkedAt` differs. The window's
`/api/handoffs/bridge` uses the same bridge protocol while MCP is off; it does
not enable the MCP endpoint. `AgentBridgeHost` keeps it connected and reports
visibility changes. `apps/web/src/lib/handoffs.ts` exposes stable snapshots by
work item through `useSyncExternalStore`. Wide events hold ids, tool and counts,
never prompts, titles, paths, links or native state.

### Closing threads

A tool that declares `closesThreads` (ticket #850) answers the optional
`closeThread({ tool, handoff: { id, threadId, folderId, native } })`,
connection first for a tool that uses one, with `{}`. `archive` means the tool
keeps the conversation where the user can reopen it, `delete` that it deletes
it for good. The plugin stops the thread's work first when it runs, and
answers `{}` for a thread the tool no longer has; it throws to refuse, and its
message reaches the user. POST `/api/handoffs/:handoffId/close` runs
`Handoffs.close`, which refuses (409) a tool that doesn't declare
`closesThreads`, a plugin that can't run, a tool whose connection is gone, and
the tool's own refusal, and keeps the handoff for each. Once the plugin
answers, it forgets the handoff as `remove` does, hook state included, and
answers the handoffs left. A close runs inside `runBatch`, so no refresh batch
reads the thread while the tool closes it. The closed thread also leaves every
thread listing taken before the close, cached or under way
(`forgetListedThread`), so the item page doesn't offer it again and Link
refuses it; a listing taken after the close shows what the tool lists then. The plugin host refuses the
operation too for a tool that doesn't declare it (`not_supported`). The
window asks before a `delete` close, never before an `archive` one.

### Hand-off worktrees

A hand off can start in a git worktree Ajour makes for the backlog item (spec
#857, ticket #860, ADR 0022). `apps/api/src/worktrees.ts` and Deck's local
clones (see below, ADR 0023) are the modules of Ajour that run git
themselves, both through `apps/api/src/git-process.ts`. The `Worktrees` class of `worktrees.ts` makes worktrees (`create`),
lists them (`list`, `liveOf`, `newestLive`, `branches`), and since ticket #862
reads their status and removes them (`statuses`, `deletePreview`, `delete`,
`forget`, `folderOf`, see "Status, delete and forget" below). Since ticket
#864 it also removes worktrees by itself (`cleanUp`, see "Automatic clean up"
below).

Every git call goes through the module's `Git` runner: `spawn` without a
shell, an argument list, `--` before paths, a refusal of any ref that starts
with `-` (`checkedRef`), a timeout per call (15 s on refs, 20 s for a fetch,
120 s for a checkout, `WorktreeGitTimeouts`), and at most 1 MB of output. The
environment is `gitEnvironment(childEnvironment(userPath))` from
`process-broker.ts`, the one a plugin's git child gets, plus
`GIT_TERMINAL_PROMPT=0` and `GCM_INTERACTIVE=never`. On POSIX the child is
detached, so it leads a session without a terminal and `endProcessTree` ends
its helpers with it. Git is found on the login shell's PATH, as the broker
finds executables.

`create` takes the project, the repository folder id, the item id, the item's
key, and optionally the branch and the source (#861). It answers `{ kind: "unavailable" }`, with `git_missing`
or `not_repository`, for a computer without git or a folder that isn't the
top folder of a git checkout (`rev-parse --show-toplevel` must name the
folder itself; a linked worktree counts). The hand off then starts in the
repository folder. Otherwise, under one lock per repository, keyed by its
common git folder, it:

1. adds `/.ajour/` to the local exclude file, found with
   `rev-parse --git-path`, when the line is missing;
2. picks the source. A source the start named (`pickedSource`) must be a
   branch the repository has, a remote's for `<remote>/<branch>` or a local
   one, else the create refuses with `source_unresolved`. Without one
   (`defaultSource`) it is the source last picked for the repository folder
   (`worktreeSources` in the state file) while the repository still has it,
   else the default branch of `origin`, or of the first remote, as
   `refs/remotes/<remote>/HEAD` records it or `ls-remote --symref` says, else
   the branch checked out in the main folder, else its detached `HEAD`;
3. fetches a remote source into its remote-tracking ref. A failed fetch only
   sets `sourceStale`;
4. resolves the source to a commit, and refuses with `source_unresolved` when
   it names none;
5. makes `.ajour` and `.ajour/worktrees` as real folders
   (`worktreesFolder`), and refuses with `folder_unavailable` when either is a
   link or a file, or when the worktrees folder's real path is another: a
   link there would send the checkout outside the repository folder. Then
   it writes `.ajour/.gitignore` holding `*` (`ignoreAjourFolder`, #857),
   made with the `wx` flag, so it follows no link and leaves a file already
   there as it is: a committed `.gitignore` that re-includes folders, such
   as `*` then `!*/`, outranks the exclude line;
6. takes the folder name by making the folder with a `mkdir` that fails on an
   existing name (`claimName`): `aj-` and the key's slug cut to 23 characters
   (`worktreeBaseName`), or, for an item whose key slugs to nothing, `aj-`
   and the first 8 characters of the work item id's unique part, the UUID
   after `work_item_`, then `-2` to `-50`, also skipping a name in the
   repository folder's worktree records or in `git worktree list`;
7. picks the branch, then `-2` to `-50` while `refs/heads/<name>` exists, and
   creates it with `git branch --no-track -- <branch> <commit>`, which fails
   when the branch exists;
8. runs `git worktree add --lock -- <folder> <branch>` and saves the record.

Steps 6 to 8 note what they made (`Made`: the folder, the branch, the
registered worktree), and a rollback removes those and nothing else, so a
folder or a branch another program made under the same name meanwhile stays.
It answers the record with `keep` and `discard`. `Handoffs.start` calls
`keep` once the tool answered, which runs `git worktree unlock`, and `discard`
when the start failed or the tool refused it. A start whose outcome is
unknown calls `keep` instead (#857): the plugin operation failed with
`timeout`, `crashed`, `exited_early` or `result_too_large`, the tool's answer
failed validation (`InvalidPluginResultError`, `invalid_result`), since the
tool did answer, the operation was cancelled (`PluginOperationCancelled`), as
when the user turns the plugin off while the tool reads back what it
launched, or the tool's error carried the refusal hint `mayHaveStarted: true` (`HandoffRefusalHint`).
The tool may run in the worktree, so it stays with its branch and record,
no handoff is recorded, and the refusal (`HandoffMayHaveStarted`) names the
worktree it kept. `discard` forgets the record
and runs `remove`, as a create that fails partway does. `remove` checks
`.ajour/worktrees` again, then the folder itself: `claimName` kept its `dev`
and `ino`, and the name must still hold that directory, not a link or
another folder (`folderNow`). Otherwise it removes nothing, hands git no
path, and throws `folder_changed`. It then reads `git worktree list`
(`registrations`). An add can register and lock the worktree and still fail,
as when a `post-checkout` hook does, so a worktree listed at the folder on
the create's own branch is the create's, and `git worktree remove --force
--force` removes it. A worktree listed there on another branch, detached or
bare is another program's, added in the folder the create reserved: git's
removal and the folder cleanup are both skipped, and `folder_changed` is
thrown once the branch is handled. Otherwise it removes what is left of the
folder while it is still the create's. The branch the create made is deleted
only while it still points at the commit it started from and no worktree has
it checked out. A create whose rollback throws `folder_changed` is refused
with that reason. No prune ever runs. A failure throws `WorktreeRefused` with
a message for the user, which the start route answers as a 409.

API state version 14 adds `worktrees` and `worktreeSettings`
(`packages/shared/worktrees.ts`). A worktree record holds its id, repository
folder, project and work item ids, the item's key at creation, the folder
name, the branch, the source's name and the creation time. `worktreeSettings`
is `{ startIn: "worktree" | "main" | "ask", cleanUp: { finished, unused } }`,
`worktree` by default. Each clean-up rule (#864) is `{ enabled, days }`:
`finished` is on after 3 days and `unused` off after 30. `worktreeProjectStartIn`
(#864) maps a project id to the Start in that project chose for itself.
Neither needs a new version: `normalizeWorktreeSettings` reads each part
alone, so a file that holds Start in alone keeps it and gets the rules of a
fresh install, and a missing map reads as empty.
`worktreeSources` (#861) maps a repository folder id to the source the user
last picked for its new worktrees; it needs no new version, an older file
reads as an empty map, and removing the folder forgets its entry. A handoff record
gains an optional `worktreeId`; its `folderId` stays the repository folder.
`removeWorktree` and `removeRepositoryFolder` clear that link on the handoffs
they leave (`withoutWorktreeLinks`), and change a resume argument that holds
the worktree's id to the repository folder's id, so Open still resolves the
folder of a tool whose resume command takes it (#862).

A worktree's id is a folder id. `FolderResolver.resolve` resolves it, for a
caller in the worktree's project only, to
`<repository folder>/.ajour/worktrees/<name>` (`worktreePathIn`), and only
while that path's real path is itself and a directory. `Handoffs` sends the
id wherever it sent the repository folder's: `startHandoff`'s `folder`, the
`folderId` of `readHandoffStates` and `closeThread`, and the folder slot
`openHandoff` fills (`handoffWorkFolder` in `handoff-state.ts`). For access a
worktree counts as its repository folder. The process broker's `accessFolder`
option maps a worktree id to its repository folder, and an undeclared
command's approvals are matched, asked and remembered with that folder's id,
while the command still runs in the worktree. The ask then carries
`scopeFolderName`, the repository folder's name. The dialog says, for any
command in a folder, that Always covers the repository folder and its
worktrees. The tool settings kept per
folder (`handoffFolderSettings`) are read and saved with the repository
folder's id. The command rules already count a worktree's path as inside its
repository folder.

One start of an item in a repository folder picks its place and runs at a
time (`Handoffs.inTurn`, keyed by project, folder and item), from
`startPlace` until its worktree is kept or taken back. A second start asked
meanwhile then sees how the first ended: it never joins a worktree the first
is about to remove, and two starts never make two worktrees.

`Handoffs.startPlace` picks where a start runs. The request's `startIn`
(`handoffStartInSchema`, #861) says it: `{ kind: "main" }`,
`{ kind: "new", source?, branch? }`, or `{ kind: "worktree", worktreeId }`,
which must be one of the item's worktrees in that folder that still resolves.
Without it the place is the item's newest worktree in the route's repository
folder that still resolves (`newestLive`), else the repository folder when
`worktreeSettings.startIn` is `main`, else a new worktree. `ask` is resolved
by the window, which then always sends a `startIn`; a start that sends none
under `ask` gets a new worktree. An `unavailable` create runs in the
repository folder, and so does every start of a tool with `ownWorktree`
(see below). In the repository folder Ajour creates no branch. The request
still carries `branch` for a tool without `ownWorktree`, and the record
keeps it, as before worktrees: a plugin released before `ownWorktree` may
make its own worktree from it and refuse a start without one. A state read
replaces the record's `branch` with what the tool reports. A name git
wouldn't take is left out there, never sent, so never recorded. The branch
of a new
worktree is `startIn.branch`, else the branch template's, else the worktree's
folder name: an empty branch is no longer a choice of place. A branch that
is no valid git branch refuses the start only where the start creates it,
and only once the folder is known to take a worktree: `Worktrees.create` and
`Worktrees.sourceFor` check the name after the git and repository checks and
before they make anything, and `refusePlace` turns their `invalid_branch`
into the branch template's refusal (`checkBranch`, a 400). So an invalid
branch template doesn't stop a start in a worktree the item has, one in the
main folder the user or the settings chose, or a default start that falls
back to the main folder because the folder is no git checkout or the
computer has no git. A branch named `HEAD` is refused
(`isValidNewBranchName`) by `Worktrees.create`, once it knows it will create
a branch: a folder that gets no worktree starts in the main folder whatever
the name. The route has no
`branchOverride` any more. Once a start that named its `source` succeeded,
`rememberWorktreeSource` keeps it for the repository folder. The worktree is
made last, after the templates, the connection and the prompt passed. In a
worktree the request's `folder` is `{ id: <worktree id>, name: <folder name> }`
and its `branch` is the worktree's own. Such a request also carries
`repositoryFolder`, the repository folder's own id and name: a tool that
refuses the start loses a new worktree at once (`discard`), so a step the
user must take in a folder that lasts, such as trusting it, goes to the
repository folder. A start whose `folder` is the repository folder carries
none. POST `/api/handoffs` answers the
handoff record with `worktree` and `sourceStale: true` beside its fields
(`handoffStartAnswerSchema`). GET `/api/worktrees` lists the records. GET and
POST `/api/worktrees/settings` read and save `{ startIn }`, `worktree`, `main`
or `ask`. POST `/api/worktrees/item` takes `{ projectId, workItemId }` and
answers the item's worktrees whose folder still resolves, newest first
(`liveOf`). GET `/api/projects/:projectId/repository-folders/:folderId/branches`
answers `repositoryBranchesSchema` (`Worktrees.branches`): `unavailable` for a
folder that gets no worktree, else `current`, the branch checked out in the
main folder, `source`, what `defaultSource` picks from local refs alone, and at most 2000
`branches`, local and remote, from one `for-each-ref` sorted by last commit,
with the source, the remote's default branch (`default`) and the main folder's
branch (`current`) moved first. It reads the refs the repository already has
and never contacts a remote, so it answers at once when the remote can't be
reached: a remote whose default branch git didn't record marks no `default`
and leaves `source` out (`listedSource`), since only the start asks the
remote (`ls-remote`) and may get another branch than the main folder's. The
window then names no source and sends the branch the user picks. A folder that is gone or a
git call that fails answers 409 with a message that holds nothing git wrote,
and the event gets the reason alone.

A tool with `ownWorktree` (#863) takes another path, `Handoffs.ownWorktreePlace`.
Ajour makes it no worktree, and the request's `folder` is always the
repository folder. What Start in says reaches the plugin through two
optional fields of `startHandoffRequestSchema`. Under New worktree the
request carries `branch`, the branch to create (`startIn.branch`, else the
branch template's, else `worktreeBaseName(item.key, workItemId)` when the template fills
empty, with `-2`, `-3` when the repository has that local branch), and
`source`, the name the branch starts from, such as `origin/main`.
`Worktrees.sourceFor` answers both. The branch is the first free name, by
the `freeBranch` a create uses, read and not reserved. The source is the
`startIn.source` the repository has, else what `defaultSource` picks, asking
the remote as a create does. A
remote's branch is then fetched, with the `fetch`, the repository lock and
the timeout of a create, so the name resolves in the tool and both kinds of
worktree start from the same commit. A fetch that fails leaves the last
fetched copy and the answer says `sourceStale: true`, with `source` beside
it since there is no `worktree` to name it. Without any copy the start
answers 409. Beside that fetch nothing is written: no folder, no branch, no
exclude line. Under Main folder the request carries neither field, and
nothing is fetched. A `startIn` of kind `worktree`, and a start
without `startIn` for an item that has a live worktree, count as New
worktree, since such a tool can't join a worktree of Ajour's. A folder that
gets no worktree (`unavailable`) gets no branch. A source the repository
doesn't have answers 409, and so does a branch `isValidNewBranchName`
refuses. Only such a tool ever receives `source`: every other tool's request
is as before. The handoff record of a start that told the tool to make its
worktree has `ownWorktree: true` and no `worktreeId`, and the source the
user picked is remembered as for a worktree of Ajour's. The window reads the
flag in `groupHandoffsByPlace` to put the thread under "<tool label>'s own
worktree". A state read can change a record's `branch`, so the branch alone
could not say it. Ajour never lists, deletes or cleans such a worktree.

**Status, delete and forget (#862).** `statuses(scope)` lists the worktrees
of an item, of a project, or all of them, newest first, each with its status
read from git now and the path of its folder (`listedWorktreeSchema`):
`clean`, `changed` with the number of entries `git status --porcelain=v1 -z
--untracked-files=normal` prints, `missing` when the worktree's id no longer
resolves to a real directory, or `unknown` when git can't say. For a missing
one it drops git's registration of that worktree with `git worktree remove
--force --force -- <folder>` (`pruneMissing`), under the repository's lock
and only while nothing holds the name. It never runs `git worktree prune`,
which would also drop the user's own worktrees whose folders are away.
`deletePreview(id)` answers `worktreeDeletePreviewSchema` and changes
nothing: the status entries (at most 200, `moreFiles` counts the rest),
`fingerprint` (#857), a SHA-256 of `git status --porcelain=v1 -z
--untracked-files=all`, so each file inside an untracked folder counts, of
the size and change time (`lstat`) of each file that status names, so more
edits to a file already listed count, of the worktree's `HEAD` commit and of
the count of commits only that `HEAD` holds, all for a worktree on disk, and
of the tip of the record's branch, also for a worktree already missing. It is
read before the file list so a change between the two reads makes the delete
refuse. Then the
worktree's handoffs that are `working` or `needs-you` and not paused, and
the count of the branch's commits no remote-tracking branch reaches
(`rev-list --count <branch> --not --remotes`, as last fetched).

`delete(id, { deleteBranch })` takes a worktree's id and never a path. The
folder is `worktreePathIn(<repository folder>, <record name>)`, checked as a
create checks it (`worktreesFolder`, which refuses a link at `.ajour` or
`.ajour/worktrees`). A stored record holds no file-system identity, so the
proof that the folder is Ajour's worktree is git's: the folder is a real
directory, `git worktree list` holds it, and git run inside it answers the
same top folder and the same common git folder as the repository. Anything
else throws `folder_changed` and stays. A worktree on another branch than the
record's, which a tool switched, passes once the user confirmed (#857):
`deletePreview` names the branch it is on now (`switched`), or, when it is
detached, counts the commits only its `HEAD` holds (`commitsOnNoBranch`,
`rev-list --count HEAD --not --branches --remotes --tags`), which the
removal of its `HEAD` and reflog leaves for `git gc` to drop, and
`deleteBranch` still deletes only the record's branch. A clean-up removal
(`unconfirmed`) refuses it with `folder_changed`. A folder that is
already gone needs no proof: its registration and record go, unless the
preview's fingerprint was taken while the folder was on disk, which throws
`worktree_changed`, since its branch may hold a commit the preview never
counted. With
`delete` resolves the repository from the record, then reads the record
again once it holds the repository's lock, so a delete queued behind another
one of the same worktree throws `worktree_not_found`. With
`deleteBranch`, another worktree that has the branch checked out refuses the
delete with `branch_in_use` before anything is removed. The removal is `git
worktree remove --force --force`, whatever is uncommitted: the user confirmed
with the file list. The route requires the preview's `fingerprint`
(`DeleteOptions.fingerprint`): under the lock, just before that removal,
`deleteFingerprint` reads it again, and a worktree whose files, `HEAD`,
commits on no branch or branch tip no longer match throws `worktree_changed`
and stays whole: a file added inside an untracked folder, a branch deleted
that held a detached `HEAD`'s commits, or a commit made since the preview,
which "Also delete the branch" would drop uncounted. The route answers it with
409 and `changed: true` (`worktreeDeleteRefusalSchema`), and the dialog reads
the preview again. Files git leaves once it has dropped the registration
are removed while the folder is still the directory checked before. The
record goes next (`removeWorktree`, which clears `worktreeId` on its
handoffs), then `git branch -D` when asked, whose failure only makes
`branchDeleted` false. `forget(id)` drops the record of a worktree that is
not live, with its registration, and throws `worktree_present` otherwise. A
refusal's message is Ajour's own: a git failure answers "Ajour couldn't
delete this worktree: git failed." and what git wrote goes nowhere.

The routes: POST `/api/worktrees/status` takes `{ projectId?, workItemId?,
finished? }`.
GET `/api/worktrees/:worktreeId/delete-preview`. POST
`/api/worktrees/:worktreeId/delete` takes `{ deleteBranch, fingerprint }` and answers
`{ branchDeleted, handoffs }` (`worktreeDeleteAnswerSchema`). POST
`/api/worktrees/:worktreeId/forget` answers `{ handoffs }`. POST
`/api/worktrees/:worktreeId/open` takes `{ in: "terminal" | "files" }`: the
API finds the folder from the id (`folderOf`), then starts the terminal app
there with the user's shell (`launchTerminalIn` in `process-launch.ts`, the
launch a plugin's terminal command gets, without a command) or calls the
server option `openFolder`, which the desktop app sets to Electron's
`shell.openPath`. The window never sends a path. An unknown id answers 404,
any other refusal 409 (`answerWorktreeRefusal`). A terminal launch that fails
outside a `ProcessLaunchRefused`, such as the terminal setting that can't be
read or the launch script that can't be written,
answers 500 with fixed words and ends the event as an `error` with
`spawn_failed`: the failure's message may hold a path and goes nowhere.

**A project's Start in (#864).** GET and POST
`/api/projects/:projectId/start-in` read and write the project's own Start
in, answering `{ override?, settings }` (`projectStartInSchema`). A POST of
`{ startIn: null }` drops the override. `startInOf` gives the choice that
applies. `Handoffs.defaultStartIn` reads it in the two places a start that
names no place reads a default (`startPlace` and `ownWorktreePlace`), and the
window reads the same route for the hand-off sheet's row and for its Ask each
time check (`loadStartOptions`, `HandoffHost.proceed`). The local API knows no
project: it keeps the choice under whatever project id the window names, and
only in the state file of this computer.

**Scheduled tasks (#1021, #1022, ADR 0030).** The local API keeps the tasks
in its state file (`scheduledTasks`, version 15, never synced) and owns the
rule that each time runs once (`apps/api/src/scheduled-tasks.ts`); the window
decides when one is due. `ScheduledTaskScheduler` in the app shell, desktop
only, runs a tick of `lib/scheduled-tasks.ts` every 30 seconds, one at a time:
it reads GET `/api/scheduled-tasks` as a poll, asks `scheduledTaskDecision`
(`apps/web/src/domain/agents/scheduled-tasks.ts`, pure, wall-clock times in the task's
IANA zone through `Intl`) about each task, and claims a due time with POST
`/api/scheduled-tasks/:id/occurrences` (`running`, or `skipped` with "Ajour
was closed" when it is more than 5 minutes late). The API records a claim as
the task's `lastRun` only when no run of the task goes and the time is later
than the last recorded one, else answers 409. A claimed run starts a
timesheet chat with `whenIdle` (`startScheduledChat` in
`lib/timesheet-chats.ts`), which `conversations.ts` refuses with 409 while any
turn goes or the slot is held, so a scheduled run never replaces the user's
conversation; the window retries each tick and ends the run `failed`, "Busy",
after 30 minutes, or ends it `stopped` when its task was turned off or removed meanwhile. When the chat's reply ends, POST
`/api/scheduled-tasks/:id/occurrences/end` records `done` (with the entries
its receipts changed), `failed` or `stopped`. Run now in Settings claims the
moment it was pressed. Each route emits a `scheduled_task.*` request event
with the task id and the run's outcome, never the name, prompt or summary.
A task's `catchUp` (`{ runs, days }`, #1158, ADR 0041) makes the decision
fire missed times instead of skipping them: the latest `runs` of the last
`days` days, oldest first, one per run. A claim records `claimedAt`, kept at
its end: a run claimed on time stands for the times up to `at`, a late one
only for its own time and the ones before it. A
run claimed more than 5 minutes after its time sends `lateRun` (its due day
and time in the task's zone) in the chat's context, and
`agent-runner/prompts.ts` tells the agent to do the task for that day.

**What a scheduled run reads (#1025, #1026, ADR 0031).** A task's `browser`
flag gives its chat Playwright MCP. The window never says so: the admission
that starts the turn (`checkScheduledStart`) answers with the flag from the
task's record, and `AgentConversations` opens the conversation with the
`playwright` server (`ConversationInput.playwright`; with Ajour's Chrome
window, `/mcp/browser` and the one Chrome of ADR 0032) and the browser guide in
its prompt; a later turn of the chat gets it while the record still has it on (in
memory: `scheduledChats` maps each chat to its task, and each later turn
reads the record's flag again through `storage.scheduledTaskBrowser`). A
task's `capture` (`{ window, app?, launch?, keys?, keysAfter? }`) names a
desktop app whose window the run reads, up to 5 keys main presses in that
window first, and up to 5 it presses there once the capture is over, to put
the app back (#1046): `parseScheduledKeys` in `packages/shared/scheduled-tasks.ts` reads
and normalizes them for Settings and the local API, and main checks that
one form again (`parseCaptureRequest` in `window-capture.cjs`). On Windows a
fixed PowerShell script (`PRESS_KEYS_SCRIPT`, handle and virtual key codes in
environment variables, no shell) brings the window in front and checks it is
in front right before and right after each press's one `SendInput` call (best
effort: `SendInput` queues the keys, so focus that moves before Windows
delivers them can go unseen, ADR 0031), letting go of any key a partial call
left down; on macOS a fixed `osascript`
script (`MAC_PRESS_KEYS_SCRIPT`) checks before each press and posts its keys
to the window owner's process only (`CGEventPostToPid`), after main checks
Accessibility (`systemPreferences.isTrustedAccessibilityClient`).
Main waits 1.5 s after the last press, then captures. Then, whether the
capture succeeded or failed, once the window was reached and the first keys
all went in, `pressKeysAfter` presses the keys after through the same
scripts and lock check, with `AJOUR_KEYS_RAISE` at 0 when there were first
keys, so it never brings the window back in front. Their failure never fails
the capture: main records only `window_capture.keys_after` and
`keys_after_failure`, also for a native error (`keysAfterOf`), which it
rethrows unless there is a warning: then it fails the event with the error
and answers `{ failed, warning }`,
and returns a failure the user can fix (Accessibility, keys it couldn't
press) as `warning` beside the image or the failure; the scheduler
(`lib/scheduled-tasks.ts`) keeps it with the run and `noticeScheduledRun`
says it in the run's notice. Right before a try to start the chat, once the local
API says the agent is free (`free` on `GET /api/agent-chats/:chat/turn`, the
same rule as the `whenIdle` admission), the window asks main over
`ajour:capture-window` (`window-capture.cjs`); while the agent is busy a try
captures nothing, so the app's window isn't brought up every tick. The start
names the capture it used (`scheduled.capture`), which the admission compares
with the record (`sameScheduledCapture`): a locked screen (`powerMonitor`)
fails it, as does a system that can't say (the lock is checked again after the
last `desktopCapturer` call, and Linux has no capture); on macOS a fixed
`osascript` script lists each window's owner, and only the named app's windows
are read; on Windows a fixed PowerShell script, run through `execFile` with
no shell and the match and Ajour's process ids passed in environment
variables, finds the window by title or program name, falling back to the
app's main window, and restores it when minimised; an app that has no window
(or on macOS a minimised one) is opened with `shell.openPath` only when the
user picked its path in main's own file dialog (`ajour:choose-capture-app`,
kept in `capture-apps.json` in the user data folder), then polled for with
`desktopCapturer` for 20 s; and `desktopCapturer` captures that one window by
its handle, never the screen.
The image goes to the chat's first message as an attachment and nowhere
else. `ajour:list-capture-windows` lists the open windows for the dialog's
picker, Ajour's own left out. When a run ends, `lib/scheduled-run-notice.ts`
shows a toast while the window shows, or asks main over `ajour:show-notice`
for a system `Notification` while it is hidden; main pushes
`ajour:notice-clicked` with the chat id when it is clicked, after showing the
window. The `window_capture.*` and `notice.show` events record reasons,
sizes and outcomes, never a title, path, image or the notice's text.

**Automatic clean up (#864).** The local API doesn't know when a backlog item
is finished, so the window starts each round: `lib/worktree-clean-up.ts` runs
one at launch and one an hour (`WorktreeCleanUpScheduler` in the app shell),
and Settings › Worktrees runs one from Clean up now. A round reads GET
`/api/worktrees`, then POSTs `/api/worktrees/clean-up` with `{ trigger,
finished }`, where `finished` holds, for each finished item that has a
worktree, the latest of its settled and archived moments (`finishedItemsOf`
in `domain/handoffs/worktrees.ts`). It asks nothing when the computer has no
worktree.

`Worktrees.cleanUp(finished, { refreshThreads })` applies the two rules of
`worktreeSettings.cleanUp` with the module's clock, one round at a time. A
worktree is due under `finished` once `finishedAt + days` has passed, and
under `unused` once `days` have passed since the last `startedAt` or
`changedAt` of its handoffs, its record's `lastUsedAt`, or its `createdAt`.
`storage.removeHandoff` stamps `lastUsedAt` with the leaving handoff's last
use, so removing a thread from its item never makes its worktree look older. A due worktree stays when
`keptReason` names a reason: its id no longer resolves (`missing`, or
`not_ours` when a folder is still reached at its path, as through a link at
`.ajour/worktrees`), git no longer lists the folder as this repository's
worktree or the folder is no checkout of it (`not_ours`), one of its handoffs
is `working` or `needs-you`, paused or not (`running`), git status reports a
file (`changes`), the branch git lists there is not the record's (`branch`),
git can't say (`failed`), or its last use is less than an hour old (`recent`).
A hand off that is starting in a worktree the item has counts as a use too:
`Handoffs.start` holds the worktree (`Worktrees.hold`) from the moment it
picks that place until the handoff is kept, since no thread names the
worktree before its tool answers. The hold is taken under the repository's
lock, the one a removal holds, so a hand off that arrives during a removal
waits for it, finds the worktree gone and is refused before any tool starts.
Under the lock the hold also asks that the folder is still a checkout git
lists for the repository (`checkoutOf`), so no hand off starts in what a
partial removal left. It takes one on any branch (#857): a tool may have
switched the worktree with `git switch -c`. The hold answers the branch
checked out there, and the start tells the tool that branch, or none when
the worktree is detached, and the handoff records it. The record keeps the
branch Ajour made. A hand off
that can't take the lock, as when git is gone or doesn't answer, is refused
the same way.
For the worktrees left, the route's `refreshThreads` reads their threads'
state again from their tools (`Handoffs.refresh`) and answers the worktrees
whose threads it couldn't read: those are kept as `unconfirmed`. It then
asks `Handoffs.unlinkedThreadsIn` for the threads no handoff links (#857),
such as one taken off its item with Remove from item or started by hand in
the worktree: each tool that is on, available, connected when it needs a
connection, lists threads and follows state is asked now, past the listing
cache, for its threads in each worktree by the worktree's id. Their state
is the one the listing gives (`ListedThread.state`): `readHandoffStates` is
never asked for them, since a read may act on the thread, as Claude Code's
stops a background job that is done or waits for the user. A worktree
where one is `working` or `needs-you` is kept as `running`. A listing that
fails, gives such a thread no state or `unknown`, or returns as many
threads as the limit it asked for, so it may have cut an older one, keeps
it as `unconfirmed`. A tool that doesn't list threads, or doesn't
follow state (#873), is not asked. A removal is
`delete(id, { unconfirmed })`: the delete path with all its proofs, under
the repository's lock. It reads git status again, then takes the round's last
look (`lastLook`), the last thing before the removal starts: it reads the
rules, the clock, the holds and the stored handoffs again and leaves the
worktree when no rule is due any more, a hand off holds it, a thread runs in
it, a thread is still `unknown` after the refresh (`unconfirmed`) or it was
used in the last hour. Then it runs `git worktree remove` without `--force`, so git itself refuses a
worktree with modified or untracked files or a lock. It never drops the
record of a folder that is gone, and when git drops its registration and
leaves files behind, they stay: only a delete the user confirmed removes
what git left. No branch is deleted. The module remembers in memory the
worktrees git couldn't remove and those whose threads it couldn't
read, so the list says so. The route answers `{ removed, kept, handoffs }`
(`worktreeCleanUpAnswerSchema`) and publishes the handoffs when something
went. Its event is the round's one event.

POST `/api/worktrees/status` takes an optional `finished` too. With it,
`statuses` gives each worktree a `cleanUp` from the same rules (`verdict`):
`{ kind: "kept", reason }` for a due one that stays, `{ kind: "goes", at }`
for a due one the next round removes and for one a rule will remove that
nothing but time keeps, with the day the first of its delays ends. A finished
moment before zero or after the module's clock is ignored. Every listed worktree also has `running`,
`working` or `needs-you`, from its handoffs.

Thread listing (`Handoffs.findThreads`) asks each tool once per repository
folder and once per worktree of the item that is still on disk
(`Worktrees.liveOf`), the worktrees first. `adopt` accepts a worktree's id as
the offer's folder: the new handoff keeps the repository folder's id and
names the worktree (`adoptHandoff`).

In the window, `features/backlog/use-item-handoffs.ts` reads the item's
statuses when the item opens, when its threads' worktrees change, and after
a delete or a forget, and `domain/handoffs/worktrees.ts` groups the threads
by place and words the lines and the dialog. The project page's Repositories
section and Settings › Worktrees (#864) read the statuses of a project and of
the computer, and show each worktree in a `WorktreeRow`
(`features/worktrees/worktree-row.tsx`).

For a start, `lib/handoff-start-options.ts` reads the item and branch routes and the
settings each time the hand-off sheet, the Start in dialog or Review prompt
opens, and `domain/handoffs/start-in.ts` words the choice
(`docs/agents/ui-registry.md`, Handoffs). `lib/worktrees.ts` keeps the records by id: it loads the list
the first time a handoff with a `worktreeId` shows, and a start adds its
worktree. `hasWorktrees` says whether this window hands off at all, which is
what lists Settings › Worktrees.

### Deck's local clones

Deck's asks can read the user's local clone at a pull request's head (#795,
ADR 0023), in `apps/api/src/deck-clones.ts`, core code in the local API.

- **Facts.** Code host facts carry optional `repositoryIdentity` (the
  repository's clone addresses, and the fork a pull request comes from) and
  `headRef`. The window sends them with an ask and to the clone picker.
  `apps/api/src/clone-identity.ts` reads a remote address as one identity
  (GitHub-style `host/owner/repo`, Azure DevOps `org/project/repo` across
  its HTTPS, SSH and `visualstudio.com` forms, a server's collection kept),
  and refuses one with a password, a query or a transport helper.
- **Choosing.** One clone per repository (plugin, connection, repository),
  kept in the API state file's `agentRunner.deckClones`, never synced. A
  suggestion is a project's repository folder whose remote names the
  repository; Ajour reads only those folders' remotes and never scans the
  disk. A suggested folder is chosen by its id
  (`POST /api/deck/:pluginId/connections/:connectionId/clone`); any other comes
  from the desktop's chooser (`ajour:choose-deck-clone`, which calls
  `chooseDeckCloneForServer`), so the window never names a path. A folder is
  kept only when git says it is a non-bare clone whose remote names the
  repository; that remote is the one fetched from. A
  `\\wsl.localhost\<distro>\…` folder is a WSL clone.
- **Preparing.** `prepare` runs before the ask's turn: it checks the clone and
  its remote again, fetches the head into `refs/ajour/deck/<id>/head` unless
  the clone has the commit (`refs/pull/N/head` on GitHub, the source branch on
  Azure DevOps, never `refs/pull/N/merge`), checks the exact head, and adds a
  detached worktree at `deck-cache/worktrees/<id>` under the API's data folder
  (a WSL clone's under `~/.cache/ajour/deck-worktrees/<id>` in its
  distribution, read as `\\wsl.localhost\…`). `<id>` hashes the cache entry's
  key. Every call has no hooks, no fsmonitor, no maintenance; the checkout
  turns filters, LFS, submodules and symbolic links off, and sparse checkout:
  it has every file even when the user's clone is sparse, and when the clone
  keeps per-worktree settings, the worktree's own say it isn't sparse. Before
  git makes the folder, Deck writes its mark beside it, `<id>.deck`. Writes to
  one clone run one at a time. A WSL clone runs `wsl.exe -d <distro> --exec env … git`
  (`WslGit`).
- **The turn.** `AgentConversations.startTurn` takes `readRoot` as an option
  Ajour sets, never from the window. An adapter whose conversation
  `readsFiles` gets it in `ConversationInput`: Claude Code adds
  `--tools Read,Grep,Glob` and `--add-dir <root>` (and a `Read(//…)` rule for a
  network folder), OpenCode allows `read`, `grep`, `glob` and `list` with
  `external_directory` only for the root. Codex doesn't read files without
  its shell, so its asks read the pull request alone. A process started with
  another root is ended, and the turn goes to a new one that resumes the
  conversation.
- **Lifetime.** The worktree and its ref go when the content cache removes
  its entry, the one on screen included (`onLeft`, from eviction, Clear
  cache or a deleted connection), an earlier run's too: `release` takes the
  entry's repository and finds the worktree through the saved clone. Once
  the API listens, `sweepAtStart` removes, in every clone on this computer,
  Deck's worktrees and refs whose entries the cache no longer holds
  (`liveEntries`), and reports the folders under `deck-cache/worktrees/`
  that no live entry owns and no clone's git removed; a WSL clone is swept
  at its first use, so a start never wakes WSL. Forgetting or replacing a clone removes its worktrees first, while
  its mapping says where they are. The start's sweep waits for the state's
  first load rather than loading it, so the load stays the first request's.
- **What cleanup may remove.** Nothing of the user's (ADR 0023). Deck never
  deletes a worktree folder itself. It runs `git worktree remove <path>`,
  without `--force`, in the clone that lists the worktree, and only right
  after `git status --porcelain --ignored --untracked-files=all` inside it
  printed nothing. A folder whose clone is gone, one no clone lists, a link
  or junction, a linked worktrees folder, or a check that can't finish:
  it stays, and `deck.clone_kept` says why (`onKept`), once a run per
  folder. `git worktree prune`, which is repository-wide, runs only when
  every stale registration is named like Deck's under the worktrees folder
  and its folder is gone. A kept folder never blocks an ask: the next
  checkout goes to `<id>-<8 hex>` beside it. `keptFolderCount` counts the
  kept folders on this computer for Settings › Storage, whose **Open
  folder** (`deck.storage_open_kept`) shows the worktrees folder through
  the desktop's `openFolder`; the page never gets a path. A sweep counts as done once it
  finishes, so a removal that comes during it waits for it.
- **Failure.** Any failure leaves the ask on the pull request alone, with a
  reason in the response's `clone` (`deckCloneUseSchema`) and a code in
  `deck.ask`'s `deck.clone`, never a path or git's words.

## Handoff hooks

A tool that supports hooks posts back when its thread changes, so the item's
state moves within seconds instead of at the next check (#726, ADR 0020). The
route, `POST /hooks/handoff/:id?token=…`, is the local API's third kind of
caller, after the window (`/api`, window token) and agent clients
(`/mcp/ajour`, bearer tokens).

`apps/api/src/handoff-hooks.ts` owns the token, the URL, the limits and the
scheduling. `Handoffs.start` makes the handoff's id and a token (32 random
bytes, base64url) before it calls the plugin, and puts `hook: { url }` in
`startHandoff`'s request. The plugin's code therefore receives the token in
plaintext and could keep it, in the handoff's `native` for example; that falls
under ADR 0010's exception for plugins that start processes. Ajour itself
stores only the hash. `handoffHookUrl` builds the URL from the API's host
(`127.0.0.1`, `localhost` or `[::1]`) and the port it listens on
(`runtime.port`). Only a start the plugin accepts saves the record, with the
token's SHA-256 in the state's `handoffHooks` map, apart from the records the
window receives; older state files default it to empty. Removing the handoff
removes the hash. Once the handoff has been done or gone for 24 hours
(`shouldRefresh` false), its token is revoked in effect: no post is accepted.
The hash is removed on the next post, on Remove, or when a refresh saves the
handoff's state (`updateHandoffs` removes it before the update applies), so a
manual or item-open refresh that brings the handoff back to working can't bring
its token back. The next post also drops the handoff's rate counts. A revoked
token never comes back. A failed start's event scrubs the hook URL and its token
as it scrubs connection secrets.

`serveRequest` in `server.ts` serves the route after the Host check and before
the origin, CORS and window token checks, as it serves MCP. It refuses any
Origin with 403 and sets no CORS header. Any method but POST, an unknown id,
and a wrong, missing or revoked token all get the same empty 404. The token is
compared as hashes with `timingSafeEqual`, against a stand-in hash when the id
is unknown. Every post counts toward a global limit (120 a minute) before its
token is checked; a valid one counts toward its handoff's (30 a minute). Over
either it gets 429 with `Retry-After`, and nothing is scheduled. Counting
before the check is a deliberate trade-off: a flood without a valid token never
causes refresh work, but 120 bad posts a minute from any local process put
every genuine hook on 429 too, and handoffs fall back to polling. A valid post
reads its body only to discard it, never parsing it: over 1 MB
(`MAX_HOOK_BODY_BYTES`, by `Content-Length` or while reading) it gets 413 and
schedules nothing. Otherwise it gets 204 and schedules
`Handoffs.refreshFromHook`: posts within one second make one refresh, and a
post during a refresh makes one more after it. That refresh runs the plugin's
`readHandoffStates` for that handoff alone, whatever the cadence, as a `system`
`handoff.refresh` job. The body is never the state.

A plugin hands the URL to a tool only through a declared command's `hook-url`
argument, which the host fills, never the plugin. The process broker fills it
only during `startHandoff`, from the caller's `hookUrl`, which the plugin host
takes from the start's request; any other operation, or a start without a
hook, is `hook_refused`, and a value the plugin passes is `invalid_request`.
The broker checks the URL's shape again before filling it. The compact
`{name:hook-url}` slot is the bare URL. The object form
`{ "kind": "hook-url", "name": …, "template": … }` writes it at each `{url}` of
a manifest literal, such as Claude Code's per-start
`--settings {"hooks":{"Stop":[{"hooks":[{"type":"http","url":"{url}"}]}]}}`
(`Stop`, `Notification` and `SessionEnd` accept `type: "http"` hooks;
`SessionStart` doesn't). Access review shows the template with `<hook-url>` in
place of the URL and says the command "Receives the address where the
handoff's hooks tell Ajour its thread changed."; the template is part of the
command's consent policy. A manifest refuses a `hook-url` slot without the
handoff capability, and as the slot a conditional group tests. Windows
Terminal's argument allowlist refuses a JSON template, so a terminal-mode start
can't carry one there.

A resumed thread (Open) gets no hook, since Ajour keeps only the hash. Each
post is one `handoff.hook` request event (see `docs/logging-strategy.md`).

Exposure (ADR 0020's Consequences). The token sits in the tool's command line,
so other programs can read it: on Windows and macOS, programs running as the
user; on Linux, every local user through `/proc/<pid>/cmdline` unless `/proc`
has `hidepid`. Plugins are off on Linux today, so no token exists there until
#626 turns them on. With the token, anyone can only trigger that handoff's
refreshes, within the limits. The API port is fixed (8787 by default,
`apps/desktop/electron/main.cjs`), and a detached thread outlives Ajour: while
Ajour is closed, a local process that binds `127.0.0.1:8787` receives the
hook's posts, the token and the tool's payload, which for Claude Code includes
`session_id`, `transcript_path`, `cwd` and `last_assistant_message`. MCP
bearer tokens share the port risk.

## Handoff templates

Per-plugin prompt, title and branch templates live in local API state as `handoffTemplates`, defaulting to an empty map for older state. They are separate from agent-task values and never team-synced. GET and POST `/api/plugins/:pluginId/handoffs/templates` read and save them. Save validates slot names and the 16 KiB UTF-8 limit per template. The manifest may supply `capabilities.handoff.promptTemplate`. Without one, the host uses the item's key, title, description and URL.

The window's start request carries `item` fields, `projectName`, a repository folder id and optional `promptOverride` and `startIn` (see Hand-off worktrees). The API resolves the folder name and fills templates before validating the plugin request. It no longer accepts finished title or branch fields. `packages/shared/handoff-templates.ts` owns filling and preview. The frontmatter parser now lives in `packages/shared/description-frontmatter.ts`; the web domain entry point preserves existing imports. Descriptions exclude parsed frontmatter and keep at most 32 KiB of UTF-8, including a newline and ellipsis when cut.

### Undeclared command modes

`command-review.ts` owns the decision table and the `CommandReview` port. The broker passes the port the command and where it runs: the resolved repository folder, or the system root without one, and the caller's project.

`process-rules.ts` implements the port with a fixed rule table (#717), allowlist-first since round 1 of #740 (ADR 0019). `reviewCommand` is pure: it reads the executable's base name (lower case, without `.exe`, `.cmd`, `.bat` or `.com`), argv, the working folder, the plugin's repository folders, Ajour's protected roots (the same `protectedRepositoryFolders` the `FolderResolver` uses: data, install and command folders) and the user's home, never the file system, so a command always gets the same verdict. It first runs the danger rules, each with an id and a plain reason; the first match wins, in this order: `shell`, `inline-code`, `ajour-folder`, `credentials`, `disk`, `delete`, `send`, `install`, `system`, `remote-change`, `elevate` for a privileged container, then `elevate` and `launch` for wrappers, which read the command they wrap and name its rule when it has one, `launch`, `path-outside`, `download`, `git-push-delete`, `git-force-push`, `git-discard` and `git-branch-delete`. A command no danger rule names gets no verdict only when the allowlist holds it: git's `status`, `diff`, `log`, `show`, `rev-parse`, `ls-files`, `blame`, `describe` and listing `branch`, run in a repository folder with no global option (`-C` included) and only the options each lists by exact spelling, and `--format`/`--pretty` only as a built-in name or a format with no `%G` atom and no `%(…)` atom but `trailers` and `decorate`, with or without git's `+`, `-` or space modifier after `%`; `describe` without `--dirty`, which refreshes the index; `branch` counting `--list` only before `--`; `pwd`; `whoami`; and `--version` alone for git, gh, t3, claude, codex, opencode, copilot and code. `node` and `python` aren't version probes, since a version manager's shim reads the project and may download or run code. Only a bare name or `.exe` matches an entry, never `.cmd`, `.bat` or `.com`. `ls` and `dir` aren't on it, since the rules can't see a symlink that leads out of the folder; git keeps its positional paths, since it stores a symlink as a blob and never reads through it. Anything else is `risky` `unknown`. Every rule is `risky`; the port keeps `review` for a later reviewer. The rules read Windows and POSIX spellings, flags in any order, combined short flags and attached short values (`-cimport os`, `-o/x`), `--flag=value`, long-option prefixes for git and tar, PowerShell's shortened parameters and cmd.exe switches. A path is an absolute path, a `..` escape, `~` or a variable such as `$HOME` or `%TEMP%`; from the system root, `.`, a top-level system folder and anything reaching Ajour's folders also count, but a relative name such as `feature/login` does not. `/dev/null` and `NUL` are not paths. `processRules` loads the caller's repository folders from the API state and gives the rules each folder and protected root both as stored and as its real path, since the broker runs in the `FolderResolver`'s real path, which differs behind a junction, a symlink or macOS's `/private/tmp`. It returns a `risky` `unchecked` verdict when that fails. `process-rules-corpus.json` is #708's 267 commands plus five `git log` format strings from round 3 of #740, converted to the broker's shape, with each one's expected verdict, as a regression corpus. Undeclared `process.run` accepts a bare executable name and an argv list. Text arguments reject Unicode controls, format characters and line or paragraph separators but allow a leading dash. Folder names and paths and resolved executable paths reject the same characters. Non-ASCII whitespace displays as visible escapes. Undeclared commands never borrow a declared executable override. The broker resolves `cwdFolder` through the repository folder resolver and rechecks gates immediately before spawn. Every child whose resolved executable is git (`git` or `git.exe`, declared or undeclared, or a shim that leads to it) gets `gitEnvironment` (`process-broker.ts`): `safe.bareRepository=explicit` appended after any `GIT_CONFIG_COUNT` entries Ajour's environment has, so it wins over them (a `GIT_CONFIG_PARAMETERS` in the user's own environment still applies), and `GIT_OPTIONAL_LOCKS=0`. Git then ignores a bare repository committed inside a repository folder, whose `core.fsmonitor` it would otherwise run, and `git status` doesn't write the index.

The API state keeps the user's mode and exact remembered approvals per plugin. Signed plugins default to Auto; unsigned and development plugins default to Always ask. Losing a signature resets the mode to Always ask. Version, package identity, signature loss and development-directory changes invalidate approvals. Only window-token routes change the user's mode or remove approvals. Plugin operations cannot call those routes.

`command-asks.ts` holds at most two pending requests per plugin and 64 overall, refusing overflow with `ask_queue_full`, and shows one at a time over `/api/process/bridge`, an SSE stream independent of MCP. The visible ask expires after two minutes. Deny all from this plugin denies its queued asks. A saved Always approval releases queued identical asks. Always saves only after executable resolution and cannot overwrite a newer policy identity. The dialog shows the plugin id, signature status, resolved executable and folder name and path. Allow once and Always have a 600 ms input delay. The host reopens a refused stream through the bridge connection logic. Disconnection or no window denies it. Operation cancellation removes it. The operation lifetime pauses its execution timeout while a command waits for its answer, including queue time. A reply never bypasses a subsequent gate refusal. The window posts answers through `/api/process/answer` with its window token. Events hold mode and `decided_by`, never command text.
