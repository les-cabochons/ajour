# Time sync

A plugin with **Time entries** keeps a live copy of your time entries in another system, such as the planning tool that manages your projects, both ways. Your team sees your hours there within seconds, days before you commit the week, and time you log there in another tool shows in Ajour within seconds while Ajour is on screen, within a minute while it is hidden.

A time sync is not a commit. Your timesheet tool still gets the week only when you [commit it](/time/commit), and a time sync never marks an entry committed.

## Turn it on

1. Connect the plugin in **Settings › Plugins**. Its **Managed projects** bring your projects, as described in [Managed projects](/projects/#managed-projects).
2. Turn on **Time entries** under **Capabilities** on the plugin's page. It is off until you turn it on.

Ajour first checks each of the plugin's connections. If the plugin refuses one, such as a token that can only read, the switch stays off and the page says why.

From then on, Ajour sends your entries from the week you turned it on. Older weeks stay where they are.

## What Ajour sends

Ajour sends a saved or running entry when all of these hold:

- Its project is managed by the same connection, or sends its time there, as [Time from other projects](#time-from-other-projects) says.
- It has a task, and neither the task nor the project is **Local only**.
- Its day is in the week you turned **Time entries** on or later, and not after today. An entry for tomorrow waits for its day.
- It lasts at least 30 seconds, so a mis-click stays in Ajour.

For each entry, the other system gets its day, its time rounded to the nearest minute, its project and its task under the name your [commit](/time/commit) would use. A **Not known yet** task goes under its own name. Your notes stay in Ajour, unless you turn on [Send notes](#notes).

| Sent                                       | Stays in Ajour                                                       |
| ------------------------------------------ | -------------------------------------------------------------------- |
| Day                                        | Notes, unless Send notes is on                                       |
| Time, in whole minutes                     | Entries under 30 seconds                                             |
| Project                                    | Entries on Local only tasks                                          |
| Task, under the name your commit would use | Entries on projects it doesn't manage, unless you pick where they go |

## Time from other projects

A local project, or one another plugin manages, sends nothing by default. To send its time too, open the project and, on its **Properties** card, pick one of the connection's projects and tasks in **Time entries to** _the plugin's name_. The list holds the projects the connection manages and the tasks it can send: not **Local only**, not **Not known yet**. Each change shows an **Undo** toast.

From then on, each entry on the project goes there exactly as an entry on the task you picked would: under that project, and under the name your commit would use for that task. In Ajour, the entry stays on its own project and task, so your project page, budgets and commits don't change.

- An edit there to its hours or day comes back to the entry where it is. A move there to another project or task moves the entry in Ajour to where an entry logged there would land.
- Pick another task, and Ajour moves the entries there. Pick **Don't send**, and Ajour deletes them there.
- A **Local only** project or task sends nothing, whatever you picked. If the task you picked is gone, or becomes **Local only** or **Not known yet**, the row says so under its value, nothing is sent, and the entries already sent are deleted there. Pick another task to send them again.
- An entry logged in another tool still lands on the connection's own project, never on a project that sends its time there.
- Turning off **Time entries** or the plugin keeps your choice. Removing the connection forgets it.

### One task elsewhere

A task can send its time somewhere other than its project. Edit the task, and under **Time entries to** _the plugin's name_ pick:

- **Same as project**, the default. It names where the project's time goes, such as **Same as project (Acme - Support · Ticket #101 - Login)**.
- **Don't send**, to keep this task's time out while the project's other tasks send. Entries already sent are deleted there.
- Another of the connection's projects and tasks, to send this task's time there.

The choice saves with the task. A task's choice works even when its project is set to **Don't send**, so you can send one task's time and nothing else.

## Your running entry

Your running entry shows in the other system as running, with the same elapsed time as in Ajour. It goes there about 2 seconds after Start. If you stop or discard it before it has run 30 seconds, Ajour deletes it there again.

- **Stop** stops that same entry there, with its time in whole minutes.
- **Start** on another task while an entry runs stops the first entry and starts the second there, in one go, at the same instant.
- **Continue** on today's entry makes it run again there, with its saved time.
- **Discard** deletes the running entry there. On a continued entry, it puts back the saved time, stopped.

Ajour sends the running entry again only when its count changes by a minute or more, such as when you correct its time, or when you change its task. The minutes it counts as time passes never send a change.

## When it sends

Ajour sends a change about 2 seconds after you add, edit, move or delete an entry. While the plugin is on, it also checks the other system every 5 seconds while its window is on screen, and every minute while the window is hidden, such as closed to the tray. An entry you move to a **Local only** task, to a project the connection doesn't manage, or to a later day is deleted there. **Merge into** and **Undo** are sent like any other change.

Ajour compares whole minutes, so a few seconds more never send a change.

## What Ajour takes

At each check, Ajour looks at your entries in the other system for this week and the 4 before it, never before the week you turned **Time entries** on, and takes what changed there:

- An entry logged in another tool, such as a timer on a work item, appears on its project and task.
- An entry your Ajour on another computer sent there appears too, so each Ajour connected to the same account shows the same entries.
- An edit there changes the entry in Ajour.
- A delete there deletes the entry in Ajour. If you committed it, the next [commit](/time/commit) removes it from your timesheet tool.

Ajour finds the task by the name your commit would use, then by the task's own name, ignoring case, accents and extra spaces. When no task matches, Ajour adds one of that name, marked **Not known yet**, so its time waits on the Commit page until you pick what it commits as.

If an entry changed on both sides before Ajour checked, the later change wins, and a delete wins over an edit. When you turn **Time entries** on, Ajour's values win for the entries it already has.

### A timer started in another tool

You have one running entry across both tools, so the same minutes never count twice.

- A timer you start in another tool, such as on a work item, or in your Ajour on another computer, becomes your running entry in Ajour at the next check, on its project and task. Its time counts from when you started it there.
- If an entry was running in Ajour, Ajour saves it with the time it ran until the other timer started.
- If you start an entry in Ajour after that timer, your entry in Ajour wins. The other system stops its timer once your entry shows there, and Ajour takes the stopped one as a saved entry.
- Stop your running entry in the other tool, and Ajour stops it too, with the time it has there.

### Submitted weeks

A week you [submitted](/time/commit) stays as you committed it, so your timesheet tool, Ajour and the other system agree. Ajour never changes it to follow the other system:

- An edit there to one of its entries is put back: about 2 seconds after Ajour sees it, Ajour sends its own values over it. So is an edit that moves an entry into the week.
- A delete there is put back too: Ajour creates the entry again.
- An entry logged there in that week, or a timer started there while the week is submitted, is held, and **Sync review** lists it with "The week is submitted. Reopen it to take this entry." Reopen the week, and Ajour takes it at the next check.

If the other system refuses to take Ajour's values back, the connection shows its reason, and Ajour leaves that entry there as it is.

### Held entries

Ajour doesn't take an entry logged there on a project the connection doesn't manage, on a **Local only** project or task, or in a week you submitted. It doesn't take a timer there that started before today either, since your running entry in Ajour is always on today: once it stops, Ajour takes it as a saved entry. Ajour holds these entries instead, and **Settings › Sync review** lists each one with its day, the project's code, its task, its duration and why. Nothing there changes it: the list follows the other system, so an entry leaves it once Ajour can take it.

## Notes

A plugin that syncs notes gives its connections a **Send notes** switch. It is off until you turn it on, and it shows only while **Time entries** is on. To turn it on, open the connection with **Edit** in **Settings › Plugins**, turn on **Send notes**, and save.

While it is on:

- Each entry's note goes to the other system as its description, and a description written there comes back as the note. That holds for your running entry too.
- A note you edit is sent like any other change, about 2 seconds later. If the note changed on both sides, the later change wins.
- An entry logged there, or a timer started there, arrives with its description as the note.
- A note longer than the other system takes is refused, and the connection shows its reason.

Turning it on never clears a description there: an entry with a note in Ajour sends it, and an entry without one takes the description there. Turning it off sends nothing, and every description there stays as it is.

## On the connection

The connection's row in **Settings › Plugins** says what the last round did:

- **Time entries · 2 sent**: the other system took two changes.
- **Time entries · 1 put back**: Ajour sent its values back over an entry of a submitted week that changed there.
- **Time entries · 1 received**: Ajour took one entry added, edited or deleted there.
- **Time entries · 1 held**: one entry waits in Sync review.
- **Time entries · up to date**: nothing was waiting.
- **Time entries · 1 refused**, with the plugin's reason, such as an entry over 24 hours. Ajour sends that entry again only once you change it.
- **Time entries · Last sync failed**, with the reason. Nothing changed, and your changes wait. Ajour shows the connection's error toast and tries again by itself, after a few seconds and then less often.

## Turn it off

Turn off **Time entries**, or remove the connection, and Ajour stops sending and taking, and forgets the held entries. The other system keeps the entries it has. Turn it on again and Ajour sends your entries from that week on; the plugin finds the ones it already has, so none arrive twice.
