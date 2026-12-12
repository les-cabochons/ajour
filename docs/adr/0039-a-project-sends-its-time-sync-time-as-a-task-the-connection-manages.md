# A project sends its time sync time as a task the connection manages

Amends [ADR 0018](0018-time-entries-sync-both-ways-through-a-time-sync-plugin.md): an entry took part in a time sync only on a project the same connection manages. Much of a user's time sits on local projects, or on projects another plugin manages, and none of it reached the other system ([#1098](https://github.com/les-cabochons/ajour/issues/1098)).

A project the connection doesn't manage can now hold a **time sync target** for that connection: the remote id of a project the connection manages and the remote id of one of its tasks. Each entry on the project is sent exactly as an entry on the target task would be: the target project's remote id, the target task's name under the commit name the Commit page uses, and the target task's remote id. The entry stays on its own project and task in Ajour, so its project page, budgets and commits are unchanged. A target only says where the time sync copy goes.

The rest of ADR 0018 stands. A project with no target sends nothing, so nothing leaves Ajour until the user picks one. A Local only project or task sends nothing whatever its target, and so does a target whose task is gone, Local only or Not known yet; an entry already sent is then deleted there, as for any entry that stops taking part.

## Considered options

- **Point the target at Ajour's own project and task ids.** Rejected. A target by remote id survives a source sync of either project, and a project the user unlinks and links again keeps working; Ajour ids would follow the managed project only while it keeps the same local record.
- **Move the entry to the target task.** Rejected. The user's project page, budgets and commits would lose the time, and the target would turn into a second Merge into.
- **Suggest the target from the project's Commits as or its code.** Left out. Picking is manual; a suggestion can come later.
- **Land new entries logged there on a project with a target.** Rejected. A new entry there lands among the projects the connection manages, as before, so where it lands stays predictable when several projects share one target.

## Consequences

- `LocalProject.timeSyncTargets` holds the targets, keyed by plugin id then connection id. It is personal, like Local only: team sync and source sync never send or change it. Load normalization keeps only well-formed targets.
- An entry on a project with a target for the connection counts as Ajour's own in the listing, as an entry on a managed project does, so it is never taken again as new after Time entries goes off and on.
- When the listing's project and task still match the synced copy, the entry keeps its own project and task. When they changed there, it moves to where an entry logged there would land, among the projects the connection manages.
- Turning Time entries or the plugin off keeps the targets, since they are the user's settings. Removing the connection drops them, in the same transition that turns its managed projects local, since they could never resolve again.
- A task can override the project's target per connection ([#1100](https://github.com/les-cabochons/ajour/issues/1100)): `LocalProjectTask.timeSyncTargets`, keyed the same way, holds "Don't send" or another target; no key is "Same as project". An entry goes to its task's override first, then to its project's target, so an override sends even when the project sends nothing. Overrides are personal, kept and dropped like the targets.
