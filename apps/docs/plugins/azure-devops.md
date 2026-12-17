# Azure DevOps

The Azure DevOps plugin syncs your work items into Ajour's backlog, with their comments. It writes estimate and priority changes back, and when you settle or move an item, its new state, and when you settle it, its new assignee. It also brings in your pull requests. See [Pull requests](#pull-requests).

<Shot name="settings-plugin-azure-devops" alt="The Azure DevOps plugin page" />

## Set up

1. [Install the plugin](/plugins/#install-a-plugin) from **Settings › Plugins**, and turn it on.
2. In Azure DevOps, create a personal access token. Open **User settings › Personal access tokens › New Token**, and give it the **Work Items** scope:
   - **Read** to sync items and read their comments.
   - **Read & write** to also write estimates, states and priorities, and to post, edit and delete comments and react to them.
   - To mention anyone in the organization, or assign an item to anyone when you settle it, add **Identity › Read**. Without it, Ajour suggests only the people on the item and recently active in its project.
   - For pull requests, add **Code › Read**, and **Project and Team › Read** for team review requests. To comment, submit reviews and vote from [Deck](/deck/#comment-and-finish-your-review), make it **Code › Read & write**, and turn on the connection's **Review pull requests** access. Plugin 2.6.0 adds that access, off, and asks you to allow the update. From plugin 2.8.0 it also covers replying to threads and resolving them. Azure DevOps doesn't share which files you viewed, so Deck keeps its viewed marks on your computer. With it, plugin 2.12.0 also [edits, publishes and completes your own pull requests](/deck/#land-your-own-pull-request).
3. In Ajour, open the plugin, turn it on if it is off, and press **Add a connection**. Fill in the fields below, and press **Add connection**.
4. Press **Sync**. The items wait in [Sync review](/plugins/sync-review). Pick the ones you want and press **Sync selected to backlog**.

::: info Azure DevOps Server
On your own server, the Organization URL is the collection, such as `https://ado.contoso.com/tfs/DefaultCollection`. The plugin needs Azure DevOps Server 2022.1 or later; on an older server it says so instead of syncing.
:::

::: tip
Set an expiry date on the token. When it expires, the connection shows an error, and you paste a new token with **Edit**.
:::

## Connection fields

| Field                                            | What to enter                                                                                                                                                      |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Connection label**                             | A name for this connection, such as `Contoso`.                                                                                                                     |
| **Tenant**                                       | The organization or client, shown next to the label.                                                                                                               |
| **Organization URL**                             | `https://dev.azure.com/your-org`.                                                                                                                                  |
| **Personal Access Token**                        | The token from step 2. Ajour never shows it again.                                                                                                                 |
| **Import scope**                                 | **Assigned to me** (default), or **Open tasks across organization**.                                                                                               |
| **Imported task icon**                           | Whether imported items show the Azure DevOps icon, or their project's icon.                                                                                        |
| **Priority field**                               | The field that holds priority, such as `Microsoft.VSTS.Common.Priority`. Required to write priorities.                                                             |
| **Urgent / High / Medium / Low priority values** | Which values of the priority field mean each level. See below.                                                                                                     |
| **Original estimate field**                      | The field for the original estimate, such as `Microsoft.VSTS.Scheduling.OriginalEstimate`.                                                                         |
| **Remaining field**                              | The field for remaining work, such as `Microsoft.VSTS.Scheduling.RemainingWork`.                                                                                   |
| **Completed field**                              | The field for completed work, such as `Microsoft.VSTS.Scheduling.CompletedWork`.                                                                                   |
| **By work item type**                            | The fields a type uses instead of the three above, such as Original Estimate for Task. See below.                                                                  |
| **Auto sync to backlog**                         | Sync on a timer while Ajour is open, and add items straight to the backlog.                                                                                        |
| **Sync pull requests automatically**             | Pull requests only. Sync them on the interval while Ajour is open. On by default.                                                                                  |
| **Only these projects or repositories**          | Pull requests only. Optional, comma-separated. `Fabrikam` is a project, `Fabrikam/api` a repository.                                                               |
| **Never these projects or repositories**         | Pull requests only. Optional, same format.                                                                                                                         |
| **Hide draft pull requests**                     | Pull requests only. Off by default.                                                                                                                                |
| **Include team review requests**                 | Pull requests only. On by default. Needs **Project and Team › Read**.                                                                                              |
| **Sync interval (minutes)**                      | How often to sync, from 1 to 1440. Defaults to 15.                                                                                                                 |
| **Agent access**                                 | Ajour's own. What agents may do with this connection's items: their comments, descriptions, state, priority and title. See [Agents and MCP](/app/agents#comments). |
| **Allow lossy conversion**                       | Ajour's own. Off by default. Lets you edit descriptions with formatting Markdown cannot hold; each save names the loss and asks first.                             |

Leave an estimate field empty to never sync that estimate.

### Estimate fields by work item type

A process can keep estimates in different fields by type. On Scrum, Product Backlog Items and Bugs use **Effort**, and Tasks use **Original Estimate**. Under **By work item type**, the form lists the types of the connection's synced items, with how many items each has. For a type, fill in only the field that differs: for example, name **Effort** as the **Original estimate field** of the connection, then **Original Estimate** under **Task**. An empty one reads "same" and uses the connection's field.

**Add a type** names a type that hasn't synced yet. Saving checks every field a type names against the organization, and refuses one it can't find, naming the type. Needs Azure DevOps plugin 2.1.0.

From plugin 2.2.0, each row shows the type's Azure DevOps icon, and the inputs suggest the type's own fields. When a type lacks the connection's field, the row says so, such as "Task has no Effort field.", and proposes one the type has: Original Estimate, Effort, Story Points or Size for the original estimate, Remaining Work and Completed Work for the others. **Use it** fills the input; nothing is saved until you do. **Add a type** lists the project's other types, without test and disabled ones. When your items come from several projects, each type's fields come from the project of its own items. 2.2.0 adds the two addresses it reads them from, so Ajour asks you to allow it again after the update.

## What it syncs

The plugin reads the 200 most recently changed open work items of every type. An item already in your backlog keeps syncing when more are open. A Feature, an Epic or a custom type syncs like a Task. Test cases, test plans and suites, shared steps and parameters, and code review and feedback requests stay out. With **Assigned to me**, only items assigned to you. Before Azure DevOps plugin 2.22.0, only Task, Product Backlog Item, User Story, Requirement, Issue and Bug synced.

Each item brings its title, type, state, priority, estimates and description. A description stored as Markdown in Azure DevOps arrives as written, so it can start with [frontmatter](/backlog/items#frontmatter). An HTML description is converted to Markdown. Descriptions stop at 4,000 characters.

When an item reaches a done category in Azure DevOps, **Completed** or **Removed**, Ajour archives it, even if it no longer matches the query. **Resolved** counts as open.

### Parents and subitems

Each item brings its parent and all its children in Azure DevOps, whatever their type, state or owner, done ones included. A Task directly under a Feature has the Feature as its parent. A parent or child in your backlog opens in Ajour. Any other one, such as a teammate's Task or a Feature assigned to no one, is a source item: it shows with a dashed dot, the external-link icon and its owner's initials, and opens in Azure DevOps. Syncing an item never adds its parent to your backlog. Needs Azure DevOps plugin 2.22.0.

An item with many children never makes a sync fail. When a sync would bring more children than fit in one sync result, the plugin brings the parents first and leaves out the children that don't fit. Those still open from their parent in Azure DevOps.

## Comments

A synced work item shows its Azure DevOps comments on its page. You can post comments in Markdown, edit and delete your own, react, and mention people with **@**. See [Comments](/backlog/comments).

- The people picker suggests the people on the item first: who it is assigned to, who created and last changed it, and who wrote its newest 100 comments. With **Identity › Read**, it also searches the organization's users.
- A mention notifies the person in Azure DevOps.
- When someone else comments on an item you settled, the next sync brings it back to your plate. With many settled items, it can take a few syncs.

Ajour reads comments from Azure DevOps when you open the item, keeps them in memory for five minutes, and never stores their text.

## Priorities

Ajour has four priority levels. Each level's field holds the values of the Azure DevOps priority field that mean that level:

- A whole number, such as `1`.
- A range, such as `1-25`.
- Nothing, to leave the level unused. Ajour then cannot write that level.

The defaults are `1`, `2`, `3` and `4`, the values of the standard priority field. For a custom field that runs from 1 to 100, you could use `1-25`, `26-50`, `51-75` and `76-100`.

An item whose value is in no range, or has no priority, gets no priority in Ajour. When Ajour writes a level, it sends the lowest value of the level's range. Ajour refuses ranges that overlap.

## Process profile

The plugin ships one process profile, **Feature → PBI → Task**. It stays off until you turn it on in the connection's **Process** section. With it on:

- A Feature is a spec. Any child of it is a backlog item, and the work items below those, such as Tasks, are subitems.
- A Feature comes into Ajour with all its work items when it is assigned to you, or when a work item under it is. A Feature you only created stays out. Backlog shows everyone's work items under it only when grouped by spec: the other groupings and the sidebar list the ones assigned to you or with you. Needs Azure DevOps plugin 2.32.1.
- The `ready-for-human` tag puts a work item with you, and `ready-for-agent` with an agent. A Task assigned to you, without either tag, is with you, and a work item assigned to one of the connection's agent accounts is with an agent. A done or removed work item is with nobody, whatever its tags.
- Putting a work item with you assigns it to you and tags it `ready-for-human`. With an agent, it tags it `ready-for-agent` and keeps the assignee. With nobody, it removes both tags and unassigns it, since your agents usually work as you. Each removes the other tag. Settle's **Hand back to the agent** puts the work item with an agent this way.
- The reason a work item needs you is its newest comment that starts with `Needs you:`. Without one, when a hand off's thread waits on you, the reason is the question its tool asks, such as Claude Code's, never a bare "Waiting for you".
- Spec progress counts New and Approved as not started, In Progress and Committed as in progress, Resolved as in review, Done and Closed as done, and Removed as dropped. Other states count by their state category. To name a state your process adds, copy the profile and edit it.

Needs Azure DevOps plugin 2.30.0.

## What it writes

- **Estimates**: when you change an estimate in Ajour, the next sync writes it to the field you mapped, or to the one its work item type uses. If the estimate also changed in Azure DevOps, Ajour asks you which to keep in [Sync review](/plugins/sync-review).
- **State, priority and assignee**: when you settle an item, Ajour writes the state, priority and assignee in one update, and the tags a process profile's hand-back adds or removes. The item's other tags stay as they are (Azure DevOps plugin 2.29.0). When you move an item to another workflow state, it writes the state only, and when you change its priority, the priority only. These writes go after the Undo toast closes, or at once when you save the item editor. See [Settle and snooze](/backlog/settle-and-snooze).
- **Comments**: a comment you post or edit goes at once. A delete goes when its Undo toast closes.
- **Predecessor links**: an [agent](/app/agents#who-has-an-item) can add and remove the work items that block one, as Predecessor links, in the same organization. They go at once, in one update that fails rather than overwrite a change someone made since Ajour read the item. They count as edits, so they wait in [Sync review](/plugins/sync-review) while **Edit work items** is off. Needs Azure DevOps plugin 2.32.0.

Work item URLs must belong to the organization of the connection. The plugin refuses to write elsewhere.

## Pull requests

Pull requests sync on the connection's interval while **Sync pull requests automatically** is on, and when you press **Sync** in Deck. The plugin lists active pull requests across the organization that you created, or where you or one of your teams is a reviewer. See [Deck](/deck/).

- A reviewer who has not voted yet is asked to review. An approval, with or without suggestions, is an approval. **Waiting for author** and **Rejected** ask for changes.
- Ajour counts comments and `@` mentions of you, but does not store their text.
- Checks come from the branch's build and status policies.
- Teams count only when they are Azure DevOps teams, not other security groups.

When you open a pull request in [Deck](/deck/), the plugin reads the changed files of its latest iteration, then each one at that iteration's common commit, where its branch and the target branch met, and at its head: the same comparison Review Deck shows. Ajour builds the diff from them and keeps it in memory while the pull request is on screen. A file with a NUL byte, over 5,000,000 characters or over 8 MB shows without its lines. Folders and submodules aren't listed. Deck reads at most 3,000 changed files: a larger pull request doesn't open in Deck. Reading the changes needs only the read-only **Pull requests** access and **Code › Read**.

The plugin also reads the work items the pull request is linked to, and the first one's title heads its summary. Reading them needs **Work Items › Read**; without it, the summary says the linked tickets couldn't be read. Needs Azure DevOps plugin 2.5.0.

Turn off **Backlog items** under **Capabilities** on the plugin's page to use only pull requests. The work item fields then hide, and the token needs no work item access.

If you had the plugin before it brought pull requests, the update added them turned off. Turn on **Pull requests** under **Capabilities**, then edit your connection so Ajour checks that the token can read code.

## Source

[plugins/azure-devops](https://github.com/les-cabochons/ajour-plugins/tree/main/plugins/azure-devops) in les-cabochons/ajour-plugins on GitHub, MIT license.
