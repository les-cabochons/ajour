# A scheduled task can run the times Ajour missed

Amends [ADR 0030](0030-scheduled-tasks-the-window-fires-the-local-api-records-each-occurrence-once.md)'s "Missed times are skipped" and its rejected "Catch up missed runs" option ([#1158](https://github.com/les-cabochons/ajour/issues/1158)).

A user scans their calendar every weekday at 9:00. When the computer is off at 9:00 and Ajour opens at 11:00, the scan was skipped, and the user had to press Run now. ADR 0030 skipped every missed time because a run writes entries, and one the user didn't see coming costs more than one skipped. That still holds for a task the user didn't set up for it, so the choice is per task, and off by default.

**The setting.** A task's `catchUp` is `{ runs, days }`, each 1 to 30, set only in Settings › Scheduled tasks as Run missed times. The dialog starts it at 1 run and 7 days. Without it, a missed time is skipped as before. Agent clients can't set it: `create_scheduled_task` makes a task that skips. A change of it starts the task's times from now (`activeFrom`), as a change of its time or days does, so a window that read the task before can't claim a time for the old setting.

**Which times run.** The window decides, in `scheduledTaskDecision`. The due times are the task's times of the last `days` days, from `activeFrom` on, that the last run doesn't stand for. The latest `runs` of them run, oldest first: the decision answers the first, and once its run ends the next tick answers the one after. A time due on time counts among them, so with 2 runs, Thursday's missed 18:00 runs before Friday's 18:00 that just came. The older missed times are left, unrecorded. When every missed time is older than `days`, the latest is recorded as skipped, as without the setting.

**A late run stands only for its own day.** ADR 0030 counts a time as covered when the last run was recorded at or after it, so a Run now going across 18:00 stands for 18:00. A late run claimed on Monday for Wednesday's time would then stand for Thursday and Friday too, and a late run going across Monday's 18:00 would eat Monday's run. So a claim now records `claimedAt`, kept at the run's end. A run claimed more than 5 minutes after its time is late, and stands only for its own time and the ones before it. A run claimed on time, Run now included, stands for the times up to `at`, as before. A record without `claimedAt`, from before, was claimed on time.

**The agent does the day it was due.** A run claimed more than 5 minutes after its time is late. Its chat's context carries `lateRun: { date, time }` in the task's zone, and the agent reads "This scheduled run was due at 18:00 on Friday 2026-12-18, while Ajour was closed, so it runs late. Do the task for that day: "today" in the task means 2026-12-18." after "Today is …". The chat's title already names the due day. A late run is otherwise a run like any: it waits for the agent, fails as Busy after 30 minutes, and ends with a notice.

## Considered options

- **Keep skipping.** Rejected. The user presses Run now by hand for every task they meant to run.
- **One switch: skip, run once, or run each.** Rejected by the user for two numbers, how many runs and how many days back, so a week away doesn't run a daily task twenty times.
- **Run late with the real today.** Rejected. With more than one run, each would repeat the same work on the same day.
- **Let agent clients set it.** Left out. Nothing asks for it yet, and it can be added to `create_scheduled_task` alone.

## Consequences

- A task with Run missed times can add entries the user didn't watch being added, for a day in the past. The notice and the chat say what it did, and each write has its Undo.
- A desktop app capture still shows the app as it is when the late run starts, not as it was at the missed time.
- `lastRun.claimedAt` is new and optional. An older Ajour reading the state file drops it and `catchUp`, and skips missed times again.
