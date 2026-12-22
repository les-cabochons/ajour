# Agents and MCP

Ajour can let an AI agent, such as Claude Code or Codex, read and change your time entries, running entry and backlog. It does this through MCP, the Model Context Protocol. For example, an agent can start an entry on the item it works on, or prepare your week's timesheet lines.

<Shot name="settings-mcp" alt="Settings › MCP with one agent client" />

::: warning Your data goes to the agent's model provider
When an agent uses Ajour, it sends what it reads, notes included, to its model provider. MCP is off until you turn it on.
:::

## Turn on MCP

1. Open **Settings › MCP** and turn on **Allow agents**.
2. Under **Clients**, type a name such as `Claude Code on this Mac` and press **Add client**.
3. Copy the token now. Ajour shows it once, and keeps only a hash of it.
4. Copy the setup command for your agent. For Claude Code:

   ```sh
   claude mcp add --scope user --transport http ajour \
     http://127.0.0.1:8787/mcp/ajour \
     --header "Authorization: Bearer <token>"
   ```

   For Codex, Ajour shows the block to add to `~/.codex/config.toml`.

Create one client per agent, so you can revoke one without the others. **Revoke** cuts a client off at once. Turning **Allow agents** off disconnects every agent.

The [`ajour` command](/terminal/) is a client too. Name its client `Terminal`, and connect it with `ajour connect`.

Agents that follow the engineering skills, such as `wayfinder`, `to-spec` and `to-tickets`, can reach your tracker through Ajour rather than `gh` or `az boards`. See [Ajour MCP as the issue tracker](/app/mcp-tracker).

## What agents can do

| Kind          | Tools                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read          | The running entry, time entries with each day's target, an entry by the start of its short id, projects with their pinned tasks and what each task commits as, archived ones when asked, backlog items, [specs](#specs) and their trees, the week's changes since its last commit, the week's lines as the Commit page builds them, and whether the week is submitted, with its committed hours and pace. |
| Time          | Start, stop, edit and discard the running entry. Continue an entry. Create, edit, move, duplicate and delete entries, one or several at a time. Put a day's entries in order. Mark changes as committed, mark committed entries as not committed so the next commit sends them again, and submit or reopen a week.                                                                                        |
| Projects      | Create, edit, archive and restore projects, and put them in a new order. An edit changes the names, code, color, icon, Local only, favorite, rounding, plugin properties and where the project's time goes for a time sync connection.                                                                                                                                                                    |
| Tasks         | Create a project's tasks, or restore an archived one by its name. Rename them, change their budget, what they commit as, their plugin fields and where time sync sends their time. Star them and give them a shortcut. Archive, restore, merge and reorder them.                                                                                                                                          |
| Calendar      | Read the meetings the Time page suggests from your [calendar](/time/calendar-suggestions), titles and times included, and add, dismiss, hide or forget them as you would.                                                                                                                                                                                                                                 |
| Backlog       | Create, edit, move, reorder and delete items, and pin them to the sidebar. Settle and unsettle, snooze and unsnooze, archive and restore them. Settling an item that waits on you hands it back to an agent, as the Settle dialog does. Change a synced item's source state and description only where you allow it. See below.                                                                           |
| Comments      | Read a synced item's comments, post one, edit your own, and react to any, only where you allow it. Comment and snooze an item in one step. See below.                                                                                                                                                                                                                                                     |
| Pull requests | Read the pull requests [Deck](/deck/) lists, add comments to your draft review, edit and remove them, and settle, unsettle, snooze and unsnooze pull requests. Your draft goes out only when you send it from Deck: no agent posts, replies, resolves or merges.                                                                                                                                          |
| Schedule      | List, add, change, run now and remove your [scheduled tasks](#scheduled-tasks). Agents you connect yourself have full access. An agent task a plugin declares can only list them.                                                                                                                                                                                                                         |
| Sync          | Sync a connection now, as **Sync now** does. In [Sync review](/plugins/sync-review), send a held change, resolve a description or estimate conflict, and import or dismiss staged items. Only agents you connect yourself, never an agent task.                                                                                                                                                           |
| Settings      | Read and change your preferences in Settings, such as "my Fridays are 6 hours now", and add, rename, move and remove workflow states, with Undo. Not what agents and plugins may do, nor updates. Agents you connect yourself and the agent panel only, never an agent task.                                                                                                                              |
| Commits       | Read your own git commits between two dates, from the repository folders of your projects. See below.                                                                                                                                                                                                                                                                                                     |
| Conversation  | Report what they are doing, and ask you a question.                                                                                                                                                                                                                                                                                                                                                       |
| Diagnostics   | Read Ajour's local log, the events **Settings › Diagnostics** shows, to find out why something failed. Only agents you connect yourself, never an agent task.                                                                                                                                                                                                                                             |

The log holds only what Ajour wrote while **Write events to a local file** was on, in **Settings › Diagnostics**. When it is off, the agent says so and asks you to turn it on and try again.

Agents can do what you do in Ajour, except change what agents and plugins may do: **Settings › MCP**, a connection's agent access, plugins and their approvals, **Settings › Agents**, updates and the log's sensitive fields stay yours, so text an agent reads, such as someone else's comment, can't widen its access. Agents can delete time entries and backlog items, and discard the running entry, but nothing else. A backlog item an agent deletes leaves Ajour only: it stays in its tracker. Their changes go through the same actions as yours, with the same Undo toast. An agent can also press the Undo of its own last change while the toast shows, so it can take back a mistake, or you can ask it to from the terminal.

A submitted week is read-only for agents too: Ajour refuses their writes to it with the reason.

### Specs

When a process is on for a connection, in the connection's **Process** section of **Settings › Plugins**, agents read its specs as **Group: Spec** shows them on the Backlog page:

- `list_specs` gives each spec's source state beside its Spec progress, who it's with, and how many items in it need you.
- `get_spec` gives one spec's items in blocking order, Start, Then and Last, each followed by its subitems, with its source state, who it's with, what blocks it, and how many items under it need you.
- `get_work_item` adds an item's spec, who it's with and what blocks it.

They give at most 200 specs or items at a time, and the agent asks for the next ones; when the list changes in between, the agent starts again from the first. With no process on, they say so, as Backlog does: **Turn on a process for this connection**. When Ajour can't read your plugins in time, they say so and the agent tries again, rather than read a process you turned on as off.

### Who has an item

With a process on, an agent can hand an item to you, take it, or leave it with no one, without knowing the tracker's convention:

- `set_work_item_with` puts an item with an agent, with you, or with nobody, by writing what the item's process says: its labels or tags, its state, its assignee. When it hands an item to you, the agent gives its reason, and Ajour posts it as a comment that starts with the process's marker, such as **Needs you: Which paper sizes do you want?** That's the reason Needs you shows.
- `assign_work_item` assigns a person, you, or no one.
- `set_work_item_labels` adds and removes labels, or tags in Azure DevOps.
- `set_blockers` adds and removes the items that block it: issue dependencies in GitHub, Predecessor links in Azure DevOps. A blocker must be on the same connection as the item.

They go to the tracker at once, with no Undo, like the agent's other changes to synced items, and need **Read and write** on the item's connection. When the connection's **Edit work items** is off, the change and the reason wait for you in [Sync review](/plugins/sync-review), and the agent hears that the tracker is unchanged.

Ajour refuses, with the reason, rather than leave the item half done: when the item is done in Ajour or isn't in a spec, when no process is on, when the plugin can't write labels, assignees or blocking links or post comments, or when the process's own rules would leave the item with someone else, such as a research item that stays an agent's whoever claims it.

### Refreshing items

When an agent changes your tracker directly, with `az boards` or `gh` rather than through Ajour, it calls `refresh_work_items` so Ajour shows the change at once. It names up to 50 items: Ajour reads each one again from its tracker, and a spec with every open item under it that Ajour has. An item the agent created in the tracker this way, or moved under the spec there, appears at the next full sync. It changes nothing in the tracker and sends nothing to it, not even an estimate you are still editing, which goes as it would have. The agent hears which items refreshed and why any didn't, such as an item only in Ajour, or the items of a spec's tree its tracker didn't return.

When a coding tool you handed an item to finishes a turn, Ajour refreshes that item's spec on its own, so the spec is current when you look. It skips a connection that is paused, set to sync by hand, or rate-limited by its tracker.

### Creating specs and items

An agent can create a spec, and the items under it, in your tracker, as the connection's process creates them, such as a GitHub issue labelled `ready-for-agent`:

- `create_spec` creates a spec in a repository or project, as the first process on there says, or the one the agent names, such as Wayfinder.
- `create_work_item` with `source` creates an item in its parent's tracker, one level below its parent, or at the top of a repository or project. Without `source`, it creates an item only in Ajour, as before.

The agent can say who has it, an agent, you or nobody, and Ajour writes the process's change with it. A create goes to the tracker at once, with no Undo, and the new item joins your backlog. Its Activity shows it created by the agent, such as **Claude Code via Ajour MCP**. Ajour never deletes an item from your tracker.

Creating is off until you turn on **Create work items** on the connection, in **Settings › Plugins**, beside **Read and write** agent access. Until then, Ajour refuses and creates nothing. It also refuses, creating nothing, when no process is on for a spec, or when the tracker lacks a label or type the process needs. The agent can also name the items that block the new one, linked right after the create; since blocking links count as edits, that needs **Edit work items** on too. With it off, Ajour refuses the create rather than hold part of it, and tells the agent to create the item first and then add the links with `set_blockers`, which Ajour holds for you in [Sync review](/plugins/sync-review). When a step after the create fails, such as linking the parent or a blocker, the agent hears what's missing and which item it created, so it fixes that rather than creating the item again. When Ajour can't tell whether the tracker created it, such as when the connection drops during the create, the agent hears so, and to look for it before creating it again. A new item stays in your backlog through the next syncs, even a spec with nothing under it yet.

On Azure DevOps, an item created under a parent goes in its parent's project, area path and iteration. A spec, or an item at the top of a project, goes in the project's root area with no iteration, unless the agent gives `create_spec` an `area` or an `iteration`, such as `Payments` or `Sprint 13`. Other trackers have neither, so Ajour refuses them there and creates nothing. When Azure DevOps requires a field Ajour doesn't fill, such as a custom field, the agent hears which one, and nothing is created.

### Comments

A synced item's [comments](/backlog/comments) are other people's words, often a client's, so agents get none of them until you allow it. Set **Agent access** on each connection, in **Settings › Plugins**:

- **None**, the default: agents can't read or post comments on the connection's items.
- **Read**: agents can read the comments. What they read goes to their model provider, like the rest of your data.
- **Read and write**: agents can also post a comment, settle or snooze an item with one, edit your own comments, and add or remove your reactions. Each goes to the source at once, with no Undo, like the agent's other changes to synced items. When the connection's **Edit work items** is off, a comment or an edit waits for you in [Sync review](/plugins/sync-review) instead. A reaction doesn't wait: the agent hears why the source refused it, as you would. An agent edits only comments you wrote, as the comment's **Edit** does.

The connection's row shows **Agents read comments** or **Agents read and write comments** while you allow it.

### Changes to synced items

An agent's change that reaches a synced item's source, such as moving or settling it, changing its source state, priority, title, labels or assignee, or putting it with someone, needs **Read and write** on the item's connection too. **None** and **Read** refuse it, with the reason, and nothing changes in Ajour or the source. With **Read and write**, the connection's **Edit work items** decides whether the change goes to the source at once or waits for you in [Sync review](/plugins/sync-review). The connection's row then also says **change items**, such as **Agents read and write comments and descriptions, and change items**.

### Synced descriptions

When a backlog plugin writes [descriptions](/backlog/items#description) back to the source, an agent can change one only with **Read and write** on the item's connection. **None** and **Read** refuse the change, with the reason. The connection's row then also names descriptions, such as **Agents read and write comments and descriptions**.

The agent's change goes through your own save, with the same rules:

- **No Undo for the text.** Ajour saves it, then writes it to the source at once. A change to the title or another field in the same call, and the project and task its [timelog](/backlog/items#frontmatter) sets, keep their Undo toast.
- **Merging.** Changes made in the source to other lines are merged. A change there to the same lines writes nothing: the agent hears of the conflict, and you resolve it in [Sync review](/plugins/sync-review#resolve-description-conflicts). A failed write keeps the text in Ajour, and the agent gets the reason.
- **Read-only descriptions stay read-only.** Ajour refuses a description the plugin cannot write, or one too long for Ajour. A description whose formatting has no Markdown form, such as an underline, is refused unless the connection has **Allow lossy conversion** on. Then the agent's change saves without asking, as if you pressed **Save anyway**.
- **Length.** A text longer than the source takes is refused.

### Scheduled tasks

In the desktop app, **Settings › Scheduled tasks** lists prompts Ajour sends to your agent at a time of day, such as "Turn today's commits into entries" every weekday at 18:00. Each one runs as a chat in the agent panel.

A task runs only while Ajour runs. A time Ajour missed because it was closed is skipped, unless the task has **Run missed times** on. Then Ajour runs it once it opens, for the day it was due: a calendar scan at 9:00 that Ajour missed until 11:00 runs at 11:00. **Missed times to run** says how many of the latest missed times run, 1 by default, and **Days back** how old one can be, 7 days by default.

You can also ask for one in the agent panel: type **/schedule**, finish the sentence, and send it. The agent reads the time and days from your words, asks when the time isn't clear, and confirms the schedule back, such as "Weekdays at 18:00". Its change shows with **Undo**, which removes the task again, puts back what it changed, or brings back one it removed. An agent connected over MCP can add, change and remove tasks too, and the task's row says who added it, such as **Added by Claude Code**.

Ask the agent to run a task now, such as "run my calendar scan now", and it does what **Run now** does, also for a task that is off. The run is its own chat. In the agent panel it starts once the agent's reply ends, since the agent answers one chat at a time, and the reply shows **Started** with **Open** to go to the run's chat. Ask it to change a task, such as "turn off my daily commits" or "move it to 19:00", and it does what **Edit** and the switch do. Only **Settings › Scheduled tasks** sets the window a task reads. A plugin's agent task can't run or change your tasks.

### Commits

An agent can read your own commits between two dates, at most 62 days apart, to turn a day's work into entries. Ajour runs git in each repository folder of your projects, the folders a [hand off](/backlog/worktrees) works in, and keeps only the commits whose author email is that folder's git `user.email`, on any local branch. Each commit comes with its hash, time, subject, branch, folder and project. A folder Ajour can't read is listed with why, and doesn't stop the others.

## Agent tasks

A plugin can also ask Ajour to start an agent for a task, such as [Workday (agent)](/plugins/workday-agent), which enters your week in Workday. Ajour runs the agent with its own instructions only: your own skills, settings, plugins and MCP servers stay out. The agent gets your Ajour data and a Chrome window, and nothing else: no shell and no files.

In **Settings › Agents**, pick:

- **Agent**: Claude Code, Codex or OpenCode. Ajour shows the version of each one installed on this computer, and greys out the others.
- **Browser**: **Ajour's Chrome window** opens Chrome with a profile only Ajour uses. **My Chrome** uses your own Chrome profile through Playwright's Chrome extension, with every site you are signed in to.
- **Model**: leave it empty for the agent's default model.

A plugin's task settings are on its page in **Settings › Plugins**, once for all its tasks. One task runs at a time. Its session shows in the agent panel with **Stop**.

The same agent answers your questions about a pull request in [Deck](/deck/#ask-for-more-detail). Those need no MCP: the agent reads only that pull request. **Questions about pull requests** lists the repositories you allowed it to read, with **Revoke**. A question waits while an agent task runs, and an agent task waits while an answer is written.

## Watch your agents

While MCP is on, an indicator at the bottom right of the window shows what agents are doing: **Working**, **Needs input** when one asks you a question, or **Error**, **Failed** or **Stalled** when something goes wrong. **Agents idle** shows as a dot until you point at it. Click the indicator for the agent panel, with each session's activity and a field to answer questions.

## Limits

- MCP works only while the Ajour window is open. With the window closed, agents get the message "Open the Ajour window to use this tool."
- Ajour listens on `127.0.0.1` only, so agents must run on the same machine.
- Browser pages cannot call the MCP endpoint.
