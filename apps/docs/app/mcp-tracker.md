# Ajour MCP as the issue tracker

The engineering skills, `wayfinder`, `to-spec`, `to-tickets`, `implement` and `triage`, read a repository's `docs/agents/issue-tracker.md` to learn how to reach its tracker, usually with `gh` or `az boards`. This page is the **Ajour MCP** variant of that file. With it, an agent reaches your GitHub or Azure DevOps tracker through [Ajour's MCP server](/app/agents), so what it writes shows in your [Backlog](/backlog/) at once, under its spec, with who each item is with.

The skills don't change. Only the tracker doc does.

## Set up

1. [Turn on MCP](/app/agents#turn-on-mcp) and connect your agent.
2. In **Settings › Plugins**, on the tracker's connection:
   - set **Agent access** to **Read and write**;
   - turn on **Create work items**, so agents can create specs and items;
   - on Azure DevOps, turn on **Edit work items**, so tags, assignees, states and Predecessor links go to the tracker at once. With it off, they wait for you in [Sync review](/plugins/sync-review). GitHub has no such choice: its edits always go at once.
3. In the connection's **Process** section, turn on the profile your skills follow:
   - on GitHub, **Wayfinder** for `wayfinder` maps, and **Matt Pocock skills** for `to-spec` and `to-tickets`;
   - on Azure DevOps, **Feature → PBI → Task**. Azure DevOps has no Wayfinder profile.

   With both GitHub profiles on, put **Wayfinder** first, with **Move up**. Ajour reads an item by the first profile that matches it, and **Matt Pocock skills** reads any issue with sub-issues as a spec, so below it a map would lose its Map label.

4. On GitHub, create the labels the skills use in the repository, such as `wayfinder:map`, `wayfinder:research` and `ready-for-agent`. Ajour never creates a label: a label the repository doesn't have fails the write. Azure DevOps creates a tag the first time it's used.
5. Replace your repository's `docs/agents/issue-tracker.md` with a pointer to this page. On GitHub:

   ```md
   # Issue tracker

   Issues and specs live in <owner/repo>. Reach them through Ajour's MCP
   server, as https://docs.ajour.day/app/mcp-tracker says. Pass
   `in: "<owner/repo>"` when you create a spec, with
   `process: "Wayfinder"` for a map and `process: "Matt Pocock skills"`
   for a spec.
   ```

   On Azure DevOps:

   ```md
   # Issue tracker

   Work items live in the <project> Azure DevOps project. Reach them
   through Ajour's MCP server, as https://docs.ajour.day/app/mcp-tracker
   says. Pass `in: "<project>"` when you create a spec, and
   `with: "agent"` on a spec or item an agent takes.
   ```

## Operations

Every tool that names an item takes `item`: Ajour's `workItemId`, or the tracker's reference, such as `owner/repo#12`, `AB#4123` or the item's URL. Add `connection`, by its name, when two connections could hold it. A reference Ajour hasn't synced yet is read once from the tracker before the tool refuses.

| Operation                                            | Tool                                                                                                                                                          |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create a spec                                        | `create_spec` with `in`, `title` and `description`. See [The `in` source project](#the-in-source-project).                                                    |
| Create an item under a spec or item                  | `create_work_item` with `parentWorkItemId`, `source: true`, `title` and `description`                                                                         |
| Create an item at the top of a repository or project | `create_work_item` with `source: "<owner/repo or project>"`                                                                                                   |
| Read an issue                                        | `get_work_item`: its description, labels, assignees, spec, who it's with and what blocks it                                                                   |
| Read its comments                                    | `list_work_item_comments`                                                                                                                                     |
| List the specs                                       | `list_specs`                                                                                                                                                  |
| Read a spec's tree in blocking order                 | `get_spec`, with `cursor` set to the last answer's `nextCursor` until it has none                                                                             |
| List backlog items                                   | `list_work_items`, with `filter` and `text`                                                                                                                   |
| Comment                                              | `post_work_item_comment` with `body`, in Markdown                                                                                                             |
| Add or remove labels                                 | `set_work_item_labels` with `add` and `remove`. On Azure DevOps, labels are tags.                                                                             |
| Change the title or description                      | `edit_work_item`                                                                                                                                              |
| Assign                                               | `assign_work_item` with `person`: `"me"`, a login, email or name. See [Assignees](#assignees).                                                                |
| Unassign                                             | `assign_work_item` with `person: null`. See [Assignees](#assignees).                                                                                          |
| Put with you, an agent or nobody                     | `set_work_item_with` with `with`, and a `reason` when it's `you`                                                                                              |
| Close                                                | `settle_work_item` with `sourceState`. See [Close an item](#close-an-item).                                                                                   |
| Add or remove blockers                               | `set_blockers` with `add` and `remove`, or `blocked_by` on `create_work_item`. Leave `blocked_by` out when nothing blocks the item: an empty list is refused. |
| Show an edit made with `gh` or `az`                  | `refresh_work_items` with `items`. See [Edits outside Ajour](#edits-outside-ajour).                                                                           |

Every write goes to the tracker at once, with no Undo. On Azure DevOps with **Edit work items** off, edits such as tags, assignees, states and blocking links wait for you in Sync review instead: the answer's `trackerWrite.outcome` is `held`, and the tracker is unchanged. A create with `blocked_by` is then refused, creating nothing: create the item without it, then call `set_blockers`.

When Ajour refuses, it says why: fix that rather than call again unchanged. There is no delete: close a mistake instead.

When a skill says "publish to the issue tracker", create a spec with `create_spec`. When it says "fetch the relevant ticket", read it with `get_work_item` and `list_work_item_comments`.

### The `in` source project

`create_spec` takes `in`, the source project to create the spec in:

- on GitHub, the repository, such as `les-cabochons/ajour`;
- on Azure DevOps, the project's name, such as `Payments`.

Without `process`, the spec follows the first process on for that project. On GitHub, always pass it, `process: "Wayfinder"` for a map and `process: "Matt Pocock skills"` for a spec, so the issue gets that process's labels whatever the order. On Azure DevOps, pass `process: "Feature → PBI → Task"` or leave it out: it is the only profile there. On Azure DevOps, `area` and `iteration` place the spec, such as `Payments` or `Sprint 13`; without them it goes in the project's root area with no iteration.

Its items then go under it with `create_work_item` and `source: true`. They land in the spec's repository or project, as native sub-issues on GitHub, and on Azure DevOps in the parent's area and iteration.

On GitHub, **Matt Pocock skills** labels a new spec or item `ready-for-agent`. On Azure DevOps, **Feature → PBI → Task** creates them with no tag: pass `with: "agent"` on `create_spec` or `create_work_item` to tag one `ready-for-agent`.

### Close an item

Close an item with `settle_work_item` and `sourceState`, the tracker state to close it in:

- on GitHub, `Closed`, or `Closed as not planned` for an item ruled out;
- on Azure DevOps, a state of its type, such as `Done`, or `Removed` for an item ruled out.

It writes that state whatever your settle rule says. A state the tracker doesn't have is refused, with the ones it has. Ajour archives the item when your workflow maps that state to a done state, and settles it otherwise. Add `comment` to post the answer or the reason right after the close, in the same call.

When the item has open subitems, pass `includeSubitems: false` to close only that item. Without it, your **Settings › Backlog › Subitems** choice decides: **Ask** refuses until you pass `includeSubitems`, and **Include them** closes the open subitems too.

Check the answer: `trackerWrite.outcome` is `written`. With no `trackerWrite`, nothing reached the tracker: the item was settled in Ajour only, as it is when its plugin can't write a settle.

`move_work_item` to a done workflow state closes an item too, but the state it writes follows what moving to Done writes for that source project, in [Workflow states](/backlog/workflow#what-moving-an-item-writes): a fixed source state, whatever `sourceState` says; **Ask**, which refuses with the states Done stands for, and you call again with `sourceState`; or **Don't write**, which leaves the tracker open. With nothing chosen, it writes the first source state mapped to Done. Use it only when the tracker state doesn't matter. It takes Ajour's workflow state id: Done is `workflow_state_done` unless you changed your workflow; otherwise, read `workflowStateId` from an item that is already done, with `list_work_items` and `filter: "all"`.

### Assignees

`assign_work_item` writes the assignee Ajour shows, the first of the item's `assignees`. On GitHub an issue can have several: `person: "me"` replaces only the one Ajour shows, and `person: null` removes only that one, so the others stay. Check `assignees` in the answer, and call again for the next one while any is left that shouldn't be.

### Edits outside Ajour

An agent that edits the tracker with `az boards` or `gh`, rather than through Ajour, calls `refresh_work_items` right after, so Ajour shows the edit at once. It takes up to 50 items. A spec brings the open items of its tree that Ajour has with it.

::: warning Known gap
An item created in the tracker under a spec, or moved into its tree there, joins your backlog only at the next full sync, not with `refresh_work_items` ([#1146](https://github.com/les-cabochons/ajour/issues/1146)). Create items with `create_work_item` when you can.
:::

## Wayfinding operations

The **Wayfinder** profile ships with the GitHub plugin only.

| Wayfinding operation              | Tool                                                                                                                                                                                                                                                     |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create the map                    | `create_spec` with `in` and `process: "Wayfinder"`. A map is a spec with the Map label: Ajour labels the issue `wayfinder:map`.                                                                                                                          |
| Find a map                        | `list_specs`: a map has `label: "Map"`.                                                                                                                                                                                                                  |
| Create a ticket                   | `create_work_item` with `parentWorkItemId: <map>` and `source: true`: a native sub-issue of the map, labelled `wayfinder:task`.                                                                                                                          |
| Set a ticket's type               | `set_work_item_labels`, such as `add: ["wayfinder:research"]` and `remove: ["wayfinder:task"]`.                                                                                                                                                          |
| Wire blockers                     | `set_blockers` on each ticket, in the second pass, as GitHub issue dependencies. Or `blocked_by` on `create_work_item` when its blockers exist already; leave it out for a ticket with none.                                                             |
| Find the next ticket              | See [Find the next ticket](#find-the-next-ticket).                                                                                                                                                                                                       |
| Claim a ticket                    | `assign_work_item` with `person: "me"`, before any work. Check that `assignees` in the answer is you alone. It is then with you, or with an agent for a research ticket.                                                                                 |
| Resolve a ticket                  | `settle_work_item` with `sourceState: "Closed"` and the answer as `comment`. See [Close an item](#close-an-item). Do anything else to the ticket first, such as labels: once it's done, Ajour refuses changes to it such as labels, assignees and edits. |
| Add to the map's Decisions-so-far | `get_work_item` on the map, then `edit_work_item` with its whole new `description`, at most 10,000 characters.                                                                                                                                           |
| Rule a ticket out of scope        | `settle_work_item` with `sourceState: "Closed as not planned"` and the reason as `comment`, then `edit_work_item` on the map's Out of scope section.                                                                                                     |

### Find the next ticket

The next ticket is one of the map's own tickets that is open, unblocked and unclaimed. A subitem under a ticket is never a candidate.

1. Call `get_spec` on the map. While the answer has a `nextCursor`, call again with it as `cursor`, and keep every page's `rows`.
2. Keep the rows whose `parentWorkItemId` is the map's `spec.workItemId`, and whose `blocking.tier` is `start`: open, with nothing open blocking it.
3. Call `get_work_item` on each, in order, and keep those whose `assignees` is empty. A ticket assigned to someone else is claimed too, even when its `with` reads `nobody`.
4. Take the first one left in the map's order. `get_spec` lists Start rows in the order Ajour stores them, which can differ from the map's: when more than one is left, read the map's order with `gh api repos/<owner>/<repo>/issues/<map>/sub_issues`.

## Specs, tickets and triage

| Skill step                              | Tool                                                                                                                                                                                                                                         |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `to-spec` publishes the spec            | `create_spec` with `in`. On GitHub, add `process: "Matt Pocock skills"`, and Ajour labels it `ready-for-agent`. On Azure DevOps, add `with: "agent"` for the `ready-for-agent` tag.                                                          |
| `to-tickets` publishes a ticket         | `create_work_item` with the spec as `parentWorkItemId` and `source: true`, blockers first, with `blocked_by` for a ticket that has blockers. On GitHub, Ajour labels it `ready-for-agent`; on Azure DevOps, add `with: "agent"` for the tag. |
| `implement` fetches its ticket          | `get_work_item`, `list_work_item_comments`, and `get_spec` for the tickets around it                                                                                                                                                         |
| `triage` applies a role                 | `set_work_item_labels`, such as `add: ["ready-for-human"]` and `remove: ["needs-triage"]`                                                                                                                                                    |
| `triage` posts a comment or agent brief | `post_work_item_comment`                                                                                                                                                                                                                     |
| `triage` closes a `wontfix`             | `settle_work_item` with `sourceState: "Closed as not planned"` on GitHub, or `Removed` on Azure DevOps, and the reason as `comment`                                                                                                          |

## What has no tool

- **Listing the issues to triage.** Ajour holds what its connection syncs, such as the issues assigned to you, and your specs' trees, not every issue in a repository. No tool filters by label either. Find unlabeled and `needs-triage` issues with `gh issue list` or `az boards query`, then name each one by its reference: Ajour reads one it doesn't hold yet from the tracker once, and refuses with the reason when it still can't find it.
- **A map's own order.** `get_spec` orders a spec's items by blocking tier, then as Ajour stores them. See [Find the next ticket](#find-the-next-ticket).
- **Listing workflow states.** No tool lists them. See [Close an item](#close-an-item).
- **Labels on create.** `create_work_item` takes no labels. Set a ticket's type with `set_work_item_labels` after it.
- **Creating a label.** Create it in the repository first, such as with `gh label create`.
- **Wayfinder on Azure DevOps.** The Azure DevOps plugin ships no Wayfinder profile, so a `wayfinder:map` tag doesn't make a spec there.
- **Pull requests as a triage surface.** The Ajour MCP tracker covers issues only.
