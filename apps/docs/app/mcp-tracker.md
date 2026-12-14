# Ajour MCP as the issue tracker

The engineering skills, `wayfinder`, `to-spec`, `to-tickets`, `implement` and `triage`, read a repository's `docs/agents/issue-tracker.md` to learn how to reach its tracker, usually with `gh` or `az boards`. This page is the **Ajour MCP** variant of that file. With it, an agent reaches your GitHub or Azure DevOps tracker through [Ajour's MCP server](/app/agents), so what it writes shows in your [Backlog](/backlog/) at once, under its spec, with who each item is with.

The skills don't change. Only the tracker doc does.

## Set up

1. [Turn on MCP](/app/agents#turn-on-mcp) and connect your agent.
2. In **Settings › Plugins**, on the tracker's connection:
   - set **Agent access** to **Read and write**;
   - turn on **Create work items**, so agents can create specs and items;
   - turn on **Edit work items**, so labels, assignees, states and blocking links go to the tracker at once. With it off, they wait for you in [Sync review](/plugins/sync-review).
3. In the connection's **Process** section, turn on the profile your skills follow:
   - **Wayfinder** (GitHub) for `wayfinder` maps;
   - **Matt Pocock skills** (GitHub) for `to-spec` and `to-tickets`;
   - **Feature → PBI → Task** on Azure DevOps.

   With both GitHub profiles on, put **Wayfinder** first, with **Move up**. Ajour reads an item by the first profile that matches it, and **Matt Pocock skills** reads any issue with sub-issues as a spec, so below it a map would lose its Map label.

4. On GitHub, create the labels the skills use in the repository, such as `wayfinder:map`, `wayfinder:research` and `ready-for-agent`. Ajour never creates a label: a label the repository doesn't have fails the write. Azure DevOps creates a tag the first time it's used.
5. Replace your repository's `docs/agents/issue-tracker.md` with a pointer to this page:

   ```md
   # Issue tracker

   Issues and specs live in <owner/repo or Azure DevOps project>. Reach them
   through Ajour's MCP server, as https://docs.ajour.day/app/mcp-tracker
   says. Pass `in: "<owner/repo or project>"` when you create a spec, and
   `process`: "Wayfinder" for a map, "Matt Pocock skills" for a spec.
   ```

## Operations

Every tool that names an item takes `item`: Ajour's `workItemId`, or the tracker's reference, such as `owner/repo#12`, `AB#4123` or the item's URL. Add `connection`, by its name, when two connections could hold it. A reference Ajour hasn't synced yet is read once from the tracker before the tool refuses.

| Operation                                            | Tool                                                                                                       |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Create a spec                                        | `create_spec` with `in`, `title` and `description`. See [The `in` source project](#the-in-source-project). |
| Create an item under a spec or item                  | `create_work_item` with `parentWorkItemId`, `source: true`, `title` and `description`                      |
| Create an item at the top of a repository or project | `create_work_item` with `source: "<owner/repo or project>"`                                                |
| Read an issue                                        | `get_work_item`: its description, labels, assignees, spec, who it's with and what blocks it                |
| Read its comments                                    | `list_work_item_comments`                                                                                  |
| List the specs                                       | `list_specs`                                                                                               |
| Read a spec's tree in blocking order                 | `get_spec`                                                                                                 |
| List backlog items                                   | `list_work_items`, with `filter` and `text`                                                                |
| Comment                                              | `post_work_item_comment` with `body`, in Markdown                                                          |
| Add or remove labels                                 | `set_work_item_labels` with `add` and `remove`. On Azure DevOps, labels are tags.                          |
| Change the title or description                      | `edit_work_item`                                                                                           |
| Assign                                               | `assign_work_item` with `person`: `"me"`, a login, email or name, or `null` for no one                     |
| Put with you, an agent or nobody                     | `set_work_item_with` with `with`, and a `reason` when it's `you`                                           |
| Close                                                | `move_work_item` to a done workflow state. See [Move an item to Done](#move-an-item-to-done).              |
| Add or remove blockers                               | `set_blockers` with `add` and `remove`, or `blocked_by` on `create_work_item`                              |
| Show an edit made with `gh` or `az`                  | `refresh_work_items` with `items`. See [Edits outside Ajour](#edits-outside-ajour).                        |

Every write to the tracker goes at once, with no Undo. When Ajour refuses, it says why: fix that rather than call again unchanged. There is no delete: close a mistake instead.

When a skill says "publish to the issue tracker", create a spec with `create_spec`. When it says "fetch the relevant ticket", read it with `get_work_item` and `list_work_item_comments`.

### The `in` source project

`create_spec` takes `in`, the source project to create the spec in:

- on GitHub, the repository, such as `les-cabochons/ajour`;
- on Azure DevOps, the project's name, such as `Payments`.

Without `process`, the spec follows the first process on for that project. Always pass it, `Wayfinder` for a map and `Matt Pocock skills` for a spec, so the issue gets that process's labels whatever the order. On Azure DevOps, `area` and `iteration` place the spec, such as `Payments` or `Sprint 13`; without them it goes in the project's root area with no iteration.

Its items then go under it with `create_work_item` and `source: true`. They land in the spec's repository or project, as native sub-issues on GitHub, and on Azure DevOps in the parent's area and iteration.

### Move an item to Done

`move_work_item` takes Ajour's workflow state id, not the item's source state. Ajour's Done state is `workflow_state_done` unless you changed your workflow. Otherwise, read `workflowStateId` from an item that is already done, with `list_work_items` and `filter: "all"`.

When Done stands for several source states, Ajour refuses with them, and the agent calls again with `sourceState`. On GitHub, that's `Closed`, or `Closed as not planned` for an item ruled out.

### Edits outside Ajour

An agent that edits the tracker with `az boards` or `gh`, rather than through Ajour, calls `refresh_work_items` right after, so Ajour shows the edit at once. It takes up to 50 items. A spec brings the open items of its tree that Ajour has with it.

::: warning Known gap
An item created in the tracker under a spec, or moved into its tree there, joins your backlog only at the next full sync, not with `refresh_work_items` ([#1146](https://github.com/les-cabochons/ajour/issues/1146)). Create items with `create_work_item` when you can.
:::

## Wayfinding operations

The **Wayfinder** profile ships with the GitHub plugin.

| Wayfinding operation              | Tool                                                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create the map                    | `create_spec` with `in` and `process: "Wayfinder"`. A map is a spec with the Map label: Ajour labels the issue `wayfinder:map`.                                                                                                             |
| Find a map                        | `list_specs`: a map has `label: "Map"`.                                                                                                                                                                                                     |
| Create a ticket                   | `create_work_item` with `parentWorkItemId: <map>` and `source: true`: a native sub-issue of the map, labelled `wayfinder:task`.                                                                                                             |
| Set a ticket's type               | `set_work_item_labels`, such as `add: ["wayfinder:research"]` and `remove: ["wayfinder:task"]`.                                                                                                                                             |
| Wire blockers                     | `set_blockers` on each ticket, in the second pass, as GitHub issue dependencies. Or `blocked_by` on `create_work_item` when its blockers exist already.                                                                                     |
| Find the next ticket              | `get_spec` on the map: the first row whose `blocking.tier` is `start` and whose `with.with` is `nobody`. Check with `get_work_item` that its `assignees` is empty: someone else's ticket also reads as nobody.                              |
| Claim a ticket                    | `assign_work_item` with `person: "me"`, before any work. It is then with you, or with an agent for a research ticket.                                                                                                                       |
| Resolve a ticket                  | `post_work_item_comment` with the answer, then `move_work_item` to Done, with `sourceState: "Closed"` when asked. Comment first, while the ticket is open: once it's done, Ajour refuses changes to it such as labels, assignees and edits. |
| Add to the map's Decisions-so-far | `get_work_item` on the map, then `edit_work_item` with its whole new `description`, at most 10,000 characters.                                                                                                                              |
| Rule a ticket out of scope        | `move_work_item` to Done with `sourceState: "Closed as not planned"`, then `edit_work_item` on the map's Out of scope section.                                                                                                              |

## Specs, tickets and triage

| Skill step                              | Tool                                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `to-spec` publishes the spec            | `create_spec` with `in` and `process: "Matt Pocock skills"`: Ajour labels it `ready-for-agent`.                                             |
| `to-tickets` publishes a ticket         | `create_work_item` with the spec as `parentWorkItemId`, `source: true` and `blocked_by`, blockers first. Ajour labels it `ready-for-agent`. |
| `implement` fetches its ticket          | `get_work_item`, `list_work_item_comments`, and `get_spec` for the tickets around it                                                        |
| `triage` applies a role                 | `set_work_item_labels`, such as `add: ["ready-for-human"]` and `remove: ["needs-triage"]`                                                   |
| `triage` posts a comment or agent brief | `post_work_item_comment`                                                                                                                    |
| `triage` closes a `wontfix`             | `post_work_item_comment`, then `move_work_item` to Done with `sourceState: "Closed as not planned"`                                         |

## What has no tool

- **Listing the issues to triage.** Ajour holds what its connection syncs, such as the issues assigned to you, and your specs' trees, not every issue in a repository. No tool filters by label either. Find unlabeled and `needs-triage` issues with `gh issue list` or `az boards query`, then name each one by its reference: Ajour reads one it doesn't hold yet from the tracker once, and refuses with the reason when it still can't find it.
- **Listing workflow states.** No tool lists them. See [Move an item to Done](#move-an-item-to-done).
- **Labels on create.** `create_work_item` takes no labels. Set a ticket's type with `set_work_item_labels` after it.
- **Creating a label.** Create it in the repository first, such as with `gh label create`.
- **Wayfinder on Azure DevOps.** The Azure DevOps plugin ships no Wayfinder profile, so a `wayfinder:map` tag doesn't make a spec there.
- **Pull requests as a triage surface.** The Ajour MCP tracker covers issues only.
