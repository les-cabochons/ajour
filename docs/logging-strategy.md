# Logging Strategy

Ajour reports what happened with wide events, following
[loggingsucks.com](https://loggingsucks.com/): one context-rich event per unit
of work per runtime, built up while the work runs and emitted once at the end.
The event records what happened to the unit of work, not what the code did
along the way. The spec is #304. Events never hold content (ADR 0011). On desktop the
user can turn on a local log file (ADR 0014); otherwise they go nowhere.

## The model

- **A unit of work** is something that changes state, crosses to another
  runtime or an external system, or takes noticeable time: a store command, a
  local API request, a plugin operation, an IPC call to the main process, a
  background job (a sync, a calendar fetch, a queued write), a route change,
  launch, boot and quit, and every uncaught error. Opening a menu, hovering,
  moving focus or typing is not a unit of work.
- **One event per unit of work per runtime.** The event opens when the unit
  starts, collects fields while it runs, and is emitted once from a
  finally-style completion path. There are no start or progress events.
- **Nested units fold into the outer one.** A unit that starts while another
  unit of the same runtime is active in the same flow emits nothing of its
  own. Its name is added to the outer event's `steps`, and its counts to the
  outer event's `counts`. Its own fields stay out. A sync that runs four store
  commands is one event, and so is an agent tool call that runs a store
  command.
  - A folded unit that ends `refused`, `cancelled`, `timeout` or `error` is
    listed in the outer event's `step_failures`, as
    `{ name, outcome, outcome_reason?, error_type?, error_code? }`: never its
    message or fields. The outer unit's own outcome stays its own, so a sync
    whose store command was refused for a `locked_week` still ends `ok`, and
    says so in `step_failures`.
  - `steps` and `step_failures` keep their first 50 entries.
    `dropped_step_count` counts the names `steps` left out.
  - A unit that ends inside its own scope gives way to the unit that was
    active when it started, so the work after it still folds into the outer
    unit.
- **Two kinds of unit always emit their own event**, as a child span of the
  active unit:
  - a plugin operation, because the plugin's sandboxed renderer is its own runtime boundary;
  - detached work, which outlives the unit that starts it, such as an agent
    run a request starts, or an agent session a tool call begins.
- **The active unit** follows the flow. The renderer uses a synchronous scope
  stack, because store commands are synchronous: an async unit leaves the
  stack at its first `await`, and re-enters its scope with `unit.enter()`
  around the store commands it runs after. The local API and the main process
  use Node's async context, so the active unit follows `await`s.
- **Runtimes** are `renderer`, `api` and `main`. On desktop the local API runs
  inside the main process, but it stays its own runtime. A plugin operation's
  event reports its host's runtime.
- **A quiet noop** is routine work that found nothing to do, such as a time
  sync check that found nothing changed. Its event is built as any other,
  and the local log file leaves it out, unless it failed or was slow. See
  [Quiet noops](#quiet-noops).

## Names

- A name is `<subject>.<operation>` in snake_case. The subject is a glossary
  term (`time_entry`, `backlog_item`, `comment`, `agent`), and the operation a
  present-tense verb (`time_entry.update`) or the noun of a lifetime
  (`agent.run`, `agent.session`, `app.launch`). Glossary terms win over code
  identifiers: `backlog_item.settle`, not `work_item.settle`.
- An operation keeps its name in every runtime. The backlog sync is
  `backlog.sync` in the renderer (kind `job`), in the local API (kind
  `request`) and in the plugin host (kind `plugin_operation`).
- Each seam maps its keys to names in a typed table, so a new store command,
  route, IPC channel or plugin method fails to compile until it has a name.
  The local API's routes are `ROUTES` in `apps/api/src/routes.ts`, and its
  plugin methods `PLUGIN_OPERATION_EVENTS` in `apps/api/src/plugin-host.ts`
  (and the schema host's own). The main process's IPC channels are in
  `IPC_CHANNELS` (`apps/desktop/electron/ipc-channels.cjs`), which
  `just typecheck` checks against the catalog. The renderer's local API
  client functions are `APP_API_CLIENT` in `apps/web/src/lib/app-api.ts`.
- A seam may refine the name once it knows the operation, with
  `unit.rename()`: an MCP request becomes `agent_tool.call` once its method is
  read.

## Envelope

Every event carries the envelope, whatever its name:

```ts
type WideEvent = {
  schema: 1;
  name: string; // from the catalog
  kind:
    | "command"
    | "job"
    | "request"
    | "ipc"
    | "plugin_operation"
    | "lifecycle"
    | "navigation"
    | "crash";
  runtime: "renderer" | "api" | "main";
  outcome: "ok" | "noop" | "refused" | "cancelled" | "timeout" | "error";
  outcome_reason?: string; // a closed set per event: "locked_week", "capacity", ...
  started_at: string; // ISO 8601 UTC with milliseconds
  duration_ms: number;
  trace_id: string; // W3C trace context, 32 hex
  span_id: string; // 16 hex
  parent_span_id?: string;
  launch_id: string; // one per app launch, shared by every runtime
  window_id?: string; // renderer only, one per window load
  trigger: "user" | "agent" | "schedule" | "boot" | "system";
  surface?:
    | "button"
    | "popover"
    | "shortcut"
    | "item_key"
    | "palette"
    | "context_menu"
    | "app_menu"
    | "drag"
    | "editor"
    | "dialog"
    | "toast";
  steps?: string[]; // nested units folded into this one, the first 50
  dropped_step_count?: number; // names steps left out
  step_failures?: {
    name: string;
    outcome: string;
    outcome_reason?: string;
    error_type?: string;
    error_code?: string;
  }[];
  counts?: Record<string, number>; // added beyond #304: what count() and folded units counted
  app: {
    version: string;
    channel: "dev" | "nightly" | "stable" | "web";
    commit?: string;
    packaged: boolean;
  };
  device: { platform: string; arch?: string; electron?: string };
  error?: {
    type: string;
    code?: string;
    message?: string;
    retriable?: boolean;
  };
  quiet?: true; // added by #844: a quiet noop, which the local log file leaves out
  // plus the event's own nested objects, typed per name in the catalog
};
```

- **No `level`.** Whoever shows or exports an event derives severity from
  `outcome`.
- **Fields are snake_case.** IDs end in `_id`, and units go in the name
  (`_ms`, `_bytes`, `_count`).
- **Domain context lives in nested objects** named for glossary terms and
  seams: `time_entry`, `backlog_item`, `plugin`, `connection`, `agent`,
  `http`, `ipc`, `worker`, `store`.
- **`kind`** names the seam that opened the event. A `command` is a store
  command, or a local API client call a user or agent action started. A `job`
  is wrapped work that can run on its own: a sync, a fetch, a queued send, an
  agent session or run.
- **`trigger`** says who started the unit: the user, an agent through MCP, a
  schedule, the boot, or the system reacting to something else. A local API
  request is `system` unless it knows better, such as an agent's MCP call or
  comment call: the caller's own event, in the same trace, holds the user's
  trigger.
- **`surface`** says where a user action came from. The dispatchers that
  report it own the value. When dispatchers nest, the inner dispatcher of
  equal or higher `SURFACE_PRIORITY` wins.

## Privacy

ADR 0011 is the rule: events never hold content. No notes, titles,
descriptions, comment bodies, names, emails, search text, agent prompts or
tool inputs, file names, paths, URLs, hosts, source tool keys, secrets or
tokens.

- Every field declares a privacy class in the catalog, `operational` or
  `sensitive`, and a field without one fails to compile. The envelope is
  classed the same way (`envelopeFields`).
- Sensitive fields are the days, weeks and durations of time records, and
  every error message. A sink receives them only if the user allows it for
  that sink. The privacy filter (`createPrivacyFilter`) is how a sink
  applies the classes: it reads them from the catalog, never from a list of
  its own (see [Sinks](#sinks)).
- An error message enters an event only through the scrubber. `unit.fail()`
  and a thrown error both pass it, when the event is built, so a dropped event
  costs no scrubbing. It finds, on the original text, the connection's secret
  values (pass them as `fail(error, { secrets })`), URLs, the user data path
  and the home directory, the paths only where a path segment ends. Ranges
  that overlap are replaced once, by the mark of the widest: `[secret]`,
  `[url]`, `[user data]` or `~`. So a secret inside a URL or a path can't keep
  the rest of it in the message. Then the message is cut at 512 characters. A
  scrubbed message is still sensitive.
- A request body that isn't JSON fails with a fixed error, type `SyntaxError`
  and code `invalid_json`: the parser's message can quote the body.

## The package

`packages/wide-events` owns the model. It runs in the browser and in Node, and
its entry points are:

| Entry point           | What it holds                                                                                               |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `index.ts`            | `createEmitter`, the envelope types and the synchronous scope                                               |
| `catalog.ts`          | Ajour's catalog of event names, `defineCatalog`, `operational`, `sensitive` and `envelopeFields`            |
| `sinks.ts`            | `nowhere`, `createRecordingSink`, `createConsoleSink`, `sinkFromSwitch`, `fanOut` and `createPrivacyFilter` |
| `local-log-file.ts`   | `createLocalLogFile`, the desktop main process's local log file, for Node only                              |
| `forwarding.ts`       | `createForwardingSink` and `createForwardedBatchReader`: the renderer's batches to the local log file       |
| `trace-context.ts`    | `encodeTraceparent` and `decodeTraceparent`                                                                 |
| `scrub.ts`            | `scrubErrorMessage`                                                                                         |
| `secret-redaction.ts` | the secret redaction the scrubber and the local API's plugin errors share                                   |
| `node.ts`             | `asyncContextScope`, for Node runtimes only                                                                 |

Each runtime creates one emitter at start, with its runtime context and a
sink:

- `start(name, init)` opens a unit. `init` gives its `kind` (one the catalog
  allows for the name), `trigger` and `surface`, and `detached` or a `parent`
  span.
- A unit has `set(fields)`, `count(counter, n)`, `fail(error, options)`,
  `refuse(reason)`, `cancel(reason)`, `quiet(options?)` and `end(outcome?)`.
  The outcome defaults to the one recorded, or `ok`. `end` emits once;
  anything after it changes nothing. A unit also has `enter(fn)`,
  `rename(name)` and `traceparent()`.
- `run(name, init, fn)` runs a sync or async function as a unit, active while
  it runs, and ends it in every path. A thrown error ends it as an `error`,
  unless the work recorded its outcome first. A sync function stays sync.
- `current()` returns the active unit, so the code doing the work can add to
  it.

The local API creates its emitter in `apps/api/src/events.ts`, the
desktop main process in `apps/desktop/electron/main-events.cjs`, and the
renderer in `apps/web/src/lib/wide-events.ts`.

## Sinks

A sink has `emit(event)`, and may have `accepting()`. A sink that throws
never changes what the work does. While `accepting()` answers false, the
emitter doesn't build the event at all, as with `nowhere`, so a sink the
user turned off costs nothing.

- `nowhere` is the default, and drops everything. With it an event is never
  built: it costs object writes only, with no serialization, no I/O and no
  timers.
- `recording` is for tests. It keeps quiet noops, with `quiet: true`.
- `console` prints one JSON line per event. `AJOUR_WIDE_EVENTS=console` turns
  it on in the terminal, for the local API and the main process.
  It is never on by default, and the local API prints nothing on stdout
  without it. In the renderer, the same variable at dev or build time prints
  the events in the devtools console. Run on its own (`just api-start`,
  through `apps/api/src/standalone.ts`), the API says where it listens on
  stderr, so stdout stays a clean stream of events.
- `fanOut(...sinks)` hands each event to every sink that accepts it. One
  that throws stops none of the others. It accepts while any of them does.
- The **local log file** (`createLocalLogFile`, ADR 0014) is the first
  exporter, built into the desktop main process. The renderer's events reach
  it in batches over IPC (`forwarding.ts`, #440).

### The local log file

The desktop main process writes events to a file on the user's computer,
once the user turns it on. Settings › Diagnostics shows it (#441).

- **Off by default.** Nothing is written, and no file or folder is created,
  until the user turns it on. While it is off, `accepting()` is false, so no
  event is built for it.
- **One stream.** Main's events and the local API's go through one sink,
  which main makes with `loadMainSink` (`apps/desktop/electron/main-events.cjs`)
  and passes to its emitter and to `startAppApiServer`'s `eventSink`. It is
  `fanOut(console, file)`: the console only when `AJOUR_WIDE_EVENTS=console`,
  and the file always, writing only while it is on. So the developer switch
  keeps working for both runtimes whether logging is on or off, and turning
  logging on doesn't need it. The console prints every event as the emitter
  built it; the file writes what its privacy filter keeps. The renderer's
  events reach the file in batches over IPC, below.
- **The renderer's events** (#440). While logging is on, the renderer's
  sink (`createForwardingSink`) keeps its events and sends them in one batch
  over `ajour:forward-wide-events`, a second after the first one waits, as
  soon as 100 wait, or when the page hides (`pagehide`). It sets no timer
  while nothing waits. A batch it can't send is dropped, never sent again,
  and its events are counted in the next batch's `unsent_event_count`.
  - **Main checks each batch.** The IPC wrapper takes it only from the
    window, and `assertActiveDesktopWindow` only from the active one.
    `LocalLogFile.forward` (`createForwardedBatchReader`) refuses a batch of
    more than 100 events whole, and counts it. Of a smaller one it keeps the
    events whose envelope is valid: a catalog name that allows its kind,
    `runtime` `renderer`, this launch's `launch_id`, each envelope field in
    its closed set or format (a trace or span ID is not all zeros, as W3C
    requires), and at most 16 KiB of JSON. A name and kind the renderer does
    not emit are left out, so a page can't forge `app.launch`,
    `logs.sweep` or a refused IPC call: `rendererEmits`
    (`renderer-emits.ts`) derives what it emits from the renderer catalog,
    `APP_API_CLIENT`, the bridge's jobs and the renderer's `app.error`, and
    the kinds `ipc`, `request` and `plugin_operation` are never accepted.
    The catalog audit checks it against the units the renderer's code
    starts. `unsent_event_count` is capped at 100,000. It drops
    an `outcome_reason` outside the name's closed set and an error's
    message, which the renderer never sends. The file's privacy filter
    then drops undeclared fields and shapes, and its queue's 10,000 lines
    hold, so a batch can't write arbitrary data, forge another runtime or
    launch, or grow the queue. The events go to the file only, not to main's
    console: the renderer prints its own.
  - **It switches at runtime.** The runtime info tells the preload whether
    main is writing (`wideEventsForwarding`: logging is on and no warning
    has stopped it), and main pushes `ajour:wide-events-forwarding` to the
    window each time main starts or stops writing: a `logs.configure`
    that turns logging on or off, or a failed write that stops it. The preload keeps the last value, and `onWideEventsForwarding`
    gives it to the page at once, then each change. The renderer's sink
    accepts only while main is writing, so with logging off, or after a
    failed write, no event is built or sent, and turning it on or off needs
    no reload. `accepting` is checked only when a unit ends, so a unit that
    starts while it is off and ends while it is on is written, and one that
    starts while on and ends while off is dropped.
    `AJOUR_WIDE_EVENTS=console` still prints every event in devtools either
    way: the renderer's sink is `fanOut(console, file)` too.
  - **No feedback loop.** A batch main takes emits no event: the channel is
    the one IPC channel with `record: "failures"`, so its
    `wide_events.forward` event is emitted only for a refused sender or a
    failed call. What the renderer forwarded since launch is counted in
    `logs.forwarded`: the batches read, those that arrived before the file
    opened and those refused whole, the events queued, dropped (writing had
    stopped or the queue was full) and rejected, and those the renderer
    could not send. It is on each `logs.sweep` and `logs.status`. One event per batch would put a
    line in the file for every second the renderer works.
- **Privacy filter.** Before a line is written, `createPrivacyFilter` keeps
  each field only where the catalog declares it, for the event's name or in
  the envelope. A `sensitive` field (the days, weeks and durations of time
  records, and `error.message`) is kept only when the user allowed
  sensitive fields for this sink (`include_sensitive`). A field the catalog
  doesn't declare is dropped either way, so a batch from another runtime
  can't carry more than its entry. It also checks what a declared field
  holds: a string, number, boolean or null, or a list of them, unless the
  catalog gives the field a shape (`FieldShape`). `steps` is a list of
  strings, `counts` and `local_state.record_counts` hold numbers only, and
  a `step_failures` entry keeps only a step failure's own keys, with
  scalar values. An object or a function where a value belongs is dropped,
  never passed through. The envelope's `counts` keeps only the keys the
  catalog declares as counters; any other key is dropped. `record_counts` is
  the exception: its keys are dynamic collection names, so the filter checks
  its values only, not its keys. The renderer's sink runs the same walk.
- **Files.** One file per UTC day, `userData/logs/events/YYYY-MM-DD.ndjson`,
  for the day the event was emitted. Each line is one event: a JSON object
  with the envelope and its fields, as [Envelope](#envelope) describes,
  after the filter. Lines are only appended; a file is never rewritten.
  Nothing else belongs in the folder, and the sweep and the status ignore
  any other name.
- **Writes.** `emit` filters and serializes the event, queues the line and
  returns. The queue is written every 250 ms, in one append per day file,
  and holds at most 10,000 lines, not a number of bytes: past that, events
  are dropped until it is written, and counted in `dropped_event_count`
  (in `logs.status` and `logs.sweep`, since launch). Quitting waits for it,
  within the quit's 10 seconds. On a normal quit `endQuit` runs before that
  wait, so the quit's own event is already in the last flush. Only the events
  that end after it need the last write: the update-install path ends its
  event at `will-quit`, and the timed-out stop calls `app.exit`, which skips
  `will-quit`. Both write synchronously (`drainSync`), the timed-out path
  just before `app.exit`. It writes the batch still being appended first, then
  the queue, so the file keeps the emit order and the async write doesn't
  repeat them. It writes at most 2 MiB, keeping the newest lines, only while
  the file is on and has no warning, and it never throws. Lines over the
  2 MiB are lost, and not counted: nothing reports after the exit.
- **Failure.** A write that fails stops writing: the queue is dropped and the
  file keeps a `warning` with a closed reason, `disk_full` (ENOSPC, EDQUOT),
  `no_permission` (EACCES, EPERM, EROFS) or `write_failed`. The work never
  sees it. Saving the settings, as turning logging back on does, clears it
  and writing resumes. So does the next launch.
- **Retention.** A sweep runs at launch, every hour and when a limit
  changes, each its own `logs.sweep` job. It first deletes every day whose
  last moment is more than the retention ago (1, 7, 30 or 90 days), then the
  oldest days until the folder is under its size limit (100, 250 or 1,000
  MiB). It never deletes today's file, nor a day still waiting to be
  written, so today's file can pass the size limit until the day ends. A
  missing folder, or a path that isn't a folder, has nothing to sweep.
- **Settings.** Main stores
  `{ enabled, retention_days, size_limit_mb, include_sensitive }` in
  `userData/local-log-settings.json` (`local-log-settings.cjs`): off, 7,
  250 and false by default. A value outside its closed set takes its
  default. The IPC channels `ajour:get-logs-status` (`logs.status`),
  `ajour:configure-logs` (`logs.configure`, whose settings left out stay),
  `ajour:delete-all-logs` (`logs.delete_all`) and `ajour:open-logs-folder`
  (`logs.open_folder`, which opens the folder with `shell.openPath` and
  answers nothing, so the path stays in main) go through the IPC
  wrapper to `local-logs.cjs`. The first three answer the settings, the state (`off`,
  `on` or `warning`) and its reason, and the folder's bytes, file count and
  oldest day. Delete all logs removes every day file, and what was waiting
  to be written, then the folder when nothing else is in it; a file that
  isn't a day file stays, and `deleted_file_count` and `deleted_bytes` count
  exactly the day files removed.
- **Saving settings.** Only the stored file is read leniently: a value in it
  outside its closed set takes its default. `logs.configure` refuses a value
  outside its closed set (`retention_days` 1, 7, 30 or 90; `size_limit_mb`
  100, 250 or 1000; `enabled` and `include_sensitive` true or false), or
  settings that aren't an object. The call throws, the event is `refused`
  with `invalid_settings`, and nothing changes: no setting, no file, no
  sweep.
- **One writer.** Only the process that holds the single instance lock opens
  the file. The one that lost the lock has no file sink, so its
  `app.lock_refused` goes to the console sink alone.
- **The viewer's reads** (#442). The renderer never reads a day file.
  Main's query service (`apps/desktop/electron/local-log-query.cjs`)
  answers five IPC channels, each through the IPC wrapper with its own
  event, whether logging is on now or not:
  - `ajour:query-logs` (`logs.query`): the events that pass a filter, newest
    first by `started_at`, a page of at most 500 (100 by default) with a
    cursor for the next. The filter takes a time range (`from` inclusive,
    `to` exclusive, ISO 8601 UTC), `launch_id`, `runtime`, `kind`,
    `outcome` (or `problems`: anything not `ok` or `noop`), `name` or
    `name_prefix`, `trace_id`, `connection_id` and `plugin_id`; and, for
    the Overview's links, `outcome_reason` (one or several, at most 16, each
    a string in its format; `null` for the events without one) and
    `plugin_version`, which `logs.query` and `logs.tail` take and
    `logs.actions` refuses. A day file
    holds what was written that day, and an event is written when it ends,
    so a range also reads the day after its end, for an event that started
    in the range and ended after midnight; that day isn't counted missing.
  - `ajour:get-log-trace` (`logs.trace`): every event with a `trace_id`,
    across runtimes, as a tree built from `parent_span_id`. A span whose
    parent is in no file is a root, marked `missing_parent`. The failed span
    deepest in the tree is marked `deepest_failure`, the first to start of
    those equally deep. Every day file is searched once, since a long
    trace's spans can be days apart. The days past the 31 indexes kept are
    first searched for the trace ID's text and indexed only when they hold
    it.
  - `ajour:list-log-actions` (`logs.actions`): one row per trace root, a
    span with no parent, newest first, with its trace's span and problem
    counts and runtimes. `show` is `all`, `failed` (a span of its trace
    didn't end `ok` or `noop`) or `slow` (it took its name's p95 or longer
    among that name's roots that started inside the range, `from` and `to`
    both; a name needs two such roots for a p95, so a run alone is never
    slow).
  - `ajour:aggregate-logs` (`logs.aggregate`): the Overview, over this
    launch, 24 hours or 7 days: counts by name, outcome and
    `outcome_reason`; the problems among them, the 50 largest groups, each
    with when its last one started and the 3 places it happened most (its
    connection, else its plugin); each connection's backlog syncs, a trace's
    hops of one connection counted as one sync, failed when a hop didn't end
    `ok` or `noop`, with its last sync and last failure (the reason of the
    failed hop that started last); the plugin operations that timed out,
    crashed or were refused at `capacity`, by plugin, `plugin.version`,
    outcome and reason (a refusal at capacity, which comes before the
    operation reads its package, carries the version the plugin's last
    operation recorded); problems per hour by outcome, one bucket per hour of
    the range; p50 and p95 `duration_ms` per name; the latest `app.launch`,
    whose `launch` fields are its phases; and the crash events, the first
    100 of them, newest first.
  - `ajour:set-logs-tail` (`logs.tail`): starts tail `id` of the window with
    a filter (no range), or stops it with `null`. Main hands each append the
    file writes to the tails (`LocalLogFile.onWrite`) and pushes what passes
    to the window on `ajour:logs-tail-events`: a push, not a poll, and it
    emits nothing. No tail delivers the viewer's own reads, so a viewer that
    refreshes as its tail delivers doesn't feed the tail. A window holds at
    most 8 tails, and loading another page or closing ends them.
  - **Nothing it passes is a path.** Each filter, page and range is a closed
    shape: a key main doesn't know, a non-plain object or a value outside its
    format or set refuses the call with `invalid_query`. Main builds every
    file it opens from a UTC day, `<folder>/YYYY-MM-DD.ndjson`, and reads
    only regular files with that name, so the renderer can't make it read
    outside the log folder or run an expression.
  - **An index per day file.** The first read of a day indexes its lines:
    the fields the filters read and where each line is. Later reads only
    check the file's size and time: one that grew is read past what the
    index holds, and one that shrank or was replaced is indexed again. A
    line still being
    written waits for its end. The events answered are read from their
    lines. The 31 days read last keep their index. Over 7 days of 6,000
    events each, the 7-day query answers from the index in about 20 ms on a
    dev machine; indexing the days first takes about 220 ms. A range's days
    come from one listing of the folder, and the days with no file are
    counted, not looked for one by one.
  - **An event is read once.** An event is its `runtime`, `trace_id` and
    `span_id`. A quit can write the same event twice (its drain rewrites a
    batch whose append may have started), always in the same day file, so
    each day's index keeps the first line of an event and reads past the
    rest: no query, row, count or trace shows it twice. The renderer picks
    its own IDs, so a renderer event that reuses a main or API event's IDs
    is a second event beside it, never in its place. In a trace, a
    `parent_span_id` that several runtimes' spans share is the child's own
    runtime's span, then main's or the API's before the renderer's.
  - **Nothing fails a read.** A line that isn't an event, and a day the range
    asks for with no file, are skipped and counted, as
    `skipped_line_count` and `missing_file_count` in the answer and the
    event.

Remote exporters, such as Grafana and Application Insights, will be more
sinks behind the same contract, each with its own sensitive fields setting.

## Quiet noops

A time sync check runs every 5 seconds while the window shows (#843). One
that found nothing changed wrote up to 7 lines across the runtimes it
crosses: the window's job, the local API's request and plugin operation,
the broker's request when the plugin reads its change marker through
`ajour.publicFetch`, and the main process's calls of the plugin's page
(`next`, the fetch and `settled`). That is about 17,000 traces and 75 to 90
MB a day, where a whole day of everything else wrote about 34 MB. Since #844
it writes none.

- **`unit.quiet(options?)`** (`packages/wide-events`) records `noop`,
  unless a worse outcome is already recorded, and marks the unit quiet. The
  emitter sets `quiet: true` on its event only when the unit ended `noop`,
  with no error, no failed step in `step_failures`, and in under
  `QUIET_LIMIT_MS` (2 seconds). A quiet unit that ends refused, cancelled,
  timed out or failed, on which an error lands, or that took 2 seconds or
  more is written as usual, without the mark. `{ waited: true }` says the
  unit's time was a wait, such as a long poll's, so it stays quiet however
  long it took.
- **Which sinks drop it.** The local log file leaves out an event with
  `quiet: true`, and the renderer's forwarding sink never sends one, so it
  costs no IPC. The console and recording sinks keep it. Main's batch reader
  takes `quiet` only as `true` or absent. Settings › Diagnostics and the MCP
  log tools (`find_log_events`, `get_log_trace`) read the file, so they show
  every other event as before and no quiet noop. The Overview's counts and
  percentiles of `time_sync.round` cover the rounds written: full rounds,
  and checks that failed or were slow.
- **Where each runtime marks it.** Each marks what it knows; nothing in core
  names a product.
  - The window's `time_sync.round` job, when the plugin answers unchanged.
  - The local API's `time_sync.round` request, when the plugin answers
    `{ unchanged: true }`. The request seam still ends it `cancelled` when
    its client left, and by its status for a 4xx or a 5xx: a recorded
    `noop` gives way to them, as no outcome does.
  - The plugin operation, from the method's own test of its "nothing
    changed" answer: the host hands it to the runtime as
    `PluginInvocation.quiet`, and the lifetime asks it once the result
    parsed. `syncTimeEntries` has one (`isUnchangedTimeSyncAnswer`); no
    other method does yet.
  - The broker's `plugin.request` answered 304, through a connection or a
    public fetch, for any plugin and any host: a 304 is the "nothing
    changed" answer of a conditional request, such as a `HEAD` with
    `If-None-Match` to a change marker.
  - The main process's `plugin_renderer.call` for `http` or `publicFetch`
    answered 304; for `settled` with the method's "nothing changed" answer,
    read with the invocation's `quiet` test; and for `next` when it hands
    the page the start of a run that has such a test, as a wait. Main can't
    know then whether the run will find something, so a full time sync
    round's `next` is left out too. That call is its own trace root and
    holds only the page's wait; the run's other events are written.
- **A slow check stays whole.** A parent lasts at least as long as its
  child, so when a check's broker request takes 2 seconds, its plugin
  operation, request and job are written with it, in one trace. Main's
  `publicFetch` call is written as its own root, its `settled` and `next`
  calls are not.
- **Known gap.** A failed unit is always written, but its quiet parent in
  another runtime is not: a plugin that swallows a failed request and still
  answers unchanged leaves that `plugin.request` without its parent, which
  the viewer shows as a root marked `missing_parent`.

## Traces

Every event is a W3C span, so a future exporter can send it to a trace
backend unchanged. A unit started with a `parent` (an incoming `traceparent`
header) is that span's child: the local API makes each request the child of
the `traceparent` it carries. `unit.traceparent()` gives the header for an
outgoing call; a folded unit sends its outer unit's span. A delayed
consequence of an action, such as a source write after the Undo window,
starts its own trace and joins its cause through the domain ID that links
them.

The trace crosses every boundary (#310):

- every local API call from the renderer sends the active unit's
  `traceparent`, which the local API allows across origins;
- every call through the desktop bridge passes `{ traceparent }` last, which
  the preload passes on and the main process's IPC wrapper takes off;
- the local API sends each tool call's `traceparent` to the renderer in the
  bridge's `tool-call` message, and the renderer's run of the call is its
  child.

The bridge's own stream is an EventSource, which can't send a header, so the
renderer's `mcp_bridge.connection` and the local API's request for it are two
traces.

## Where events come from today

The local API emits these (#305, #306):

| Event                                 | Where                                                                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| one `request` per HTTP request        | `serveWithEvent` in `apps/api/src/routes.ts`, named from `ROUTES`                                                                                       |
| `mcp.request`, `agent_tool.call`      | `handleMcpRequest` in `apps/api/src/mcp-server.ts`, on the request's event                                                                              |
| `mcp_bridge.connection`               | the bridge route's request, which ends when the stream closes                                                                                           |
| `handoff.hook`                        | `serveHandoffHook` in `apps/api/src/server.ts`, on the request's event                                                                                  |
| one `plugin_operation` per plugin run | `PluginOperationLifetime`, for the plugin host and the schema host                                                                                      |
| `plugin.process`                      | `ProcessBroker` in `apps/api/src/process-broker.ts`, once per process call; `ProcessSessions` once per session end                                      |
| `plugin.request`                      | `CredentialBroker` in `apps/api/src/credential-broker.ts`, for each request of an API 4 plugin                                                          |
| `plugin.suspended`                    | `PluginManager.recordStop` in `apps/api/src/plugin-host.ts`, when a plugin's third stop in 10 minutes suspends it                                       |
| `api.start`, `api.stop`               | `startAppApiServer` and `stopAppApiServer` in `apps/api/src/server.ts`                                                                                  |
| `storage.load`                        | `AppApiStorage`, for each load of the state file; one it can't read, at any depth, is `unreadable`                                                      |
| `app.error`                           | `watchProcessCrashes` in `apps/api/src/events.ts`, which `apps/api/src/standalone.ts` turns on                                                          |
| `agent.session`                       | `AgentSessions`, from begin to end                                                                                                                      |
| `agent.run`                           | `AgentRunner`, from the start's first launch step to its one finalizer                                                                                  |
| `agent.conversation`, `agent.turn`    | `AgentConversations` in `apps/api/src/agent-runner/conversations.ts`: a conversation from its first turn to its close, a turn from its start to its end |
| `agent.browser`                       | `AjourChrome` in `apps/api/src/agent-runner/ajour-chrome.ts`, from Chrome's launch to its close                                                         |
| `browser_mcp.request`                 | `BrowserMcp.handle` in `apps/api/src/browser-mcp.ts`, on the request's event                                                                            |
| `browser_mcp.sweep`                   | `BrowserMcp` in `apps/api/src/browser-mcp.ts`, once at the local API's start, for the session folders a crashed Ajour left                              |
| `deck.guide_build`                    | `createGuideBuilds` in `apps/api/src/deck-guide-builds.ts`, for each guide build, from its start in the worker to its end                               |
| `deck.clone_kept`                     | `createDeckClones` in `apps/api/src/deck-clones.ts`, once a run for each worktree folder its cleanup leaves where it was                                |
| `deck.review_clone`                   | `createDeckReviewClones` in `apps/api/src/deck-review-clones.ts`, when one of Ajour's review clones is made, reused, deleted, or couldn't be made       |

### Requests

- **One event per request.** The request seam opens it before any check, as
  `api.request`, and renames it from the route table once the request is
  routed. Every route in `ROUTES` has a name and a handler, so a route
  without either fails to compile. A route that serves several operations,
  such as the code host's, names each from its own table (`CODE_HOST_EVENTS`,
  `COMMENT_EVENTS`, `CALENDAR_EVENTS` in `apps/api/src/operation-events.ts`),
  which the plugin host's table shares.
- **Every request records** its method, its route's pattern (never its
  values), its status, its origin (`app`, `none` or `refused`) on every path,
  and its request and response sizes. The seam counts the bytes at the
  boundary, as the request's stream receives them and as the response
  writes them, so a chunked body, a stream and a refusal are counted too.
- **A request that never reaches a route** stays `api.request`, refused
  with `stopping`, `host_refused`, `origin_refused` (also an `/api` request
  with no Origin), `token_refused` (an `/api` request without the window token) or `no_route`, or
  `unknown_operation` for an operation a route's table doesn't have.
- **A request Ajour can't read** is refused with `invalid_request`: a body
  that isn't JSON or is too large, a malformed path segment, or a value the
  route's schema or Ajour's own checks refuse. Each is an
  `InvalidRequestError` (`apps/api/src/event-errors.ts`), and its event
  holds the error's type and code, never the message that could quote the
  caller's text. Any other error a route throws ends it as an `error`.
- **Each refusal says why.** A route refused because the plugin system, the
  plugin or the capability is off says which (`system_off`, `plugin_off`,
  `capability_off`), and a plugin held for the user's consent says
  `needs_consent`, as do a missing connection (`connection_not_found`), a
  feature the plugin doesn't declare (`not_supported`), and the agent
  routes' own reasons, such as `not_running`. An outcome the handler didn't
  record follows the status: a 4xx is `refused`, a 5xx an `error`.
- **Handlers add their catalog fields** to the event, such as a sync's
  counts or a connection's field count. A failed plugin call goes through
  `recordPluginFailure`, so the request ends with the same outcome and
  reason as its plugin operation: a refusal or a cancellation with its
  reason, a `timeout`, a failure of the run (`plugin_error`, `exited_early`,
  `result_too_large`) with the plugin's message scrubbed of the
  connection's secrets, or `invalid_result` by its type and code. It is
  typed against the catalog, so a route's event that lacks one of these
  reasons fails to compile.
- **The event ends once**, by the seam, when the handler has settled and the
  response has flushed or closed: `end()` only starts the flush. A route
  that marks its request a quiet noop (`unit.quiet()`, see
  [Quiet noops](#quiet-noops)) records `noop`, which still gives way to the
  client leaving and to a 4xx or 5xx status. A handler
  that weighs outcomes itself, such as MCP's for a batch, returns how the
  request ends instead of ending it, so the status and sizes still land.
- **A client that leaves** before its response flushed, while its body still
  arrived or the work still ran, ends the request `cancelled` with
  `client_closed`, without a status or response bytes nobody received, and
  without the error its leaving caused: an error from the request's own body
  stream, such as `ECONNRESET`. An outcome the route had recorded, such as a
  plugin's timeout, stands. So does any other error, even after the client
  left, whatever its code: it is recorded as the failure it is. A request
  whose connection the API's stop closed ends `cancelled` with `stopping`;
  a client that hangs up on its own while the API stops is still
  `client_closed`. A body Node's HTTP parser can't read, which Node answers
  with its own 400, is `refused` with `invalid_request` and the parser's
  code, such as `HPE_INVALID_CHUNK_SIZE`. A route
  whose response is a stream calls `stream()` on its context: the bridge's
  `mcp_bridge.connection` lasts until its client closes it, and that close
  is its normal end.
- **A body over the limit** (16 MB) is answered with a 400 as soon as it
  crosses it, with `Connection: close`: Ajour stops reading it, and the
  connection closes within a second of the limit being crossed, whether or
  not the answer could go out. The request is refused with
  `invalid_request`, and its error has the code `body_too_large`.
- **Validation messages stay out.** An error a validator throws lists the
  values it received, whether a caller's text, a plugin's result or a
  spreadsheet's headings. `withoutContent` gives every event such an error
  as its type and code, with no message.

### Plugin operations

Each plugin run in the plugin host and the schema host emits one
`plugin_operation` event, named from the host's table of plugin methods, as
a child span of the request that started it, with its trigger. It carries
the plugin's ID, version, source and API version, the connection, the method
and its capability, the host's other operations at admission, the
preparation and run durations, the timeout and the result's size. What
the method requires of the plugin, such as its capability, is checked inside
the operation, so a refusal there has its event too. It ends with its own
reason:

- refused: `capacity`, a gate's `system_off`, `plugin_off`,
  `needs_consent` or `capability_off`, `host_stopping`, `package_change`, `not_installed`,
  `runs_no_code`, `not_supported` for a capability or feature the plugin
  doesn't declare, `invalid_request` for an import whose rows break the
  plugin's definition, `agent_access` for a comment call the user
  doesn't allow, and `access_off` for an operation the connection's access
  choices don't include, such as a write on a connection that reads only;
- cancelled: `system_off`, `plugin_off`, `capability_off`, `uninstalled`,
  `shutdown`, or `access_off` when a save turns off the choice it needs;
- `timeout`;
- errors: `result_too_large`, `invalid_result` (with the error's type and
  code only), `exited_early` and `plugin_error`, scrubbed of the
  connection's secrets.

### Plugin requests

Each request an API 4 plugin sends through the broker, through one of its
connections or as a public fetch, emits one `plugin.request` event, kind
`job`, as detached work: a child span of the plugin operation that sent it,
whose span the plugin host hands the broker, so a renderer runtime's calls
over IPC land under it too. It carries the plugin, the connection (absent
for a public fetch and for one not saved yet, which `broker.pending` marks),
the method, the host kind (`base`, `derived`, `secret_address` or `public`),
the manifest's endpoint pattern the path matched (never the path itself),
the status, the redirects followed, the sizes, whether the connection is
on-premises, how long the request waited for a slot, and, unless it is
on-premises, how far the address that answered could be judged
(`broker.answer_address`: `pinned` when the request could connect only to
the addresses checked before it, `checked` when the address that answered
was checked after it, `proxy` when a system proxy answered, or `unknown`
when the network stack named none, so only the check before the request
held). It never holds a header, a body, a query or an address.
It ends with its own reason: refused for the policy (`connection_not_found`,
`not_allowed`, `header_refused`, `access_off`, `private_address`,
`invalid_address`, `redirect_refused`, `invalid_request`), a paused
connection (`secret_unavailable`), an inactive plugin or capability,
`no_transport` outside the desktop app, or a limit (`request_too_large`,
`response_too_large`, `unchecked_response` for an answer the redaction
couldn't check within its budgets, `rate_limited`, `too_many_queued`);
cancelled for `aborted` or `operation_ended`; `timeout`; or an error for
`network`, whose message is the broker's own. A request answered 304, the
"nothing changed" answer of a conditional request, ends as a quiet noop,
whatever its plugin or host ([Quiet noops](#quiet-noops)).

Plugin discovery skips an invalid package without a log line: the active
event counts it in `counts.invalid_plugin`, as it counts a bundled archive
that fails to install and a leftover backup it can't clear.

### MCP

An MCP request is `agent_tool.call` once its body is a tool call, named with
the tool (one of Ajour's, or `other`), never its arguments. Every MCP request
that didn't succeed ends with an outcome other than `ok`, and no diagnostic
text or argument enters its event:

- The request keeps, for each of its calls, how far it got in its handler.
  A call that never reached the handler ends `refused` with `invalid_call`:
  an unknown tool, invalid arguments, no `params`, or a call sent as a
  notification, which gets no reply.
- A handler that throws ends `error` with the error's type, and an output the
  SDK rejects after the handler returned ends `error` with `output_mismatch`.
- A call that the Ajour window ran but the tool declined, with a sentence for
  the agent, ends `refused` with `tool_refused`. That is the tool working as
  designed, not a bug.
- A call the window must claim first, a draft comment of Deck's chat (#796),
  is one `mcp_bridge.claim` request. When the local API refuses the claim,
  that request and the window's `agent_tool.call` both end `refused` with the
  claim's reason: `call_not_waiting` (the API no longer waits for the call),
  `call_already_claimed`, `claim_turn_mismatch`, `chat_turn_ended` or
  `consent_revoked`. A claim that got no answer ends the window's call
  `refused` with `claim_unanswered`. Neither names the comment or its file.
- A call from an agent task run's client to a data tool its task doesn't
  declare (plugin API 4, #396) ends `refused` with `tool_not_declared`, and
  never reaches the window. The event names the tool and its `access`, and the
  refusal reaches the agent as an error result that names the tool. The tool
  is not registered for that client, so `tools/list` doesn't show it either.
- A timesheet chat's client (ADR 0025) has no session tool: a call to one
  ends `refused` with `outside_chat`, and no session records it. Its data
  tool call that comes while none of the chat's turns runs, between turns or
  after Stop, ends `refused` with `chat_turn_ended` and never reaches the
  window. `agent.turn` names the task `timesheet.chat`, never the message,
  and counts its images in `image_count`, never what they show.
- The local API answers four tools itself, without the window (#1023,
  #1024): `list_scheduled_tasks`, `create_scheduled_task`,
  `delete_scheduled_task` and `list_commits`. Their `agent_tool.call` holds
  the task's id once Ajour knows it (`scheduled_task_id`, never an id the
  agent sent that matches no task), and for `list_commits` counts only:
  `commit_count`, `folder_count`, `folder_error_count` and `truncated`. Never
  a task's name, prompt or schedule, a folder, a commit subject, a hash or an
  email. A refusal, such as a time Ajour can't read or a range over 62 days,
  ends `refused` with `tool_refused`. Undo of a chat's scheduled task is
  `scheduled_task.undo`, which ends `refused` with `undo_expired` when that
  change can't be undone any more.
- A JSON-RPC error reply records its code only.
- A request the transport rejects before any reply, such as one with the
  wrong `jsonrpc` version, ends by its HTTP status: `refused` for a 4xx and
  `error` for a 5xx, both with `protocol_error`.
- Any other request is `mcp.request` with `mcp.method`. A batch has the
  method `batch` and counts its tool calls in `mcp.call_count`. Each call in
  it folds into the batch's event, so a failed call is in `step_failures`. The
  batch ends with the worst outcome among its own and its calls', in this
  order: `error`, `timeout`, `refused`, `cancelled`. An outcome already
  recorded, such as a JSON-RPC error for an unknown method, is never
  downgraded.
- A batch in which two requests share an id is refused before any of it
  runs, with `duplicate_id`, and the agent gets a JSON-RPC error. This check
  runs before the SDK transport's own header and protocol checks, which sit
  inside its request handling where Ajour can't step in: a duplicate-id
  batch that the transport would also reject is recorded as `duplicate_id`,
  not `protocol_error`.

The order of outcomes is the package's: `worstOutcome()` and
`OUTCOME_SEVERITY` in `index.ts`, which later seams reuse.

A session the runner began takes the run's trigger, `user`.

### Ajour's Chrome window (#1048, ADR 0032)

Lifecycle facts only, never a URL, a page title or anything a page shows
(ADR 0011).

- **`agent.browser`** is one Chrome, from its launch to its close.
  `agent_browser.launched_by` says what started it: `agent` (a tool call) or
  `user` (Settings). `launch_ms` is the time Chrome took to start.
  `close_reason` is `idle` (no agent held it and no window the user opened
  was left, for 15 minutes), `shutdown` (Ajour quit) or `browser_closed`
  (the user closed Chrome). `tool_call_count`, `open_count` and
  `client_count` count the browser tool calls, the times Settings showed the
  window, and the agent clients Ajour let drive it. A launch that fails ends
  `error` with `launch_failed`, and records the error without its message's
  paths.
- **`browser_mcp.request`** is one request to `/mcp/browser`, with
  `mcp.method`, `agent.client_id`, `browser_mcp.tool` (the tool's name when
  it is one of the bundled Playwright MCP's own tools, otherwise `other`,
  so a name a caller makes up is never recorded) and
  `browser_mcp.session_opened`. A request refused before Playwright sees it
  ends `refused` with its reason: `browser_origin` (a browser page's
  request), `token_missing`, `token_unknown` or `token_revoked`,
  `browser_not_allowed` (a client Ajour didn't let drive the browser, or
  one it withdrew), `unknown_session` (another client's session, or none),
  `not_driving` (a tool call while another task or chat holds the turn
  slot) and `protocol_error` (one the transport rejects). `browser_unavailable`
  is a request that comes while Ajour quits. `browser_not_allowed` also
  covers a request whose client Ajour withdrew while its body came in or
  its session opened.
- **`browser_mcp.sweep`** is the sweep, once at the local API's start, of
  the session folders an Ajour that crashed left in the temp folder.
  `browser_mcp.removed_folder_count` counts the folders it removed. It is a
  quiet noop when it removed none, and ends `error` when it couldn't read
  the temp folder or remove one, with the error's type and code, never a
  path.
- **`agent_browser.open`** is the Settings button. `agent_browser.started`
  is true when it started Chrome and false when it only showed it. It ends
  `refused` with `browser_mode` in My Chrome mode, `chrome_missing`
  without Chrome, and `browser_unavailable` while Ajour quits.
- A run's or a chat's end takes the browser back before it revokes the
  client, as its own cleanup step: `agent.run` and `agent.conversation`
  name a failure `withdraw_browser` in `cleanup.failed_steps`, and the
  revoke still runs.

### The renderer (#307)

The renderer creates its emitter at its first use. On desktop it reports the
launch the main process hands over in `window.ajourDesktop.runtime.launch`
(`LaunchContext`: `launch_id`, `app` and `device`), so every runtime reports
one launch. Each field is checked and falls back on its own: the web build,
or a main process that hands none over, makes its own launch ID, and the web
build reports the `web` channel. Each window load gets its own window ID.
The renderer knows neither the home folder nor the user data folder, so its
events keep an error's type and code but leave its message out. React and
Base UI replace their messages with a fixed sentence and a number in
production, so an error of theirs without a code of its own gets that
number as its code, such as `base-ui#31` (`errorIdentity` in
`packages/wide-events/lib/errors.ts`). Its sink
also passes on only the fields the catalog declares for each event, so a
field without a privacy class never leaves the renderer, whatever set it,
and a field holds only what the shared privacy filter allows it (see
[The local log file](#the-local-log-file)): an object or a function where a
value belongs is dropped, and counted in `dropped_field_count`. On desktop,
while main is writing the local log file, they go to it in batches
([The renderer's events](#the-local-log-file)); otherwise nowhere, unless a
developer sets `AJOUR_WIDE_EVENTS=console`.

- **Store commands.** `STORE_COMMANDS` in `apps/web/src/lib/local-store.ts`
  names every command of the local store but its reads, so a new command
  without a name fails to compile. A name may be picked from the arguments,
  as a pull request change is by its type, with a fallback name for a call
  it can't read. An entry may also read the command's own fields: `fields`
  from its arguments, before it runs, so a refused command keeps them, and
  `resultFields` from its result. Each is the catalog's field tree for the
  command's name with a function in place of each field, so a field the
  catalog doesn't declare fails to compile. Fields that need the state
  before and after come from `lib/store-command-fields.ts`.
  `lib/store-command-events.ts` runs each call as one `command` event:
  - the write path counts `store_write_count` and `store_write_bytes`, sets
    `store.revision_changed` when another window wrote since this one read,
    and records `refused` with `locked_week` or `stale_window` before the
    error leaves the command, so before it reaches the toast;
  - the Undo capture counts the records changed per local state list
    (`changed_project_count`, `changed_time_entry_count` and so on) and sets
    `store.undo_offered`;
  - a command that writes nothing ends `noop`, and one that writes twice
    counts two writes on its one event. Only the writes made while a command
    runs count as its own;
  - a revision hint that could not be saved counts
    `store_revision_hint_failure_count`.
  - Writes, bytes and records changed are counters, so a command that folds
    into another unit, such as a sync, adds them to that unit's event.
  - The same command inside an open one joins it instead of folding. The
    code around a command adds what only it knows with
    `runStoreCommandWith(key, args, extend)`, which runs the command it names
    by its key, so the fields can't land on another command's event: the
    settle's behaviour and comment length, the entry form's host, and
    whether Submit week showed the pace warning.
  - A workflow that awaits before its command opens the event first with
    `startStoreCommandFor(key)` and runs the command inside its `enter`, so
    another command's write meanwhile isn't counted as its own. A failure
    it attaches keeps a refusal already recorded. A move cancelled in its
    subitem or source state dialog ends `cancelled`; a connection's delete
    is one `connection.delete` with what it removed per kind, and `ok` once
    the local API deleted it.
  - `runWithUndo`, which only agent tools run their writes in, has the
    trigger `agent`. It takes the name of the outermost command running
    inside it when it first writes, and counts its change once.
  - A command that finds nothing to change, such as one on a record that
    doesn't exist, writes nothing and ends `noop`: a state whose values and
    lists hold the same records is not a write.
- **Folding across `await`.** Store commands are synchronous, so they fold
  into the unit on top of the scope stack. An async unit leaves the stack at
  its first `await`, and runs the store commands after it inside
  `unit.enter()`; a store command's own workflow uses the `enter` of
  `startStoreCommandFor`, which also counts its writes. A store command run
  outside it emits its own event.
- **`app.boot`** (`lib/app-boot.ts`) runs from loading the local state to
  the first render: the load path, the migrations applied, the desktop
  recovery's decision, reason and what a submitted week left out, the
  state's size and its records per collection. The recovery's writes count
  on it. A load that throws, or a first render that fails, ends it with the
  error.
- **`undo.restore`** is the Undo store command. A refused Undo says why:
  `expired`, `changed_since`, `two_running_entries`, `would_lock_week` or
  `has_dependents`.
- **`local_state.reload`** is another window's write, read from browser
  storage.
- **`preferences.update`** names the keys that changed, with their values
  when they are enums, numbers or booleans: user preferences through the
  store, and device UI settings through `lib/preference-events.ts`. A drag
  of the sidebar or a side panel records one change when it ends.
- **`app.error`** comes from `features/feedback/app-error-handler.ts`, the
  window's one handler for uncaught errors and unhandled rejections. That
  handler also shows a refused write as a toast, and the event then says
  `handled_by: toast` (else `none`). It names the store command that threw.
  An error event without an error, such as a ResizeObserver warning, is
  noise and emits nothing. A render error that the router's error page
  catches never reaches the window, so the React root's `onCaughtError`
  (`recordCaughtError`) records it, with `origin: error_boundary` and
  `handled_by: error_page`. The router renders the page again after each
  load, and each try that throws is one more event.

- **Local API calls** (#310). Every client function in `lib/app-api.ts`
  names its event in `APP_API_CLIENT`: the request event of the route it
  calls, so a new one fails to compile until it has a name. A call sends the
  active unit's `traceparent`, and adds to that unit's counters:
  `api_call_count`, `api_attempt_count` (retries included), `api_call_ms`
  and `api_failed_call_count`, which also counts a call whose answer failed
  its schema, not only one the API refused or never answered. A call made while no unit is active is its
  own unit, a `command` (or a `job` for a name only a job opens), with its
  method and status in `http`. A poll, such as the scheduler's tick, runs
  its calls in `asPoll` and records nothing. The active unit is the one on
  top of the scope when the call starts, so a job runs its calls inside its
  own `enter`, and a workflow that awaits captures its unit with
  `reentry()` and runs its later calls in it.
- **Background jobs** (#310). Each is one `job` event per run, `detached`,
  so one another unit started is its child span and still emits its own:
  - `backlog.sync`, `pull_request.sync`, `team.sync` and `project_source.sync`, in the client
    functions that run them, whoever calls them: the user from Settings,
    the scheduler (`schedule`), or a time entry saved on a synced item
    (`system`). The store commands that apply the answer fold into the job.
    A manual and a scheduled call of the same connection share one run.
    The scheduler's 30-second tick records nothing.
  - `time_sync.round`, each round of a time sync (#692), in
    `lib/time-sync.ts`, always `schedule`: `time_sync_round.trigger` says
    whether a store write, the check every 5 seconds (60 while the window
    is hidden), changes left over or a retry started it. Since #843,
    `has_cursor` says whether the round was a check, which sent the
    plugin's cursor and no changes, and `unchanged` whether the plugin
    answered that nothing changed there; such a check ends as a quiet
    noop (#844), which the local log file leaves out unless it took 2
    seconds or more, keeps nothing and never carries the cursor. A check whose full answer comes
    back after Ajour changed is dropped, with `discarded: inputs_changed`. A store write that leaves nothing to send starts no round,
    so the runner's own writes record nothing. The counts are those of the
    route's event, plus `waiting_count`, and since #694 `received_count`,
    the entries Ajour took from the listing, and `held_count`, the listed
    entries it holds for Sync review; no day, task, project or note. Since
    #696, `put_back_count` counts the upserts that sent Ajour's values back
    over an edit or a delete in a submitted week, and the renderer's
    `synced_count` leaves them out. A round that finds one to put back
    writes the store, so the next round goes 2 s later. A round that would
    change an entry the other system has first lists the window with no
    changes and plans again, with `listed_first`; its counts cover both
    calls.
  - `calendar.fetch`, for each fetch of `CalendarEventCache`: forced by
    Refresh (`user`) or not. A load the cache answers records nothing, by
    decision: the 30-second refresh would emit an event each time, so there
    is no fresh-from-cache field, which the #305 note on #310 had listed.
  - `backlog.write_source`, each item's pending write, with the settle ID
    that joins it to the settle, how long after the Undo window it went,
    and its result: `sent`, `failed`, `deferred` while its Undo window is
    open, or `superseded` by a newer write.
  - `comment.delete`, with Ajour's item ID and how long it waited. The
    comment's ID in its source stays out (ADR 0011).
  - The comment calls the user makes from the item page, which are their own
    `command` when no unit is active: `comment.list`, `comment.post`,
    `comment.edit`, `comment.react` and `mention.search` carry Ajour's item
    ID as `backlog_item.id`, never the item's ID in its source (ADR 0011).
    A call inside another unit, such as an agent's, leaves that unit's
    fields alone. A thread the cache answers is a `comment.list` command
    with `comment.cache_hit` true and no request, once per cached page even
    under React's StrictMode, which runs the effect twice in development. A
    load, of the newest page or an earlier one, has it false.
  - `settle_comment.send`, one per comment once its settle or snooze
    stands, and
    `agent_comment.send`, one per agent comment after its Undo window: the
    comment's length, never its text, and whether it was posted or kept as
    a draft, and why.
  - `agent_tool.call`, each tool call the bridge runs, a child of the local
    API's tool call span: how long it waited behind earlier calls, and
    whether its write left an Undo. Its writes fold into it, also those
    after an `await`, which the tools run through `reentry()`.
  - `mcp_bridge.connection`, each bridge stream from open to close, with the
    calls it carried and its reconnects. A stream the local API closed for
    good ends `disconnected`.
  - `pending_writes.flush`, the launch flush of what a session that quit
    during an Undo window left: how many of each kind. A launch that finds
    nothing ends it `noop`. Each send is its own job, a child span of the
    flush.
- **`route.change`** (`lib/route-events.ts`, through the router's events):
  one per navigation, from its start until its page rendered and its code
  loaded. It names the routes it left and reached by their IDs, which are
  patterns, never a parameter's value, with the app section, whether
  another navigation took over before the page rendered, as a redirect
  does, and the resolve, render and code chunk durations. A search or hash
  change records nothing. The first navigation is the `boot`'s.
- **The renderer's console calls are gone**, as are the local API's and
  the main process's. A failure they logged is on the event of the unit
  that failed, and the code standards' consistency checks, which CI runs,
  find any `console.` call left in runtime code.

### The desktop main process

The main process (#308) makes the launch context at launch, with
`createLaunchContext` in `apps/desktop/electron/main-events.cjs`: a new
`launch_id`, the version, the channel (`dev` unpackaged, else `nightly` or
`stable` from the version), the commit and the device. Its shape is the
package's `LaunchContext`. It hands it over twice:

- to the local API, through `startAppApiServer`'s `launch` option
  (`apiLaunchOf`);
- to the renderer, as `window.ajourDesktop.runtime.launch`, through the
  runtime info the preload asks for.

The packaged build's commit comes from electron-builder, which writes
`buildCommit` into the packaged `package.json`: `AJOUR_BUILD_COMMIT`, or the
checked-out commit. An unpackaged run reports none.

The main process loads the package the way it loads the local API: it
imports its TypeScript entry points, from the repository or from the
packaged internal API runtime. That import is asynchronous, so `events` is a
stand-in from main.cjs's first lines: it records units with their own times
and replays them on the real emitter once the package loads, in the order
things happened. The active unit lives in one AsyncLocalStorage from before
the load to after, so `current()` finds it and a unit started inside another
folds into it either side of the load. `events.ready` resolves once the
package loaded or failed to: every exit path waits for it within the quit's
10 seconds (the refused lock, `before-quit`, and update preparation, since
the installer's quit skips `before-quit`'s wait). The scrubber replaces the
home directory and the user data path in every error message.

Units that are never part of the work that happens to be active, such as
`app.quit`, crashes, `window.load`, `window.navigate` and the update jobs,
start `detached`: a menu Quit is its own event, not a step of the menu
item's.

| Event                                                                                                                              | Where                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| every IPC channel's event                                                                                                          | `createIpcListeners` in `ipc-listeners.cjs`, named from `IPC_CHANNELS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `app.launch`                                                                                                                       | from the process start until the window has loaded, with each phase's duration, why the local API could not start, and the load's outcome. Packaged builds add the version the previous launch ran, from `last-launch.json` in user data, which they write once the window has loaded                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `app.quit`                                                                                                                         | `before-quit`, with the updater and the local API stop, ended before the process exits. Its trigger: the last window closed, the menu's Quit (the app menu's item calls `quitFromMenu`, and the title bar clicks it), the tray menu's Quit (`tray`), `os` (a Windows session end, recorded then since `before-quit` never comes; a macOS or Linux shutdown through `powerMonitor`), an update install (cancelled if it does not install), a recovery dialog or a failed start. Anything else is `other`, by the `system`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `app.second_launch`, `app.lock_refused`                                                                                            | `second-instance`, and the second process just before it quits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `window.load`, `window.unresponsive`, `process.gone` (renderer)                                                                    | `watchWindow` in `window-recovery.cjs`: a unit that leads to a dialog ends with its answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `process.gone` (GPU, utility)                                                                                                      | `child-process-gone`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `plugin_renderer.open`, `plugin_renderer.close`, `plugin_renderer.blocked`, `plugin_sandbox.off`, `process.gone` (plugin renderer) | `plugin-renderer-runtime.cjs`: a plugin renderer opening, until its process passed the sandbox check; one that had opened closing, with why (idle, a timeout, its memory ceiling, its process gone, a failed load, a package change, plugins off or a quit), its life and its last memory sample; each way out its sandbox closed, by its kind only, never where it led; plugins turned off on this computer, by cause; a plugin renderer that ended, with its plugin. `plugin_renderer.call` is the event of its page's one IPC channel                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `plugin_renderer.sweep`                                                                                                            | `plugin-renderer-sweep.cjs`, right after the single-instance lock, only when the last session left a record of plugin renderers: how many it ended, found gone, or left alone because another program holds the id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `app.error`                                                                                                                        | an uncaught exception (`uncaughtExceptionMonitor`), an unhandled rejection, which keeps Node's warning, or a startup that failed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `window.navigate`                                                                                                                  | `will-navigate` and the window open handler: the scheme only, never the URL                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `catalog.refresh`                                                                                                                  | each refresh, at launch, on its interval, asked for, or with a check for Ajour's own update (trigger `update_check`). The refresh never rejects, so `plugin-catalog.cjs` records its outcome on it: counts of the plugin sources read, cached, unreachable, signed, unsigned and blocked, never a source\'s address                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `update.check`, `update.install`                                                                                                   | `automatic-update.cjs`, on the IPC event that asked, or as its own job. One install is one event: an updater error lands on it, where the install was. After the handoff it stays open until the app quits for the installer (`will-quit`), or for the quit's 10 seconds, since electron-updater reports an installer that fails to start later. `update.handoff` says which: `app_quit`, `installer_failed`, or `timed_out`, which ends the event as a `timeout`. It records only the offered release's version                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `plugin.install`, `plugin.uninstall`, `catalog.configure`, `dev_plugins.configure`                                                 | their IPC handlers in main.cjs. An install's result comes from `pluginInstallResultOf` in `plugin-install.cjs`, from the error's code only: the local API's installer marks every archive-validation error `invalid_archive` (bad tar or gzip, a missing or unparseable manifest, a failed schema, a missing entrypoint, the size and entry limits; `INVALID_PLUGIN_ARCHIVE` in `apps/api/src/plugin-package.ts`), picking an archive here marks one too, the catalog marks `not_available`, an unsigned install while unsigned installs are off is `unsigned_not_allowed` (`confirmUnsignedInstall` in main.cjs, which also records `plugin.signed`), and the plugin host marks an install it refuses while plugin operations run `busy` (`PLUGIN_HOST_BUSY` in `apps/api/src/plugin-host.ts`). A Node system error is the archive's fault only on a path inside the extraction folder (a manifest or entrypoint the archive lacks, an entry tar cannot write); opening the staged archive, reaching the extraction folder itself, and a full, locked or busy disk anywhere are `failed`, as is anything else |
| `context_menu.show`                                                                                                                | the picked id only when it is one of the renderer's object actions (`OBJECT_ACTION_IDS` in `context-menu.cjs`), else `other`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `window_capture.list`, `window_capture.choose_app`, `window_capture.capture`, `notice.show`                                        | `window-capture.cjs` and `system-notices.cjs`: how many windows a picker listed, whether an app was chosen, a capture by its reason (`locked`, `not_found`, `launch_refused`, `launch_failed`, `unsupported_system`, `unverified`, and for the keys pressed first `invalid_keys`, `not_in_front` (the window never came in front within 2 s), `focus_lost`, `no_permission`, `keys_failed`), whether it launched or restored the app, how many keys it pressed before the capture (`keys`, #1046) and after it (`keys_after`), why the keys after failed (`keys_after_failure`: `locked`, `unverified`, `not_found`, `not_in_front`, `focus_lost`, `no_permission` or `keys_failed`, which never fail the capture) and the image size; a run notice by its outcome and whether the system showed it. Never a window title, an app path, which keys, the image, a task name or the notice text                                                                                                                                                                                                                  |
| `logs.status`, `logs.configure`, `logs.delete_all`, `logs.open_folder`, `logs.sweep`                                               | `local-logs.cjs`: the local log file's IPC channels, with its state, the settings saved and what a deletion removed; and each retention sweep, at launch, hourly or when a limit changes, with what it deleted and what is left. Never a path. Both `logs.status` and `logs.sweep` count what the renderer forwarded since launch, in `logs.forwarded`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `logs.query`, `logs.trace`, `logs.actions`, `logs.aggregate`, `logs.tail`                                                          | `local-log-query.cjs`: the diagnostics viewer's reads of the local log file (#442), with the day files read, the days the range asked for that had no file, the lines that weren't events, and how many events or actions matched and came back. Never the filter, a path or what was answered. `invalid_query` refuses a filter outside its closed shape. `logs.tail` starts or stops a tail; what a tail delivers emits nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `wide_events.forward`                                                                                                              | a batch of the renderer's events main did not take: from a sender other than the active window, or a call that failed. A batch it takes emits nothing (`record: "failures"`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `local_state.recover`                                                                                                              | counts only the persisted collections `RECORD_COLLECTIONS` names, never a key the file chose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Every IPC channel registers through one wrapper, `createIpcListeners`, with
`handle` for `invoke`, `onMessage` for one-way messages and `answerSync` for
`sendSync`. Each call is one `ipc` event with the channel, its mode and
whether the sender was accepted. A call from a window other than the active
one throws `refusedSender(…)`, and its event ends `refused` with
`foreign_sender`, not `error`. The renderer may pass `{ traceparent }` as a
call's last argument; the wrapper takes it off and the event joins the
renderer's trace. The listener adds its own fields through
`events.current()`. One channel, `ajour:forward-wide-events`, records only
its failures (`record: "failures"`): a call it accepts and that succeeds
emits nothing, so forwarding the renderer's events never adds an event per
batch (see [The local log file](#the-local-log-file)). A `record` on any other channel throws when it registers. A plugin page's call
(`ajour:plugin-renderer`) can end as a quiet noop instead, which the file
leaves out: see [Quiet noops](#quiet-noops). A channel missing from
`IPC_CHANNELS`, or registered the wrong way, fails `just typecheck`: the
wrapper's methods take only the table's channels of their mode, and the
desktop typecheck checks main.cjs. It also throws when it registers.

The local API's stop, split into the agent runner and the plugins with the
operations still running, is the local API's own `api.stop` (#306), not
`app.quit`'s. `api.agent_runner_ms` is the agent runner's stop, from the
drain's start, and `api.browser_ms` the close of Ajour's Chrome window after
it (ADR 0032). A server that closes without a stop closes them too, and
records a failure as an `api.stop` of its own.

## The catalog

Every event of the catalog (`packages/wide-events/lib/ajour-catalog.ts`,
with the renderer's entries from `renderer-catalog.ts`), the kinds it
allows, and what emits it:

- a **route** of the local API (`ROUTES`);
- a **plugin method**, whose plugin run is named from the plugin host's or
  the schema host's table;
- an **IPC channel** of the main process (`IPC_CHANNELS`);
- a renderer **store command** (`STORE_COMMANDS`);
- a **client call** the renderer makes when no unit is active
  (`APP_API_CLIENT`);
- the **local API**, the **main process** or the **renderer**, which start
  the unit by its name: a job, a lifecycle unit, a crash or a navigation.

The catalog audit (`apps/web/src/lib/wide-events-audit.test.ts`) builds this
table from the code and fails when a row differs. It also checks that each
table names catalog events its seam may open, that every entry is emitted
and asserted by a test, and it runs every store command, route and IPC
channel to read the event each emits.

| Event                                | Kinds                                   | Emitted by                                       |
| ------------------------------------ | --------------------------------------- | ------------------------------------------------ |
| `activity.list`                      | command, request, plugin_operation      | route, plugin method, client call                |
| `agent.browser`                      | job                                     | local API                                        |
| `agent.conversation`                 | job                                     | local API                                        |
| `agent.run`                          | job                                     | local API                                        |
| `agent.session`                      | job                                     | local API                                        |
| `agent.turn`                         | job                                     | local API                                        |
| `agent_browser.open`                 | command, request                        | route, client call                               |
| `agent_chat.turn`                    | request, command, job                   | route, client call                               |
| `agent_client.create`                | command, request                        | route, client call                               |
| `agent_client.revoke`                | command, request                        | route, client call                               |
| `agent_comment.send`                 | job                                     | renderer                                         |
| `agent_instructions.apply`           | ipc                                     | IPC channel                                      |
| `agent_instructions.list`            | ipc                                     | IPC channel                                      |
| `agent_instructions.preview`         | ipc                                     | IPC channel                                      |
| `agent_run.start`                    | command, request                        | route, client call                               |
| `agent_run.status`                   | request                                 | route                                            |
| `agent_run.stop`                     | command, request                        | route, client call                               |
| `agent_runner.configure`             | command, request                        | route, client call                               |
| `agent_runner.status`                | command, request                        | route, client call                               |
| `agent_session.dismiss`              | command, request                        | route, client call                               |
| `agent_session.mark_seen`            | command, request                        | route, client call                               |
| `agent_task.configure`               | command, request                        | route, client call                               |
| `agent_tool.call`                    | request, job                            | local API, renderer                              |
| `agent_turn.cancel`                  | command, request                        | route, client call                               |
| `api.health`                         | request                                 | route                                            |
| `api.request`                        | request                                 | local API                                        |
| `api.start`                          | lifecycle                               | local API                                        |
| `api.stop`                           | lifecycle                               | local API                                        |
| `app.boot`                           | lifecycle                               | renderer                                         |
| `app.error`                          | crash                                   | local API, main process, renderer                |
| `app.launch`                         | lifecycle                               | main process                                     |
| `app.lock_refused`                   | lifecycle                               | main process                                     |
| `app.menu_model`                     | ipc                                     | IPC channel                                      |
| `app.quit`                           | lifecycle                               | main process                                     |
| `app.runtime_info`                   | ipc                                     | IPC channel                                      |
| `app.second_launch`                  | lifecycle                               | main process                                     |
| `assignee.search`                    | command, request, plugin_operation      | route, plugin method, client call                |
| `backlog.apply_updates`              | command                                 | store command                                    |
| `backlog.archive_context`            | command                                 | store command                                    |
| `backlog.archive_done`               | command                                 | store command                                    |
| `backlog.create_in_source`           | command, request, plugin_operation      | route, plugin method, client call                |
| `backlog.keep_agent_created`         | command                                 | store command                                    |
| `backlog.process_profiles_update`    | command                                 | store command                                    |
| `backlog.sort`                       | command                                 | store command                                    |
| `backlog.sync`                       | job, request, plugin_operation          | route, plugin method, client call, renderer      |
| `backlog.write_source`               | job, request, plugin_operation          | route, plugin method, client call, renderer      |
| `backlog_import.commit`              | command, request                        | route, store command, client call                |
| `backlog_import.dismiss`             | command, request                        | route, client call                               |
| `backlog_import.list`                | command, request                        | route, client call                               |
| `backlog_import.restore`             | command, request                        | route, client call                               |
| `backlog_import.select`              | command, request                        | route, client call                               |
| `backlog_import.stage`               | command, request                        | route                                            |
| `backlog_item.apply_timelog`         | command                                 | store command                                    |
| `backlog_item.archive`               | command                                 | store command                                    |
| `backlog_item.change_source_state`   | command                                 | store command                                    |
| `backlog_item.complete_source_write` | command                                 | store command                                    |
| `backlog_item.create`                | command                                 | store command                                    |
| `backlog_item.delete`                | command                                 | store command                                    |
| `backlog_item.fail_source_write`     | command                                 | store command                                    |
| `backlog_item.hold_edit`             | command                                 | store command                                    |
| `backlog_item.move`                  | command                                 | store command                                    |
| `backlog_item.open`                  | command                                 | store command                                    |
| `backlog_item.pin`                   | command                                 | store command                                    |
| `backlog_item.reorder`               | command                                 | store command                                    |
| `backlog_item.requeue_source_write`  | command                                 | store command                                    |
| `backlog_item.resolve_description`   | command                                 | store command                                    |
| `backlog_item.resolve_estimate`      | command                                 | store command                                    |
| `backlog_item.restore`               | command                                 | store command                                    |
| `backlog_item.return`                | command                                 | store command                                    |
| `backlog_item.review_held_edit`      | command                                 | store command                                    |
| `backlog_item.save_description`      | command                                 | store command                                    |
| `backlog_item.send_source_write`     | command                                 | store command                                    |
| `backlog_item.settle`                | command                                 | store command                                    |
| `backlog_item.snooze`                | command                                 | store command                                    |
| `backlog_item.unpin`                 | command                                 | store command                                    |
| `backlog_item.unsettle`              | command                                 | store command                                    |
| `backlog_item.unsnooze`              | command                                 | store command                                    |
| `backlog_item.update`                | command                                 | store command                                    |
| `backlog_item.write_at_once`         | command                                 | store command                                    |
| `backlog_item.write_to_source`       | command                                 | store command                                    |
| `browser_mcp.request`                | request                                 | local API                                        |
| `browser_mcp.sweep`                  | job                                     | local API                                        |
| `calendar.fetch`                     | job, request, plugin_operation          | route, plugin method, client call, renderer      |
| `catalog.add_source`                 | command, ipc                            | IPC channel                                      |
| `catalog.configure`                  | command, ipc                            | IPC channel                                      |
| `catalog.get`                        | ipc                                     | IPC channel                                      |
| `catalog.get_settings`               | ipc                                     | IPC channel                                      |
| `catalog.inspect_source`             | ipc                                     | IPC channel                                      |
| `catalog.refresh`                    | job                                     | main process                                     |
| `catalog.remove_source`              | command, ipc                            | IPC channel                                      |
| `cli_command.follow`                 | job                                     | main process                                     |
| `cli_command.get_state`              | ipc                                     | IPC channel                                      |
| `cli_command.install`                | command, ipc                            | IPC channel                                      |
| `cli_command.path_broadcast`         | job                                     | main process                                     |
| `cli_command.remove`                 | command, ipc                            | IPC channel                                      |
| `cli_command.wsl_add`                | ipc                                     | IPC channel                                      |
| `cli_command.wsl_remove`             | ipc                                     | IPC channel                                      |
| `comment.delete`                     | job, request, plugin_operation          | route, plugin method, client call, renderer      |
| `comment.edit`                       | command, request, plugin_operation      | route, plugin method, client call                |
| `comment.list`                       | command, request, plugin_operation      | route, plugin method, client call, renderer      |
| `comment.post`                       | command, request, plugin_operation      | route, plugin method, client call                |
| `comment.react`                      | command, request, plugin_operation      | route, plugin method, client call                |
| `connection.delete`                  | command, request                        | route, store command, client call                |
| `connection.remove_secrets`          | command, request                        | route, client call                               |
| `connection.save`                    | command, request, plugin_operation      | route, plugin method, client call                |
| `context_menu.show`                  | ipc                                     | IPC channel                                      |
| `deck.ask`                           | command, request                        | route, client call                               |
| `deck.chat`                          | command, request                        | route, client call                               |
| `deck.clone_choose`                  | command, request, ipc                   | route, IPC channel, client call                  |
| `deck.clone_forget`                  | command, request                        | route, client call                               |
| `deck.clone_kept`                    | job                                     | local API                                        |
| `deck.clone_suggestions`             | command, request                        | route, client call                               |
| `deck.clones`                        | command, request                        | route, client call                               |
| `deck.comment_submission_prepare`    | command                                 | store command                                    |
| `deck.consent`                       | command, request                        | route, client call                               |
| `deck.consent_revoke`                | command, request                        | route, client call                               |
| `deck.consents`                      | command, request                        | route, client call                               |
| `deck.draft_comment_add`             | command                                 | store command                                    |
| `deck.draft_comment_edit`            | command                                 | store command                                    |
| `deck.draft_comment_remove`          | command                                 | store command                                    |
| `deck.draft_review_complete`         | command                                 | store command                                    |
| `deck.draft_review_discard`          | command                                 | store command                                    |
| `deck.draft_review_refresh`          | command                                 | store command                                    |
| `deck.guide_build`                   | job                                     | local API                                        |
| `deck.guide_read`                    | command, request                        | route, client call                               |
| `deck.guide_revert`                  | command, request                        | route, client call                               |
| `deck.open`                          | command, request                        | route, client call                               |
| `deck.preload`                       | request, job                            | route, client call, renderer                     |
| `deck.regroup`                       | command, request                        | route, client call                               |
| `deck.review_bots_update`            | command                                 | store command                                    |
| `deck.review_clone`                  | job                                     | local API                                        |
| `deck.review_clones_clear`           | request, command                        | route, client call                               |
| `deck.review_clones_open`            | request, command                        | route, client call                               |
| `deck.review_facts`                  | command, job, request                   | route, client call                               |
| `deck.review_head`                   | job, request                            | route, client call                               |
| `deck.review_policy_update`          | command                                 | store command                                    |
| `deck.review_submission_complete`    | command                                 | store command                                    |
| `deck.review_submission_prepare`     | command                                 | store command                                    |
| `deck.sections_update`               | command                                 | store command                                    |
| `deck.since_review`                  | command, request                        | route, client call                               |
| `deck.storage_clear`                 | request, command                        | route, client call                               |
| `deck.storage_open_kept`             | request, command                        | route, client call                               |
| `deck.storage_read`                  | request, command                        | route, client call                               |
| `deck.storage_update`                | request, command                        | route, client call                               |
| `deck.viewed_files_adopt`            | command                                 | store command                                    |
| `deck.viewed_marks_refresh`          | command                                 | store command                                    |
| `deck.viewed_marks_set`              | command                                 | store command                                    |
| `description.read`                   | command, request, plugin_operation      | route, plugin method, client call                |
| `description.write`                  | command, request, plugin_operation      | route, plugin method, client call                |
| `dev_plugins.configure`              | command, ipc                            | IPC channel                                      |
| `dev_plugins.get_settings`           | ipc                                     | IPC channel                                      |
| `edit.run`                           | ipc                                     | IPC channel                                      |
| `event_rule.forget`                  | command                                 | store command                                    |
| `event_rule.hide`                    | command                                 | store command                                    |
| `handoff.adopt`                      | request, command                        | route, client call                               |
| `handoff.close`                      | request, plugin_operation, command      | route, plugin method, client call                |
| `handoff.connections_read`           | request, job                            | route, client call                               |
| `handoff.connections_update`         | request, command                        | route, client call                               |
| `handoff.detect`                     | request, plugin_operation, job, command | route, plugin method, client call                |
| `handoff.dismiss_thread`             | request, command                        | route, client call                               |
| `handoff.hook`                       | request                                 | local API                                        |
| `handoff.list`                       | request, job                            | route, client call                               |
| `handoff.open`                       | request, plugin_operation, job, command | route, client call                               |
| `handoff.refresh`                    | request, plugin_operation, job, command | route, plugin method, client call, local API     |
| `handoff.remove`                     | request, plugin_operation, job, command | route, client call                               |
| `handoff.start`                      | request, plugin_operation, job, command | route, plugin method, client call                |
| `handoff.templates_read`             | request, job                            | route, client call                               |
| `handoff.templates_update`           | request, command                        | route, client call                               |
| `handoff.threads`                    | request, plugin_operation, job          | route, plugin method, client call                |
| `handoff.tools_read`                 | request, job                            | route, client call                               |
| `handoff.tools_update`               | request, command                        | route, client call                               |
| `handoff.visibility`                 | request, job                            | route, client call                               |
| `item_type.describe`                 | command, request, plugin_operation      | route, plugin method, client call                |
| `local_state.recover`                | ipc                                     | IPC channel                                      |
| `local_state.reload`                 | job                                     | renderer                                         |
| `logs.actions`                       | ipc                                     | IPC channel                                      |
| `logs.aggregate`                     | ipc                                     | IPC channel                                      |
| `logs.configure`                     | command, ipc                            | IPC channel                                      |
| `logs.delete_all`                    | command, ipc                            | IPC channel                                      |
| `logs.open_folder`                   | ipc                                     | IPC channel                                      |
| `logs.query`                         | ipc                                     | IPC channel                                      |
| `logs.status`                        | ipc                                     | IPC channel                                      |
| `logs.sweep`                         | job                                     | main process                                     |
| `logs.tail`                          | ipc                                     | IPC channel                                      |
| `logs.trace`                         | ipc                                     | IPC channel                                      |
| `mcp.configure`                      | command, request                        | route, client call                               |
| `mcp.request`                        | request                                 | local API                                        |
| `mcp.status`                         | command, request                        | route, client call                               |
| `mcp_bridge.claim`                   | command, request                        | route, client call                               |
| `mcp_bridge.connection`              | job, request                            | route, renderer                                  |
| `mcp_bridge.result`                  | command, request                        | route, client call                               |
| `mention.search`                     | command, request, plugin_operation      | route, plugin method, client call                |
| `menu.run_item`                      | ipc                                     | IPC channel                                      |
| `notice.show`                        | ipc                                     | IPC channel                                      |
| `pending_writes.flush`               | job                                     | renderer                                         |
| `plugin.activate`                    | command, request                        | route, client call                               |
| `plugin.install`                     | command, ipc                            | IPC channel                                      |
| `plugin.list`                        | command, request                        | route, client call                               |
| `plugin.open`                        | job                                     | local API                                        |
| `plugin.process`                     | job                                     | local API                                        |
| `plugin.process_read`                | command, request                        | route, client call                               |
| `plugin.process_update`              | command, request                        | route, client call                               |
| `plugin.remove_data`                 | command, request                        | route, client call                               |
| `plugin.request`                     | job                                     | local API                                        |
| `plugin.resume`                      | command, request                        | route, client call                               |
| `plugin.runtime_update`              | command, request                        | route, client call                               |
| `plugin.suspended`                   | lifecycle                               | local API                                        |
| `plugin.uninstall`                   | command, ipc                            | IPC channel                                      |
| `plugin_renderer.blocked`            | navigation                              | main process                                     |
| `plugin_renderer.call`               | ipc                                     | IPC channel                                      |
| `plugin_renderer.close`              | lifecycle                               | main process                                     |
| `plugin_renderer.open`               | lifecycle                               | main process                                     |
| `plugin_renderer.sweep`              | lifecycle                               | main process                                     |
| `plugin_sandbox.off`                 | lifecycle                               | main process                                     |
| `plugin_system.toggle`               | command, request                        | route, client call                               |
| `preferences.update`                 | command                                 | store command, renderer                          |
| `process.gone`                       | crash                                   | main process                                     |
| `project.archive`                    | command                                 | store command                                    |
| `project.create`                     | command                                 | store command                                    |
| `project.export`                     | command, request, plugin_operation      | route, plugin method, client call                |
| `project.favorite`                   | command                                 | store command                                    |
| `project.import`                     | command, request, plugin_operation      | route, plugin method, store command, client call |
| `project.reorder`                    | command                                 | store command                                    |
| `project.restore`                    | command                                 | store command                                    |
| `project.share`                      | command                                 | store command                                    |
| `project.unshare`                    | command                                 | store command                                    |
| `project.update`                     | command                                 | store command                                    |
| `project_source.answer_waiting`      | command                                 | store command                                    |
| `project_source.apply_sync`          | command                                 | store command                                    |
| `project_source.resolve_held`        | command                                 | store command                                    |
| `project_source.sync`                | job, request, plugin_operation          | route, plugin method, client call, renderer      |
| `pull_request.apply_edit`            | command                                 | store command                                    |
| `pull_request.apply_merge`           | command                                 | store command                                    |
| `pull_request.apply_sync`            | command                                 | store command                                    |
| `pull_request.browse`                | command, request, plugin_operation      | route, plugin method                             |
| `pull_request.change`                | command                                 | store command                                    |
| `pull_request.comment`               | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.delete_comment`        | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.load`                  | command, request, plugin_operation      | route, plugin method                             |
| `pull_request.load_checks`           | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.load_conversation`     | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.load_file`             | command, request, plugin_operation      | route, plugin method                             |
| `pull_request.load_files`            | command, request, plugin_operation      | route, plugin method                             |
| `pull_request.load_tickets`          | command, request, plugin_operation      | route, plugin method                             |
| `pull_request.load_versions`         | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.mark_file_viewed`      | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.merge`                 | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.open`                  | command                                 | store command                                    |
| `pull_request.remember_review`       | command                                 | store command                                    |
| `pull_request.reply`                 | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.resolve_thread`        | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.settle`                | command                                 | store command                                    |
| `pull_request.snooze`                | command                                 | store command                                    |
| `pull_request.submit_review`         | command, request, plugin_operation      | route, plugin method, client call                |
| `pull_request.sync`                  | job, request, plugin_operation          | route, plugin method, client call, renderer      |
| `pull_request.unsettle`              | command                                 | store command                                    |
| `pull_request.unsnooze`              | command                                 | store command                                    |
| `pull_request.update`                | command, request, plugin_operation      | route, plugin method, client call                |
| `question.answer`                    | command, request                        | route, client call                               |
| `repository_folder.add`              | request, command                        | route                                            |
| `repository_folder.choose`           | ipc                                     | IPC channel                                      |
| `repository_folder.list`             | request, command                        | route, client call                               |
| `repository_folder.remove`           | request, command                        | route, client call                               |
| `repository_folder.use`              | request, command                        | route, client call                               |
| `review_bot.guard`                   | job, request                            | route, client call                               |
| `review_bot.send`                    | command, job, request                   | route, client call                               |
| `route.change`                       | navigation                              | renderer                                         |
| `scheduled_task.add`                 | request, command                        | route, client call                               |
| `scheduled_task.claim`               | request, command, job                   | route, client call                               |
| `scheduled_task.end`                 | request, command, job                   | route, client call                               |
| `scheduled_task.list`                | request, command, job                   | route, client call                               |
| `scheduled_task.remove`              | request, command                        | route, client call                               |
| `scheduled_task.undo`                | request, command                        | route, client call                               |
| `scheduled_task.update`              | request, command                        | route, client call                               |
| `schema.list`                        | command, request                        | route, client call                               |
| `settle_comment.send`                | job                                     | renderer                                         |
| `settle_rule.set`                    | command                                 | store command                                    |
| `source_state.list`                  | command, request, plugin_operation      | route, plugin method, client call                |
| `source_state.update`                | command, request                        | route, client call                               |
| `storage.load`                       | lifecycle                               | local API                                        |
| `suggestion.add`                     | command                                 | store command                                    |
| `suggestion.dismiss`                 | command                                 | store command                                    |
| `task.archive`                       | command                                 | store command                                    |
| `task.create`                        | command                                 | store command                                    |
| `task.favorite`                      | command                                 | store command                                    |
| `task.import`                        | command                                 | store command                                    |
| `task.merge`                         | command                                 | store command                                    |
| `task.pin`                           | command                                 | store command                                    |
| `task.reorder`                       | command                                 | store command                                    |
| `task.restore`                       | command                                 | store command                                    |
| `task.update`                        | command                                 | store command                                    |
| `team.apply_sync`                    | command                                 | store command                                    |
| `team.create`                        | command, request, plugin_operation      | route, plugin method, store command, client call |
| `team.resolve_arrival`               | command                                 | store command                                    |
| `team.sync`                          | job, request, plugin_operation          | route, plugin method, client call, renderer      |
| `terminal.read`                      | ipc                                     | IPC channel                                      |
| `terminal.update`                    | ipc                                     | IPC channel                                      |
| `time_entry.commit`                  | command                                 | store command                                    |
| `time_entry.continue`                | command                                 | store command                                    |
| `time_entry.create`                  | command                                 | store command                                    |
| `time_entry.delete`                  | command                                 | store command                                    |
| `time_entry.discard`                 | command                                 | store command                                    |
| `time_entry.drop`                    | command                                 | store command                                    |
| `time_entry.duplicate`               | command                                 | store command                                    |
| `time_entry.move`                    | command                                 | store command                                    |
| `time_entry.paste`                   | command                                 | store command                                    |
| `time_entry.reorder`                 | command                                 | store command                                    |
| `time_entry.start`                   | command                                 | store command                                    |
| `time_entry.stop`                    | command                                 | store command                                    |
| `time_entry.uncommit`                | command                                 | store command                                    |
| `time_entry.update`                  | command                                 | store command                                    |
| `time_sync.apply_round`              | command                                 | store command                                    |
| `time_sync.reconcile`                | command                                 | store command                                    |
| `time_sync.round`                    | job, request, plugin_operation          | route, plugin method, client call, renderer      |
| `timeline.commit`                    | command                                 | store command                                    |
| `timeline.dismiss`                   | command                                 | store command                                    |
| `timeline.import`                    | command                                 | store command                                    |
| `timeline.save_rule`                 | command                                 | store command                                    |
| `timeline.update`                    | command                                 | store command                                    |
| `timesheet_import.commit`            | command                                 | store command                                    |
| `timesheet_import.dismiss`           | command                                 | store command                                    |
| `timesheet_import.stage`             | command                                 | store command                                    |
| `tray.panel_command`                 | ipc                                     | IPC channel                                      |
| `tray.set_state`                     | ipc                                     | IPC channel                                      |
| `undo.expire`                        | command                                 | store command                                    |
| `undo.group`                         | command                                 | store command                                    |
| `undo.restore`                       | command                                 | store command                                    |
| `unsigned_plugins.process_toggle`    | command, request                        | route, client call                               |
| `unsigned_plugins.toggle`            | command, request                        | route, client call                               |
| `update.check`                       | command, job, ipc                       | IPC channel, main process                        |
| `update.get_state`                   | ipc                                     | IPC channel                                      |
| `update.install`                     | command, ipc, job                       | IPC channel, main process                        |
| `update.open_release`                | command, ipc                            | IPC channel                                      |
| `update.release_notes`               | ipc                                     | IPC channel                                      |
| `vault.retry`                        | command, request                        | route, client call                               |
| `week.prompt_commit`                 | command                                 | store command                                    |
| `week.reopen`                        | command                                 | store command                                    |
| `week.submit`                        | command                                 | store command                                    |
| `wide_events.forward`                | ipc                                     | IPC channel                                      |
| `window.configure`                   | command, ipc                            | IPC channel                                      |
| `window.get_settings`                | ipc                                     | IPC channel                                      |
| `window.load`                        | lifecycle                               | main process                                     |
| `window.navigate`                    | navigation                              | main process                                     |
| `window.set_theme`                   | ipc                                     | IPC channel                                      |
| `window.unresponsive`                | crash                                   | main process                                     |
| `window_capture.capture`             | ipc                                     | IPC channel                                      |
| `window_capture.choose_app`          | ipc                                     | IPC channel                                      |
| `window_capture.list`                | ipc                                     | IPC channel                                      |
| `workflow_state.auto_map`            | command                                 | store command                                    |
| `workflow_state.create`              | command                                 | store command                                    |
| `workflow_state.delete`              | command                                 | store command                                    |
| `workflow_state.map`                 | command                                 | store command                                    |
| `workflow_state.move`                | command                                 | store command                                    |
| `workflow_state.set_write_rule`      | command                                 | store command                                    |
| `workflow_state.update`              | command                                 | store command                                    |
| `worktree.clean_up`                  | request, command                        | route, client call                               |
| `worktree.create`                    | job                                     | local API                                        |
| `worktree.delete`                    | request, command                        | route, client call                               |
| `worktree.delete_preview`            | request, job                            | route, client call                               |
| `worktree.discard`                   | job                                     | local API                                        |
| `worktree.forget`                    | request, command                        | route, client call                               |
| `worktree.keep`                      | job                                     | local API                                        |
| `worktree.list`                      | request, job                            | route, client call                               |
| `worktree.list_branches`             | request, job                            | route, client call                               |
| `worktree.list_for_item`             | request, job                            | route, client call                               |
| `worktree.open`                      | request, command                        | route, client call                               |
| `worktree.project_settings_read`     | request, job                            | route, client call                               |
| `worktree.project_settings_update`   | request, command                        | route, client call                               |
| `worktree.resolve_source`            | job                                     | local API                                        |
| `worktree.settings_read`             | request, job                            | route, client call                               |
| `worktree.settings_update`           | request, command                        | route, client call                               |
| `worktree.status`                    | request, job                            | route, client call                               |

Handoff start, refresh and remove events record ids, tool and counts only.
The handoff privacy canary marks prompts, titles, item keys and URLs, native
state, branches and links, then starts, refreshes and removes through the real
local API. None of that content belongs to an event. Visibility and list are
small request units; each scheduled refresh batch is one job.

Opening an item asks for found threads with one `handoff.threads` request,
which records how many listings ran (`handoff.listed`), how many failed
(`handoff.failed`) and how many threads it offers (`handoff.count`). Each
listing a tool runs is its own `handoff.threads` plugin operation, which holds
why it failed; a listing answered from the last few minutes runs none. The
request refuses with `handoff_refused` an item named with a project none of its
handoffs is in.
A handoff whose tool doesn't follow state (`started`) is never read: the tick,
Refresh all and hooks skip it and open no `handoff.refresh` event, and a
refresh of that one handoff is a `handoff.refresh` request refused with
`handoff_refused`.
Close (#850) is one `handoff.close` request, which records the plugin, the
handoff's id and tool, and, once the tool closed the thread, `handoff.closes`:
`archive` or `delete`. It refuses with `handoff_refused` a tool that doesn't
close threads, a plugin that can't run, and the tool's own refusal, which its
`handoff.close` plugin operation holds as `plugin_error`.
`handoff.adopt` records the plugin, tool and new handoff id, and refuses with
`handoff_refused`, or `tool_off` for a tool turned off; `handoff.dismiss_thread` records the plugin and tool. None
records a thread's title or id, the item's keys, or a folder. The privacy canary
lists, links and dismisses marked threads through the real local API.

A hand off in a new worktree (#860, ADR 0022) adds one event per worktree
operation, each a detached `job` beside the `handoff.start` request.
`worktree.create` covers the folder check, the fetch, the new branch and the
checkout: `worktree.source` is `remote` or `local`, `worktree.fetch` is `ok`,
`failed` (the branch started from the last fetched copy) or `none`,
`worktree.name_suffix` and `worktree.branch_suffix` are the number a taken
name got, and `worktree.rolled_back` says a failed create took back what it
added. It ends `refused` with `git_missing` or `not_repository` when the hand
off then starts in the main folder, with `source_unresolved`,
`folder_unavailable`, `invalid_branch` or `name_unavailable` when the start is
refused, and as an `error` with `git_failed` or a `timeout` when a git call
failed. `worktree.keep` lifts git's lock once the tool answered.
`worktree.discard` removes the worktree and the branch of a start that failed,
with `worktree.branch_deleted`, and ends `refused` with `folder_changed` when
something else holds the folder, so nothing there was removed. On
`worktree.create`, `worktree.rolled_back` is false when a failed create
couldn't take back what it made, and the create ends `refused` with
`folder_changed` when that is because something else took its folder. None holds a branch name, a path, a file name
or what git wrote: a failed git call gives only its reason. `worktree.list`
counts the records it answers, and `worktree.settings_update` records
`worktree.start_in`.

Choosing where a hand off starts (#861) adds three things. `handoff.start`
records `handoff.start_in`, the place the request named: `main`, `new`,
`worktree`, or `default` when it named none and the API decided. A review
handoff of a pull request (#984), `POST /api/deck/review-handoffs`, is a
`handoff.start` too, with `review`; one refused for the user's clone records
`handoff.refusal`, `clone_not_chosen` or `clone_unavailable`.
`worktree.create` records `worktree.source_choice`: `picked` when the start
named its source, `remembered` for the source last picked for the repository
folder, `default` otherwise. `worktree.list_branches` counts the branches it
answers and records `worktree.unavailable`, `git_missing` or
`not_repository`, for a folder that gets no worktree. It ends `refused` with
`folder_unavailable` when the folder is gone, and as an `error` with
`git_failed` or a `timeout` when git failed. `worktree.list_for_item` counts
the item's worktrees it answers. None holds a branch or source name.

A hand off to a tool that makes its own worktree (#863) creates nothing, so
it has no `worktree.create`. Under New worktree it has one
`worktree.resolve_source`, a detached `job` beside the `handoff.start`
request, for reading the source the tool is told: `worktree.source` is
`remote` or `local` and `worktree.source_choice` is `picked`, `remembered` or
`default`, as on a create, `worktree.fetch` is `ok`, `failed` (the tool
starts from the last fetched copy) or `none`, and `worktree.branch_suffix` is
the number a taken branch name got. It ends `refused` with `git_missing` or
`not_repository` when the tool then starts with no branch, with
`source_unresolved`, `invalid_branch`, `name_unavailable` or
`folder_unavailable` when the start is refused, and as
an `error` with `git_failed` or a `timeout` when a git call failed. A start
that told the tool to make its worktree records `handoff.own_worktree: true`
on `handoff.start`. A start under Main folder reads no source and has
neither. None holds a branch or source name. A refused start that may have
started the tool anyway (#857), because the plugin timed out, its process
ended, its answer was too large or failed validation, the operation was
cancelled, or its error said `mayHaveStarted`, records
`handoff.may_have_started: true`: the worktree it made stays, with its
`worktree.keep` and no `worktree.discard`.

Worktrees on the Handoffs card (#862) add five events, each the request of
its route. `worktree.status` lists worktrees with their status read from
git: `worktree.scope` is `item`, `project` or `all`, `worktree.count`,
`worktree.changed` and `worktree.missing` count them, and `worktree.pruned`
counts the git registrations it dropped for folders that are gone.
`worktree.delete_preview` records `worktree.state` and counts
`worktree.files`, `worktree.running` and `worktree.unpushed_commits`: the
file list goes to the window and to no event. `worktree.delete` records
`worktree.delete_branch`, `worktree.branch_deleted` and `worktree.missing`.
`worktree.forget` drops a record whose folder is gone. `worktree.open`
records `worktree.in`, `terminal` or `files`, and `worktree.terminal`, the
terminal app. The four that name one worktree end `refused` with
`worktree_not_found`, `folder_unavailable`, `folder_changed` (something
else than the worktree is at its path, so it stays), `git_missing`,
`not_repository`, `branch_in_use`, `worktree_present` (a forget of a
worktree still on disk) or `worktree_changed` (a delete whose worktree's git
status, checked-out commit or branch tip changed since its preview, #857), and as an `error` with `git_failed` or a `timeout`.
`worktree.open` also ends `refused` with `spawn_refused` or `open_failed`,
and as an `error` with `spawn_failed` when starting the terminal app failed:
the failure's own message may hold a path and is not recorded.
None holds a worktree's name, a branch, a path, a file name or what git
wrote.

A project's own Start in (#864) adds two events, each the request of its
route. `worktree.project_settings_update` records `worktree.start_in`:
`worktree`, `main`, `ask`, or `settings` when the project follows the
default again. Neither holds the project.

Automatic clean up (#864) adds one event per round, `worktree.clean_up`,
the request of the route the window calls at launch, once an hour and from
Clean up now: `worktree.trigger` is `launch`, `timer` or `manual`,
`worktree.finished_rule` and `worktree.unused_rule` say which rules were on,
`worktree.count` counts the worktrees it looked at and `worktree.due` those a
rule would remove now. `worktree.removed` counts the removals, split by rule
in `worktree.removed_finished` and `worktree.removed_unused`, and
`worktree.kept` those that stayed, split by reason in `worktree.kept_changes`,
`worktree.kept_running`, `worktree.kept_recent`, `worktree.kept_branch`,
`worktree.kept_not_ours`, `worktree.kept_missing`, `worktree.kept_unconfirmed`
(the state of its threads couldn't be read from their tool) and
`worktree.kept_failed`. `worktree.kept_unlinked` counts those kept, running
or unconfirmed, for a thread no handoff links that its tool lists in the
worktree (#857), and `worktree.thread_listings` the listings the round asked
for to find those threads.
A worktree git couldn't remove is a kept one, not a failed round, and nothing
git wrote is recorded. The removals open no `worktree.delete` event of their
own. `worktree.settings_update` records only what a save changed:
`worktree.start_in`, or a rule's `worktree.finished_rule` and
`worktree.finished_days`, or `worktree.unused_rule` and
`worktree.unused_days`. None holds a worktree's name, a branch, a path, a
file name or an item's title.

## Performance

- No event on a high-frequency path: store reads and subscribers, the running
  clock, the scheduler tick itself, polling, keystrokes, pointer moves, hover,
  focus moves, retries (counted as `attempts` instead) and progress updates.
- With the `nowhere` sink, 100,000 syncs that each fold a store command take
  about 80 ms on a laptop. The package's performance test guards it.
- A change that touches the renderer runs `just ui-perf` before and after, as
  `docs/agents/code-standards.md` requires.

## Testing

A good test drives a unit of work through its public entry and asserts the
recorded event: its name, kind, outcome, reason and the fields that matter.
It never asserts the emitter's internals or field order. The package's own
tests cover nesting and folding, every outcome path, trace context, the
scrubber, field classes and the sinks. The local API's tests start the server
with a recording sink (`eventSink`).

Two tests hold the whole app to the model (#311):

- **The privacy canary** (`apps/web/src/lib/wide-events-canary.test.ts`)
  puts one marker in every kind of content, from the user, from a source
  tool and from an agent, and runs time entries, backlog items with their
  descriptions and comments, calendar suggestions, pull requests (a sync,
  then every code host operation, with marked repositories, paths, review
  and comment bodies), a team (create and sync), a project source's
  snapshot and cursor, a time sync round and a connection the plugin
  refuses for it, a connection with a
  secret, process arguments, stdin and output through connection validation in the real API, an agent's tool calls and plugin errors through the renderer and
  the real local API. The marker may stay in one place, named in
  `MARKER_ALLOWED_IN`: an error's `message`. ADR 0011 makes it a sensitive
  field that keeps what a plugin echoes, such as `Issue KEY-1 not found`,
  and the name of a file once its folder is replaced. Any other field or
  key holding the marker fails the test. Even in a message, no secret, URL,
  home folder or user data folder may remain. The main process's part is in
  `apps/desktop/main-process-errors.test.ts`: IPC messages, URLs the window
  opens, an installed archive, a catalog download, an uninstall, a
  development plugin folder and an update release link, under the same rule.
- **The catalog audit** (`apps/web/src/lib/wide-events-audit.test.ts`)
  checks [the catalog](#the-catalog) against the code.

## Anti-patterns

- `console.log("something happened")` as a record of an operation.
- Several partial events for one unit of work, or start and finish events.
- An event on every render, poll or keystroke.
- Content in a field, or an error message that skipped the scrubber.
- A field added outside the catalog, or a name that is not in it.

### Process call privacy

`plugin.process` is a detached child event per broker call. Its operational fields
are `plugin.id`, `process.command_id`, `process.exit_code`,
`process.decided_by`, `process.rule_id`, `process.reviewer_label` and
`process.reviewer_score`, and for a terminal command `process.terminal`, the
terminal app from Settings › General › Terminal, such as `iTerm`. The envelope records outcome, reason and duration.
Unknown command ids become `undeclared`; raw caller text never becomes an event
identifier. `process.rule_id` is the id of the rule-table rule that matched an
undeclared command (`apps/api/src/process-rules.ts`), a fixed name such as
`inline-code` or `git-force-push`, `unknown` when the command is not on the
read-only allowlist and no danger rule names it, or `unchecked` when the rules
could not run; it is absent when an allowlisted command got no verdict. A rule's reason is shown in the ask dialog
and never logged. Reviewer fields remain absent until their ticket ships.
Arguments, stdin, output and executable or folder paths have no catalog fields.

A process session (#743) emits one `plugin.process` at open and one when it
ends, never one per send or read. Both carry `process.mode` `session` and
`process.session` `open` or `close`. The open is the broker call's event, with
its gates and outcome; a refused open gives `session_limit` when the plugin
already keeps two. The end, emitted by `ProcessSessions` in
`apps/api/src/process-sessions.ts`, adds `process.ended_by` (`plugin`, `idle`,
`gate`, `quit` or `exit`), `process.session_ms` and the exit code when known.
Lines sent or read, stderr and the session id have no catalog fields.
The broker port's marked privacy fixture in `process-broker.test.ts` covers all
four forms of process content and asserts one event per call.

Process access uses `unsigned_plugins.process_toggle` with `process_access.enabled`. Per-package acceptance and revocation use `plugin.process_update` with `process_access.accepted`. Package keys are never logged.

Handoff template reads emit `handoff.templates_read` as request or job; saves emit `handoff.templates_update` as request or command. They record request metadata only, never template source or preview item fields.

A tool's hook post (#726) is one `handoff.hook` request event, named before any check but the host's. `handoff.hook` is `accepted`, `rate_limited` or `unknown`, with the handoff's tool once its token matched. Refusals give `browser_origin`, `unknown_hook` (an unknown id, or a wrong, missing or revoked token, alike), `rate_limited` or `body_too_large`. The event never holds the handoff's id, the token, the URL or the body; its route is the pattern `/hooks/handoff/:id`. The refresh a post schedules is its own `handoff.refresh` job. A `hook-url` process argument outside a start with a hook is refused with `hook_refused` on `plugin.process`.

A handoff tool's switch (#760) is read with `handoff.tools_read`, with request metadata only, and changed with `handoff.tools_update`, which adds `plugin.id`, `handoff.tool` and `handoff.enabled`, the switch's new position. A tool the plugin doesn't declare is refused with `unknown_tool`. Neither holds a title, a path or a thread. A `handoff.start` or `handoff.adopt` request for a tool that is off is refused with `tool_off`, not `handoff_refused`.

A handoff tool's connection pick is read with `handoff.connections_read` and saved with `handoff.connections_update`, with request metadata only. A handoff operation through a connection records the connection's id on its `plugin_operation` event, never its address. A `connection-url` process argument the host can't fill is refused with `connection_refused` on `plugin.process`.
