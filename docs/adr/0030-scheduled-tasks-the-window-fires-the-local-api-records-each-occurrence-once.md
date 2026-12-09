# Scheduled tasks: the window fires, the local API records each occurrence once, missed times are skipped

A scheduled task is a name, a prompt, a time of day ("HH:mm"), the days of the week it runs, a time zone and a switch ([#1020](https://github.com/les-cabochons/ajour/issues/1020)). At that time Ajour sends the prompt to the agent picked in Settings › Agents, as a timesheet chat it starts, so the run streams, keeps its history in Recent and writes entries with receipts and Undo ([ADR 0025](0025-timesheet-chats-are-conversations-with-the-users-tools.md)). The spec first put the ticker in the local API; building it ([#1021](https://github.com/les-cabochons/ajour/issues/1021), [#1022](https://github.com/les-cabochons/ajour/issues/1022)) moved the decision to the window.

**The window fires.** A timesheet chat's records, its receipts and the data its tools change live in the window, so the window decides a task is due. `ScheduledTaskScheduler`, in the app shell beside the automatic sync scheduler, ticks every 30 seconds, also while the window is hidden, one tick at a time. Each tick reads the tasks and asks `scheduledTaskDecision` (`apps/web/src/domain/agents/scheduled-tasks.ts`, pure; the schemas the API also reads stay in `packages/shared/scheduled-tasks.ts`) about each: the task's latest time at or before now, in its IANA time zone, on one of its days, read from the wall clock with `Intl`, so daylight saving time and a changed clock follow the local time. A time that came at most 5 minutes ago fires. Only the desktop app runs them: the web build has no local API to claim with.

**The local API records each occurrence once.** Before it runs a time, the window claims it: `POST /api/scheduled-tasks/:id/occurrences { occurrence, outcome: "running", chat }`. The API records the claim as the task's `lastRun` only when no run of the task goes and the occurrence is later than the last one recorded; anything else is refused with 409, and the window runs nothing. So two windows, a reload or a restart never run a time twice, and a Run now, which claims the moment it was pressed, stands for that day's run when it comes after the day's time. `POST …/occurrences/end` records how the claimed run ended (`done`, `failed` or `stopped`, with the chat, a summary such as "6 entries", and a reason), and only on the run it claimed.

**Missed times are skipped.** A time the window sees more than 5 minutes late, after a launch or a wake from sleep, is claimed as `skipped` with "Ajour was closed", never run: a laptop opened the next morning doesn't add yesterday's work unasked. A time is also covered, neither run nor skipped, when the last run was recorded at or after it (`lastRun.at`: its claim, or its end): a Run now at 17:58 that lasts past 18:05 was going at 18:00, so 18:00 is not skipped afterwards. A time before the task's `activeFrom`, when it was added, turned on, or its time, days or time zone changed, is neither run nor skipped, so turning a task on never records a skip.

**A run never stops the user's turn.** The scheduled chat's message is sent with `whenIdle`: the local API refuses it with 409 while any turn goes or an agent run holds the slot, instead of replacing the conversation as a new chat otherwise does. The window keeps the claimed run waiting and tries again on each tick; after 30 minutes it records the run as failed, "Busy". A run whose task was turned off or removed while it waited starts nothing: it ends as stopped, or is dropped. A run the API still records as going that no window holds, as after a reload, ends with its chat's outcome, or as stopped once the wait could no longer last.

**Clock changes.** A time the clock skips when daylight saving time starts runs after the gap, shifted by its length (02:30 on 2026-03-08 in America/Montreal runs at 03:30), and a time it repeats when it ends runs at the first of its two instants (Temporal's "compatible" choice).

**Claims carry what the window read.** A claim says whether it is for a due time (`scheduled`) or Run now (`now`). A `scheduled` claim names the task's `activeFrom` as the window read it, and the API refuses it with 409 when the task is off or `activeFrom` changed (turned on again, or its time, days or zone moved), so a stale read never runs. And a run whose reply's end is lost (the API crashed, the stream broke) is ended by asking the API whether it still has a turn for the chat (`GET /api/agent-chats/:chat/turn`); a second window settles a left run only when the API has none.

## Considered options

- **A ticker in the local API that starts the run itself** (the spec's first plan). Rejected for now: the run is a timesheet chat, whose records and tools live in the window, and a run without a window would fail anyway. The API keeps what has to be single: the record of each time.
- **Catch up missed runs.** Rejected: a run writes entries; one the user didn't see coming, a day late, costs more than one skipped.
- **Queue the scheduled turn behind the user's.** Rejected: a chat's turn replaces another chat's conversation, so queuing would close the user's chat under them. Refusing and retrying keeps the user's turn whole.
- **Cron syntax or intervals.** Out of scope: a time on chosen days covers the examples.

## Consequences

- Runs happen only while the desktop app runs, its window shown or hidden.
- `scheduled_task.*` events name the task by its id and a run by its outcome, never the task's name, prompt or summary ([ADR 0011](0011-wide-events-hold-no-content.md)).
- State file version 15 adds `scheduledTasks`, never synced.
- When task chats ([#1015](https://github.com/les-cabochons/ajour/issues/1015)) land, a run moves from a timesheet chat to a task chat; the claim and its record stay.
