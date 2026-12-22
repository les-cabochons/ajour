# Ajour

Ajour records the time a person spends on project tasks, one workday at a time, and keeps those records on their own machine.

## Language

### Work structure

**Project**:
A body of work that time is recorded against, such as a client engagement.
_Avoid_: Client, account

**Task**:
A unit of work inside one project. A task always belongs to exactly one project.
_Avoid_: Project task (in user-facing text), activity

**Pinned task**:
A task the user reaches with a number key from 1 to 0.
_Avoid_: Shortcut task

**Favorite**:
A task or project the user starred so it shows first in the task menu. Unlike a pinned task it takes no number key, and a task can be both.
_Avoid_: Bookmark, starred item

**Shared project**:
A project that belongs to exactly one team. Its name, code, status, color, icon, tasks and task budgets follow the team; pinned slots, favorites, plugin properties, order and the budget adjustment stay personal.
_Avoid_: Synced project, remote project, team project (in user-facing text)

**Local project**:
A project that belongs to no team and no project source.
_Avoid_: Private project, unshared project

**Managed project**:
A project that a project source brought. Its full name, code, client, dates, tasks and budget follow the source and are locked, except that the user may type their own budget over a task's; its display name, color, icon, favorites, pins and plugin properties stay personal. A project is managed or shared, never both. See ADR 0016.
_Avoid_: Synced project, imported project, source project (that is a backlog item's project in its source tool)

**Not counted yet**:
The user's time on a managed project, or on one of its tasks, that the project source cannot have yet: entries not committed, or committed after the time the source's hours are from. For a stale entry, only the difference from its committed copy counts, which can be negative when time moved off the project. Ajour computes it and never stores it.
_Avoid_: Pending hours, uncommitted (alone), lag, conflict

**Merge into**:
To move every time entry of a task to another task of the same managed project, mark the committed ones for re-commit under the new task, and archive the task. Entries of submitted weeks stay where they were submitted.
_Avoid_: Combine, deduplicate, link (for tasks)

**Commits as**:
What a task's time goes to the timesheet tool as: its own name, another task of the project, Not known yet, or Local only.
_Avoid_: Mapping (for the whole choice), export target

**Not known yet**:
A temporary task waiting for its timesheet task, whose name the user doesn't know yet. Its time is kept off the commit until the user picks what it commits as.
_Avoid_: Pending task, placeholder

**Local only**:
A task or project whose time never goes to the timesheet tool. Not the same as a local project, which belongs to no team: a shared project can be local only, and a local project commits by default.
_Avoid_: Not committed (that is an entry's state), private, excluded

**Share**:
To give a local project to a team, linking it to the team project of the same name or creating one. Unsharing makes it local again on this machine only.
_Avoid_: Publish, upload, sync (for the action)

**Backlog item**:
A piece of planned work in the user's backlog, optionally mapped to a project and task.
_Avoid_: Task, work item, issue, to-do

**Description**:
The text that explains what a backlog item is about. A synced backlog item's description comes from its source tool.
_Avoid_: Note (for a backlog item), body, details

**Frontmatter**:
A block of fields at the very start of a description, between two `---` lines, through which the description sends data to Ajour. Its timelog sets the backlog item's project and task; its other fields show in the item's properties.
_Avoid_: Metadata, header, properties (for the block)

**Timelog**:
The part of a description's frontmatter that names the backlog item's project and task, as `timelog:` with `project:` and `task:` under it.
_Avoid_: Time log (that word means a time entry, which Ajour avoids)

**Comment**:
A message someone posted on a synced backlog item or a pull request. It lives in the source tool or code host, and Ajour shows it there without keeping its text. Manual backlog items have no comments.
_Avoid_: Note, discussion, message

**Mention**:
A reference to a person inside a description or comment that notifies them in the source tool.
_Avoid_: Tag, ping

**Lossy conversion**:
Turning a description or comment from its source tool's format into Markdown in a way that drops something the source can hold, such as a colour or a Jira panel. Ajour writes such text back only when the user has allowed lossy conversion and confirms the loss.
_Avoid_: Downgrade, simplification

**Subitem**:
An item nested directly under a backlog item, at any depth. A subitem is a backlog item when it is in the user's backlog, and a source item otherwise.
_Avoid_: Subtask, child item

**Spec**:
A backlog item that a process profile places at the top of a tree of planned work, such as an Azure DevOps Feature. It stays a backlog item, with its own source state, and also shows the progress of the backlog items under it. Its whole tree is in the user's backlog, including items that aren't theirs. A spec's own parent, such as an Epic, is context only.
_Avoid_: Feature, epic, PRD (as Ajour's term)

**Spec progress**:
The state Ajour works out for a spec from the states of the backlog items under it: not started, in progress, in review or done. It sits beside the spec's own source state and never replaces it.
_Avoid_: Rolled-up state, computed status

**Blocking order**:
The order of the items under one parent in a spec, read from the blocking links the source syncs: Start (nothing open blocks it), Then, and Last (waits the longest). Done and dropped items sit apart and block nothing.
_Avoid_: Dependency graph, critical path, sequence

**With**:
Who a backlog item in a spec is waiting on now: you, an agent, someone else, or no one. A handoff that is working or waiting on the user decides it first, then the process profile's rules.
_Avoid_: Who has it, owner, holder, assignee (the assignee can be the user while an agent works on the item)

**Needs you**:
A backlog item in a spec that is with the user, usually with the agent's reason for handing it over. It stops needing the user as soon as it is with someone else, and settling it hands it back. A handoff waiting on the user is also Needs you.
_Avoid_: Your move, action required, assigned to me

**Process profile**:
How Ajour reads one way of working out of synced backlog items: which items are specs, backlog items and subitems, who each item is with, and what change puts an item with the user, an agent or no one. A backlog plugin supplies it, and the user turns it on for a connection, or copies and edits it.
_Avoid_: Methodology, template, process (alone)

**Agent account**:
A person in a tracker that the user marks as an agent for one connection, such as a bot user agents sign in as. An item assigned to an agent account is with an agent.
_Avoid_: Bot, service account, agent identity

**Parent**:
The item a backlog item is nested directly under: a backlog item or a source item. Ajour shows the direct parent only, never the chain above it.
_Avoid_: Ancestor, container, epic (that is one item type)

**Source item**:
An item in a source tool, as the last sync saw it, with its title, type, state, owner, parent and remaining estimate. A source item in the user's backlog opens as its backlog item. Any other source item opens in its source tool, and Ajour never changes it.
_Avoid_: Context item, external item, linked item

**Source tool**:
The tool a synced backlog item comes from and is written back to, such as Azure DevOps, GitHub or Jira. Text for agents, such as MCP tool results, calls it the item's tracker: an agent's tracker write goes to it at once (ADR 0034).
_Avoid_: Remote, backend

**Changed-since check**:
A quick backlog sync that asks the source tool only for the items changed since the connection's last full sync, and archives nothing. Ajour runs one about every minute while the user watches the backlog and every 5 minutes while an agent handoff is Working. It counts as a sync for the sync status. Only a full sync, at the connection's interval, sees items that left the source's query.
_Avoid_: Delta sync, poll, light sync

**Workflow**:
The ordered set of workflow states the user defines for their backlog.
_Avoid_: Board, process, pipeline

**Workflow state**:
One step of the workflow, such as In progress or In review, that a backlog item is at.
_Avoid_: Backlog status, column, status, stage

**Done state**:
A workflow state that closes the backlog items moved into it: they become archived. Moving an item out of a done state makes it active again. No other workflow state changes whether an item is active, settled or archived.
_Avoid_: Completed, closed column, final state

**Source state**:
The state an item has in its source tool, whether it is a synced backlog item or any other source item. Each source state of a backlog item maps to one workflow state, and a source item in a done source state counts as done.
_Avoid_: Remote status, source status

**Item type**:
The kind a synced backlog item has in its source tool, such as Task or Bug. A connection can let an item type use other source fields than its own, and its plugin can describe each type's icon and fields.
_Avoid_: Work item type, source type

**Settle**:
To record that the user has nothing left to do on a backlog item or pull request for now. A manual backlog item becomes archived. A synced backlog item or a pull request becomes settled. For a synced backlog item, the user can change its state, priority or assignee in its source tool at the same time, and settling an item that is with the user hands it back.
_Avoid_: Complete, close, finish, resolve

**Hand back**:
What settling does to a backlog item that is with the user under a process profile: it also writes the profile's change that puts the item with an agent, such as its labels, a state or an assignee, after the Undo window. When the plugin can't write that change, the item is still settled, and Ajour says why it wasn't handed back.
_Avoid_: Return, give back, reassign (alone)

**Reply and hand back**:
One action on a backlog item that is with the user: it settles the item with the user's reply as its comment, so the reply goes to the tracker and the item goes back to the agent, after the Undo window. The reply goes first, and the item goes back only once it landed. An item already settled is settled again. Not offered while a live handoff waits on the user, who answers in its thread.
_Avoid_: Answer, respond and return

**Settled**:
The state of a synced backlog item or pull request that waits on someone or something else, such as another person, a client's answer, QA, a deployment or a reviewer.
_Avoid_: Waiting, blocked, on hold (as the Ajour state)

**Assignee**:
The person a synced backlog item is assigned to in its source tool, or no one. Settling can hand the item to another assignee.
_Avoid_: Owner, assigned to (as a noun)

**Source project**:
The project in the source tool that a synced backlog item belongs to. It is separate from an Ajour project.
_Avoid_: Remote project, connector project

**Settle rule**:
How settling behaves for the backlog items of one source project: ask each time, or apply a fixed change.
_Avoid_: Settle preset, settle config

**Archived**:
The state of a backlog item that is done. An archived item rarely comes back.
_Avoid_: Closed, completed, deleted

**Unsettle**:
To put a settled backlog item or pull request back on the user's plate. Ajour unsettles a pull request on its own when someone asks the user to act on it.
_Avoid_: Reopen, restore (for a settled item)

**Snooze**:
To hide a backlog item or pull request from the sidebar until a chosen moment, after which it returns on its own. A snoozed item stays active, and its source tool never learns about it.
_Avoid_: Defer, postpone, hide

**Returned**:
The state of a backlog item or pull request that came back to the sidebar on its own, because its snooze ended or something unsettled it, and that the user has not opened since. Deck's **Returned to you** section uses the word in a second sense: the user's own pull requests that came back to them for a new review, reply, comment or mention, or with changes requested. A pull request there need not carry the Returned mark, and one with the mark can sit in another section.
_Avoid_: Unread, new, woken

### Code review

**Pull request**:
A proposed code change in a code host, such as GitHub or Azure DevOps, that the user authored or was asked to review. It is separate from a backlog item.
_Avoid_: PR (in user-facing text), merge request, code review, review item

**Deck**:
The view that lists the user's pull requests and opens each one for review. The name is shared with Review Deck, the Azure DevOps extension.
_Avoid_: Pull requests page, PR hub, inbox

**Deck section**:
One section of Deck's list: a name, filters, a sort and whether its pull requests add to Deck's badge. The filters are groups of conditions, such as "Author is: you", joined by And inside a group and by Or between groups. A pull request shows once, in the first section from the top whose filters match. Deck starts with eight, from Needs your review to Recently closed.
_Avoid_: Group, bucket, view, shelf

**Label**:
A name the source puts on a pull request or a synced backlog item to sort it: a GitHub label, with its color, or an Azure DevOps tag. Deck lists, searches and filters pull requests by their labels. A backlog item shows its source's labels in its properties, from a plugin with `connector.labels`, and process profiles read them. Ajour adds none of its own.
_Avoid_: Tag (except for Azure DevOps' own), category

**Merging**:
An open pull request set to merge on its own once its requirements pass: GitHub's auto-merge or merge queue, Azure DevOps' auto-complete. Deck settles the user's own merging pull requests, as nothing there needs them. Not the merge Ajour makes from the review page.
_Avoid_: Auto-merge, auto-complete (except for each code host's own)

**Guide**:
A pull request's changes split into concerns, in reading order, each with a title and a one-line rationale. Deck always builds one from the code; an agent can regroup it, and Deck keeps the built one to go back to.
_Avoid_: AI review, walkthrough, guided view

**Concern**:
One group of hunks in a guide that change the same thing.
_Avoid_: Group, cluster, section

**Hunk**:
One run of changed lines in a file of a pull request, with up to 3 lines of context, cut from both versions of the file as Review Deck cuts it. Its id is the file's path and its place in the file, `path#index`, so Ajour and Review Deck name it the same.
_Avoid_: Chunk, change block, patch

**Summary**:
What Deck shows in place of a pull request's description: the problem it fixes, written from its linked ticket, the kinds of change, breaking changes, risky areas, test coverage and leftovers.
_Avoid_: Description, overview, AI summary

**Content cache**:
What Deck keeps on disk of each pull request it read, at one base and head: both versions of each changed file, the diff, the guide, and which hunks changed since each version the user reviewed. It lets a pull request open without asking the code host. Draft reviews are never part of it.
_Avoid_: Offline copy, download, mirror

**Ask**:
A question to the agent asked in place, anchored to selected lines, a concern or a summary line. Its answer streams in below the anchor.
_Avoid_: Prompt, chat message, query

**Deck chat**:
The panel on a review page where the user talks to the agent about the pull request, for what no ask covers. It can make the review writes the user asks for, except merge. See ADR 0024.
_Avoid_: Agent panel (that is the timesheet's), assistant, copilot

**Action line**:
One line in the Deck chat for one write it made in the user's name: what it did, where it shows, and Delete for what it posted.
_Avoid_: Activity, receipt, log entry

**Local clone**:
The user's own Git clone of a pull request's repository, on this computer or in a WSL distribution, chosen once per repository. Deck fetches the pull request into it, into refs of Ajour's own, and an ask's agent reads it at the pull request's head, in a worktree Ajour makes and removes. See ADR 0023.
_Avoid_: Checkout, repository folder (a project's folder for hand offs), workspace

**Version**:
One push of a pull request on GitHub, or one iteration on Azure DevOps, with its commits.
_Avoid_: Iteration (outside Azure DevOps), revision, update

**Stack**:
Pull requests that build on each other: each one targets the branch of the one below it, down to a trunk branch.
_Avoid_: Chain, series, train

**Layer**:
One pull request in a stack.
_Avoid_: Level, step, child pull request

**Repository rule**:
The project and task that time on pull requests from one repository is recorded against.
_Avoid_: Repo mapping, review rule

**Draft review**:
The user's unsent comments on one pull request, kept by Ajour until the user submits them together as a review.
_Avoid_: Pending review, unsent comments

**Bot draft**:
A comment of the draft review that an MCP client added, such as a coding tool reviewing the pull request. It shows the client's name until the user sends it, and is then the user's comment like any other. See ADR 0027.
_Avoid_: Bot comment, AI comment, suggestion (a suggested change is another thing)

**Review handoff**:
A handoff of a pull request instead of a backlog item: a coding tool reviews it in Deck's worktree at its head, and adds its findings to the user's draft review.
_Avoid_: Bot review (for one the user starts), AI review

**Review clone**:
A clone Ajour makes itself, in its data folder, of a repository the user picked no clone of, so a review handoff can read the pull request at its head. It is kept for the next review, deleted after 14 days unused or when its own size limit needs room, and never used by an ask. See ADR 0029.
_Avoid_: Cache clone, temporary clone

**Review bot**:
A repository's automatic review handoff: when a review request arrives, Ajour hands the pull request off by itself, then keeps the result as a draft or sends it, as the user chose for that repository.
_Avoid_: Auto-reviewer, reviewer bot

**Review policy**:
The user's ordered rules that decide what the review bot may send. Ajour enforces each rule's checks and outcome (MAY approve, MUST NOT approve, MUST NOT request changes, MUST NOT send); the bot reads each matching rule's instructions. See ADR 0028.
_Avoid_: Approval rules, branch policy (a code host's own)

**Viewed mark**:
The user's note that they read a hunk, kept on their computer. It names the hunk by its file and its added and removed lines, so it stays on a hunk a push only moved and is cleared from one the push changed. A file whose hunks all carry one is viewed, which the code host is told where it keeps per-file viewed state.
_Avoid_: Seen, read mark, reviewed (for a hunk)

**Suggested change**:
A comment on lines of the head that holds the lines as the reviewer would have them, in a `suggestion` block the code host offers to apply.
_Avoid_: Patch, fix-up, proposal

### Time entries

**Time entry**:
Time spent on a task on one day, with an optional note.
_Avoid_: Log, time log, session, record

**Running**:
The state of the one time entry the clock is currently counting. At most one time entry is running, and it is always on today's date.
_Avoid_: Open, active, timer (as a separate thing the user sees)

**Saved**:
The state of a time entry that is not running.
_Avoid_: Closed, stopped

**Rounding**:
The rule a saved time entry's time follows: exact, or to the nearest, the next or the last step of 1, 5, 10 or 15 minutes, then up to a minimum per entry. The user picks one in Settings, and whether typed hours follow it. Only the rounded time is shown, committed and synced. A rule change re-rounds every entry of a week not yet submitted.
_Avoid_: Snapping, increment, billing rule

**Exact time**:
The time a time entry was counted or typed with, before rounding. Ajour keeps it out of sight: a rule change re-rounds from it, and Continue counts on from it.
_Avoid_: Raw time, real time, actual time

**Committed**:
A saved time entry whose committed copy matches it: the external timesheet holds it as it is in Ajour. Editing it makes an updated change.
_Avoid_: Submitted, synced, sent

**Committed copy**:
The values of a time entry as it was last committed: its day, project, task, note and duration.
_Avoid_: Snapshot, fingerprint, synced copy (that is a time sync's)

**Synced copy**:
The values of a time entry that Ajour and the other system of a time sync last agreed on: its day, minutes, whether it runs, project and task. It is not the committed copy: the timesheet tool learns of an entry only through a commit. When a later change there can't be taken, such as a move to a project the connection doesn't manage, the synced copy holds back Ajour's older values, which aren't sent while the entry keeps them. See ADR 0018.
_Avoid_: Committed copy, remote copy, mirror

**Non-working day**:
A weekday whose Time capacity is zero, Saturday and Sunday by default. Its time stays out of the commit until the user moves it to a working day. When no weekday has capacity, no day is non-working.
_Avoid_: Weekend (for the rule), day off, holiday

**Submitted week**:
A week the user locked after committing every change: its entries are read-only, for agents too, until the user, or an agent they ask, reopens it. The code calls it a locked week.
_Avoid_: Closed week, finalized week, frozen week

**Change**:
A time entry that differs from its committed copy: added (never committed), updated (its copy differs) or deleted (committed, then deleted, kept as a tombstone).
_Avoid_: Diff, delta, dirty entry

**Timesheet**:
One person's time entries for one week, committed to an external timesheet tool.
_Avoid_: Time report, time card

**Calendar event**:
One occurrence of an event in the user's calendar, as a calendar plugin reports it: when it starts and ends, its title and the user's reply. Ajour fetches events per week and never stores them (ADR 0005).
_Avoid_: Meeting (in code; the UI may say meeting), appointment

**Suggestion**:
A calendar event shown on its day in the Time view for the user to add as a time entry or dismiss. Nothing becomes an entry until the user adds it.
_Avoid_: Proposed entry, draft entry, pending entry

**Event rule**:
What Ajour remembers about one recurring calendar event: the project and task to fill in for every occurrence, or that every occurrence is hidden. The same thing as a repository rule, for a meeting series.
_Avoid_: Rule, series, occurrence (in user-facing text; say "remembered meeting" and "hidden meeting")

**Selection**:
The time entries, on the Day list or the Week Days cards, that a selection-wide action applies to. At most one of the two views holds a selection at a time.
_Avoid_: Multi-select, bulk selection, checked entries

**Focused entry**:
The one time entry that has keyboard focus. Single-subject actions such as Edit, Continue and Stop apply to it, even inside a selection.
_Avoid_: Active entry, current entry, highlighted entry

**Anchor**:
The entry a Shift+click or Shift+arrow range starts from: the last entry selected without Shift.
_Avoid_: Pivot, range start

### Time entry actions

**Continue**:
Count more time for a time entry's work. On today's entry it resumes that entry. On another day's entry it starts a new running entry today with the same task and note.
_Avoid_: Restart, resume (as the user-facing label)

**Discard**:
Throw away the time counted by a running entry since it last started.
_Avoid_: Cancel, delete (for a running entry)

### Extensions

**Plugin**:
An installable extension of Ajour that provides one or more capabilities: backlog, schema, code host, calendar, team, project source, time sync or sign-in. When a plugin provides more than one of backlog, code host, calendar, team, project source and time sync, the user turns each on and off separately, as Backlog items, Pull requests, Calendar events, Projects, Managed projects and Time entries.
_Avoid_: Extension, add-on, integration, connector

**Plugin source**:
A git repository with an `ajour.json` that lists plugins, their versions and the hashes of their files. The user keeps a list of them; the official one is there by default. See ADR 0012.
_Avoid_: Catalog, index, store, marketplace

**Signed plugin**:
A plugin installed from a plugin source whose `ajour.json` signature verified with the key the user approved or an official key. Any other plugin is **unsigned**, including one installed from a file.
_Avoid_: Verified, trusted, official plugin

**Connection**:
One place a plugin talks to, such as an Azure DevOps organisation or a Jira site, with its own settings. Its credentials are either its own or an account it may use through a grant. A plugin can have several connections.
_Avoid_: Integration, instance, account (for a connection)

**Team**:
A group of people who share one set of projects and tasks through a team plugin. A workspace can connect to several teams.
_Avoid_: Backend, server, workspace, organization

**Project source**:
A plugin capability that provides a read-only snapshot of the user's projects, tasks, assignments and budgets from a system that holds the truth about them. Ajour never writes to it, and names it by the label the plugin gives.
_Avoid_: The product's name (such as Chronops) in Ajour, project sync, project connector, team (that capability syncs both ways)

**Time sync**:
A plugin capability that keeps a live copy of the user's time entries in another system, both ways, on the projects its project source manages, and on the projects the user gave a time sync target. It is not a commit: the timesheet tool gets a week only through Commit. Its switch, Time entries, starts off. See ADR 0018.
_Avoid_: The product's name in Ajour, time push, live commit, sync (alone)

**Time sync target**:
Where a project that a time sync connection doesn't manage sends its time for that connection: one of the connection's managed projects and one of its tasks, by their ids there. Each entry on the project is sent as an entry on that task would be, and stays on its own project and task in Ajour. Personal, like Local only. No target means the project sends nothing. A task can override it: Same as project, the default, Don't send, or another of the connection's tasks; the override wins, even when the project sends nothing. See ADR 0039.
_Avoid_: Mapping, time mapping, Commits as (that is what a commit sends the time as), the product's name

**Check** (time sync):
A time sync round that sends the cursor of the plugin's last full answer and no changes, while nothing the rules read changed in Ajour since. A plugin whose other system keeps a change marker, a version that moves on every time entry write there, answers it unchanged without listing. Ajour asks every 5 seconds while its window shows. See ADR 0021.
_Avoid_: Poll, ping, heartbeat

**Backlog** (capability):
A plugin capability that syncs backlog items, with their descriptions, estimates and comments, between Ajour and a source tool such as Azure DevOps, Jira or GitHub issues. Say "backlog capability" wherever the user's backlog could be meant.
_Avoid_: Connector, integration, sync plugin

**Schema**:
A plugin capability that defines how projects and tasks map to an external file layout, such as Workday.
_Avoid_: Data shape, project data shape (in user-facing text)

**Code host**:
A plugin capability that provides the user's pull requests from a tool such as GitHub or Azure DevOps, and carries out the user's reviews, comments and merges there.
_Avoid_: Git provider, PR plugin, forge

**Calendar**:
A plugin capability that provides the user's calendar events for a date range, from a tool such as Google Calendar, Outlook or Exchange. Read-only.
_Avoid_: Calendar sync, calendar integration

**Sign-in** (capability):
A plugin capability that offers sign-in with a service such as Microsoft or Google. The plugin only declares the service; Ajour runs the sign-in and holds the accounts.
_Avoid_: Authentication, SSO, identity provider, account (for the capability)

**Account**:
One person's sign-in with a service such as Microsoft or Google, which Ajour holds for them. Plugins use an account only through a grant.
_Avoid_: Login, identity, credential, token, session

**Vault**:
Where Ajour keeps the secrets you give it, such as tokens, secret addresses and accounts, protected by the operating system. No plugin can read it, except through a command it was allowed to start, and Ajour never shows a stored value.
_Avoid_: Keychain, password manager, secret store

**Token**:
A secret you paste into a connection, such as an API token or a personal access token, that lets a plugin reach a service without a sign-in. It belongs to that one connection.
_Avoid_: Key, password, PAT (in user-facing text)

**Grant**:
The user's approval for one plugin to use one account, for what that plugin says it needs, such as reading work items. The user approves it once, and is asked again only when the plugin asks for more.
_Avoid_: Share, authorization, token (in user-facing text, say "Used by" and "Allow")

**Access**:
What a plugin declares it will reach: its hosts and endpoints, the accounts it wants to use, the commands it starts, and its agent prompts. The user approves it at install, and again whenever an update widens it.
_Avoid_: Permissions, scopes, capabilities (a capability is what a plugin provides, not what it reaches)

**Access choice**:
Something one connection may do that the user turns on for that connection, such as "Edit work items", which unlocks part of a plugin's access and names the token scope it needs. Every access choice starts off, except one the plugin marks as always on.
_Avoid_: Permission, scope, toggle, feature flag

**Handoff**:
A coding tool's thread linked to one backlog item, with its tool, repository folder and current state, the worktree it runs in when Ajour started it in one, and the connection it runs through when its tool uses one. Removing a handoff from the item leaves the thread in the tool. A thread the user started on their own becomes a handoff when its title names the item's key in brackets and the user links it from the item's Handoffs card; until then it is a found thread.
_Avoid_: Agent run, agent session, job

**Close** (handoff):
Ask a handoff's tool to stop the thread's work and close the thread, then remove the handoff from the item. A tool that closes threads either keeps the conversation, where the user can reopen it (Close in <tool>), or deletes it for good (Delete in <tool>, which asks first). Remove from item, by contrast, leaves the thread in the tool.
_Avoid_: Archive (one tool's way to close), settle (that is a backlog item's), kill

**Started** (handoff state):
The state of a handoff whose tool can start a thread but doesn't report its state, such as Copilot CLI. Ajour never checks it again; the user opens the thread in the tool to follow it. The other common states are Working, Needs you, Ready, Done, Failed, Gone and Unknown, which the tool reports.
_Avoid_: Running, launched, sent

**Tool feature**:
What a handoff tool supports, as it declares it: Starts threads (every tool), Follows state (`followsState`), Finds threads (`listsThreads`), Updates within seconds (`hooks`, only for a tool that follows state), Closes threads or Deletes threads (`closesThreads`), and Makes its own worktree (`ownWorktree`), for which Ajour makes none: Start in decides whether the tool makes one, by the branch and the source branch Ajour sends it. Ajour uses only a tool's features, as the tool declares them now.
_Avoid_: Capability (that is the plugin's), ability

**Tool switch**:
Whether Ajour uses one handoff tool on this computer, turned on or off on its plugin's page. Every tool starts off. Only a tool that is on takes new hand offs, is detected and offers found threads; a tool turned off keeps its handoffs, which still refresh and open. With no tool on, the Hand off button reads Choose your tools.
_Avoid_: Enabled tool, tool activation (activation is the plugin's), preference

**Hand off**:
To start a thread for a backlog item in a coding tool, from the item's page, its row menu or the command palette. The verb is two words ("Hand off to T3 Code"); the thing it makes is a handoff.
_Avoid_: Send to agent, delegate, dispatch

**Handoff hook**:
The address a coding tool posts to when its thread stops, needs the user or ends, so Ajour refreshes that handoff at once instead of at its next check. Each handoff has its own, on this computer only; a post says only "look again", never what the state is (ADR 0020).
_Avoid_: Webhook, callback, push

**Worktree**:
A git worktree Ajour made for one backlog item inside a repository folder, at `.ajour/worktrees/aj-<item key>`, with the branch Ajour created for it. An item without a key gets `aj-` and the first 8 characters of its own id. A hand off starts in it, so two items of one project don't edit the same checkout, and a later hand off of the item starts in its newest one. Ajour keeps the list on this computer only. A worktree a tool makes for itself is not one: Ajour doesn't list it (ADR 0022).
_Avoid_: Checkout, copy, clone, workspace

**Start in**:
Where a hand off runs: the main folder, a new worktree, or a worktree the item already has. Settings › Worktrees holds the default for this computer, Main folder, New worktree or Ask each time, with New worktree on a fresh install, and it never syncs. A project can override the default on this computer, on its page. The user can choose it for one hand off in the hand-off sheet, the Start in dialog and Review prompt. A tool that makes its own worktree follows it too: under New worktree it makes one, and a worktree the item has counts as New worktree for it.
_Avoid_: Location, target, destination, mode

**Main folder**:
The repository folder itself, as the place a hand off starts in when it gets no worktree. A hand off also starts there when the folder isn't a git checkout and when the computer has no git. Ajour creates no branch there: the tool works on what is checked out, or makes its own worktree from the branch name it is sent. A tool that makes its own worktree always starts from it, and makes none when Start in says Main folder.
_Avoid_: Root, base folder, main worktree, repository root

**Clean up**:
Ajour removing worktrees by itself, by two rules of Settings › Worktrees: those of finished items, a number of days after the item became done, settled or archived, and unused ones, a number of days after the last hand off or thread change. It keeps a worktree with uncommitted or untracked files, a thread that is Working or Needs you, or a change in the last hour, and it never deletes a branch. The window starts each round, at launch, once an hour and from Clean up now.
_Avoid_: Garbage collection, purge, prune, sweep

**Source branch**:
The branch a new worktree's branch starts from, such as `origin/main`. The user picks it for one hand off in the branch finder. Without a pick it is the one last picked for that repository folder on this computer, else the remote's default branch, else the branch checked out in the main folder. The new branch never tracks it. A tool that makes its own worktree receives it with the branch name.
_Avoid_: Parent branch, upstream, origin branch

**Process broker**:
The part of Ajour that starts a process for a plugin, such as `t3 thread start`, after checking the plugin's access, its gates and its command mode. A plugin never starts a process itself (ADR 0019).
_Avoid_: Shell, launcher, runner (the agent runner is something else)

**Declared command**:
A command a plugin names in its manifest, with the shape of each argument. The user approves it with the plugin's access.
_Avoid_: Allowed command, whitelisted command

**Command mode**:
What a plugin may do with a command it didn't declare: Always ask, Auto (runs commands Ajour knows are read-only, asks for anything else) or Accept everything. Only the user changes it.
_Avoid_: Yolo (in user-facing text), trust level, permission mode

**Command review**:
The checks Ajour runs on a command a plugin didn't declare: a fixed set of rules, then the command reviewer if the user downloaded it. The rules mark a command safe only from a short allowlist of read-only commands; anything else is risky. A review can only make Ajour ask or refuse, never let a command through.
_Avoid_: Scan, vetting, approval

**Command reviewer**:
A small model Ajour can download, on the user's request, to mark commands risky that no rule names. It runs on the user's computer.
_Avoid_: AI check, classifier (in user-facing text), guard

**Held change**:
A change to a synced item that its connection refused because its access choices don't include editing work items, such as a settle, an estimate, a description or a comment. Ajour keeps it on this computer, as the user left it, and sends it only when the user approves it in Sync review. Turning editing on is not that approval.
_Avoid_: Queued write, pending change (a pending write still goes on its own), draft

### Agents

**Agent**:
A program driven by an LLM that uses Ajour through MCP, such as Claude Code or Codex.

**Agent client**:
One configured connection for an agent, with its own name and token, such as "Claude Code on this Mac".

**MCP endpoint**:
The one address on the user's machine through which agents reach Ajour. It answers only agent clients. Until the user turns MCP on, it answers only an agent conversation's own client: a pull request conversation's, which reaches none of the user's data, or a timesheet chat's, which Ajour creates for the chat the user started (ADR 0025).
_Avoid_: MCP server (in user-facing text), API

**Agent tool**:
One operation an agent can call through the MCP endpoint, such as listing time entries or starting a time entry. An agent tool does exactly what the same action does in Ajour, with Undo. Every action the user takes in Ajour has one, or a written reason it has none, and no agent tool changes a trust setting (ADR 0042).
_Avoid_: Command, function, action (for the MCP operation)

**Trust setting**:
A setting that decides what agents and plugins may do or reach: Settings › MCP, a connection's agent access and secrets, plugins and their approvals, Settings › Agents, Deck's consents and clones, review bots and the review policy, and the vault. Only the user changes one, in Ajour's window. No agent tool does, so text an agent reads, such as someone else's comment, can't widen what agents may do (ADR 0042).
_Avoid_: Permission, security setting, admin setting

**App control tool**:
An Agent tool that acts on Ajour itself rather than on the user's data, such as running a scheduled task now or changing one, changing the user's preferences, or adding a workflow state. The timesheet chat and the MCP clients the user adds have them. A plugin's agent task never declares one, so a plugin can't plant or run a lasting prompt (ADR 0042).
_Avoid_: Admin tool, settings tool, system tool

**Agent session**:
A stretch of work an agent announces, with a title, a deadline it extends, progress updates and an outcome. A runner-started session belongs to one Agent run.
_Avoid_: Transaction, job

**Question**:
Something an agent asks the user during an agent session. It waits until the user answers.

**Agent task**:
A task for an agent. A plugin task is one a plugin declares, such as "Enter in Workday": a prompt, its settings and where its button shows, and no plugin code runs. A core task is one Ajour defines.

**Agent run**:
One agent task Ajour started: a coding agent CLI with Ajour's and the task's prompts, its own agent client and agent session. Ajour ends the session and revokes the client when the CLI exits.

**Core task**:
An agent task Ajour itself defines, not a plugin, such as Deck's guide, ask and chat, or a timesheet chat's message. It runs as an agent turn, without the timesheet rules an agent run follows.
_Avoid_: Built-in task, Deck run

**Agent conversation**:
The agent's conversation about one pull request, or one timesheet chat, which its core tasks share one turn after another. A pull request's tools answer for one head at a time: a turn about a new head keeps the conversation and tells the agent the head changed. Ajour holds one at a time, and closes it when a turn comes for another pull request or chat, when the agent or its model changes, or when it is idle. Coming back resumes it.
_Avoid_: Agent session (that is the timesheet's), chat, thread

**Agent turn**:
One message to an agent conversation and the answer it streams back. Only one agent turn or agent run goes at a time across Ajour; a turn that has to wait says what it waits for, another turn or an agent run, and any turn can be stopped.
_Avoid_: Run, request, ask (an Ask is one kind of turn)

**Agent slot**:
The one place across Ajour where an agent works at a time. An agent run holds it for the whole run, an agent turn only while it runs, and an idle agent conversation never; the others wait in the order they asked. Only its holder drives Ajour's Chrome window. The code calls it the turn slot (`turn-slot.ts`).
_Avoid_: Lock, queue, turn slot (in user-facing text)

**Timesheet chat**:
One chat in the agent panel where the user talks to their agent about their timesheet, and asks it for what they would do in Ajour. Each is its own agent conversation, and each message an agent turn, which may carry images, such as a calendar to fill a week from; Ajour keeps them for that turn only. Its agent has the tools a client the user creates has, without agent sessions, and works with MCP off. A change it makes applies at once, as one action with one Undo. See ADR 0025.
_Avoid_: Assistant, copilot, Deck chat (that is a pull request's)

**Scheduled task**:
A prompt Ajour sends to the user's agent at a time of day, on the days the user picked, while Ajour runs. It has a name, a switch and its last run. The user adds one in Settings or asks the timesheet chat to; an agent client can add one too, and its row names that client. The chat and the clients the user adds can also change one or run it now. See ADR 0030.
_Avoid_: Rule, routine, cron job, automation

**Scheduled run**:
One time of a scheduled task, claimed once with the local API: it runs as a timesheet chat Ajour starts, or is skipped when Ajour was closed at that time. A task with Run missed times runs such a time late instead, for the day it was due (ADR 0041). Its outcome is the task's last run: done, failed, stopped or skipped.
_Avoid_: Job, execution

**Occurrence**:
One time a scheduled task is due: the task's time on one of its days. A scheduled run claims an occurrence, and the local API records each once.
_Avoid_: Tick, trigger

**Window capture**:
The image of one desktop app's window a scheduled run takes before its chat starts, for its agent to read, as the first message's image. Ajour brings the window up, first presses the keys the user set for the task, if any (#1046), captures it, then presses the task's keys after, if any, to put the app back; the agent never clicks or types in the app, and Ajour never captures the screen. See ADR 0031.
_Avoid_: Screenshot of the screen, screen capture, screen reading

**Ajour's Chrome window**:
The one Chrome, with Ajour's own profile, that Ajour starts and keeps for its agents when Settings › Agents' browser is Ajour's Chrome window, as opposed to My Chrome, the user's own. Agent runs, scheduled runs' chats and the user, from Settings' Open Ajour's Chrome, share it. It stays open between answers, so a sign-in the user makes there is kept for later runs, and each run or chat continues on its own page; only the agent slot's holder drives it. Ajour closes it when it quits, or after 15 minutes when no agent may drive it and the window the user opened is closed. See ADR 0032.
_Avoid_: Agent browser, headless browser, Playwright's browser

**Agent indicator**:
The corner control that shows whether agents are idle, active, waiting for the user, failed or in error.

**Agent panel**:
The panel the agent indicator opens, with the timesheet chats, the agent sessions, their questions and the activity list.

**Repository folder**:
A folder on this computer that the user associates with an Ajour project. A project can have several. Its stable id resolves to an absolute path in the local API. Paths and the last-used choice never sync with a team. Removing it forgets the association and its worktrees, and leaves files in place.

_Avoid_: clone, working directory or repository path for the saved association. A repository folder does not promise that Git is initialized there.

**Remembered command approval**:
A user's permission to repeat one exact executable name, argument list and repository folder id for a plugin. It also covers the same command in one of that folder's worktrees. It ends when the plugin's version, package, signature or development directory changes. The user can remove it on the Access tab.
