# Backlog API

A backlog plugin syncs backlog items and their estimates between a tool and Ajour. It can also write a new state, priority and assignee back when the user settles or moves an item, and show an item's comments. This page is the reference for plugin API version 4. The backlog capability is declared under the `connector` key.

## Functions

Export these as named functions from your entry point. Each can be `async`.

| Function                 | Needed when                                 | Called when                                                                                                                            |
| ------------------------ | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `validateConnection`     | Always                                      | The user saves a connection.                                                                                                           |
| `syncConnection`         | `capabilities.connector`                    | The user presses **Sync**, the connection's timer fires, or the user saves time on one of your items, so estimate changes get written. |
| `listSettleStates`       | `capabilities.connector.settle`             | The settle dialog opens for one of your items.                                                                                         |
| `writeSettle`            | `capabilities.connector.settle`             | A settle or move is due, after the Undo toast closes. An agent's title edit, with `connector.title.write`, comes at once.              |
| `searchAssignees`        | `capabilities.connector.assign`             | The settle dialog's Assignee field opens, and each name the user types in it.                                                          |
| `readDescription`        | `capabilities.connector.description`        | The user opens the description editor, and before each save of the description.                                                        |
| `writeDescription`       | `capabilities.connector.description.write`  | The user saves an edited description, or picks Keep mine in Sync review.                                                               |
| `listItemComments`       | `capabilities.connector.comments`           | The user opens one of your items, and again for each "Show earlier comments".                                                          |
| `postItemComment`        | `capabilities.connector.comments`           | The user sends a comment on one of your items. A settle's or an agent's comment comes once its Undo toast closes.                      |
| `editItemComment`        | `capabilities.connector.comments.edit`      | The user edits one of their own comments.                                                                                              |
| `deleteItemComment`      | `capabilities.connector.comments.delete`    | The Undo toast of a deleted comment closes, or Ajour starts again after quitting during it.                                            |
| `setItemCommentReaction` | `capabilities.connector.comments.reactions` | The user adds or removes their reaction.                                                                                               |
| `searchItemPeople`       | `capabilities.connector.comments.mentions`  | The user types `@` in a comment, and each name after it.                                                                               |
| `describeItemTypes`      | `capabilities.connector.itemTypes`          | The user opens a saved connection's form, when it has a `typeOverrides` field.                                                         |
| `listItemActivity`       | `capabilities.connector.activity`           | The backlog peek opens on one of your items.                                                                                           |
| `createItem`             | `capabilities.connector.createItem`         | An agent creates a spec or an item through Ajour's MCP server, while the connection's create access choice is on.                      |

```ts
export async function validateConnection(
  connection: PluginConnection,
  context: PluginValidationContext,
): Promise<PluginValidationResult>;

export async function syncConnection(
  connection: PluginConnection,
  workItems: BacklogSyncWorkItem[],
  // `sourceIds`: refresh only these items: one, or up to 500, such as a
  // spec and its tree when an agent refreshes it or a handoff's turn ends.
  // Read just them, with their parents and children; an id you can't find
  // you leave out. `changedSince`: see Changed since.
  // `specTrees`: see Spec trees.
  syncOptions?: {
    sourceIds?: string[];
    changedSince?: string;
    specTrees?: BacklogSpecTrees;
  },
): Promise<BacklogPluginSyncResult>;

export async function listSettleStates(
  connection: PluginConnection,
  request: BacklogSettleStatesRequest,
): Promise<BacklogSettleStatesResult>;

export async function writeSettle(
  connection: PluginConnection,
  request: BacklogSettleWriteRequest,
): Promise<BacklogSettleWriteResult>;

export async function searchAssignees(
  connection: PluginConnection,
  request: BacklogSearchAssigneesRequest,
): Promise<BacklogSearchAssigneesResult>;

export async function readDescription(
  connection: PluginConnection,
  request: BacklogReadDescriptionRequest,
): Promise<BacklogReadDescriptionResult>;

export async function writeDescription(
  connection: PluginConnection,
  request: BacklogWriteDescriptionRequest,
): Promise<BacklogWriteDescriptionResult>;

export async function describeItemTypes(
  connection: PluginConnection,
  request: BacklogItemTypesRequest,
): Promise<BacklogItemTypesResult>;

export async function listItemComments(
  connection: PluginConnection,
  request: BacklogListItemCommentsRequest,
): Promise<BacklogListItemCommentsResult>;

export async function postItemComment(
  connection: PluginConnection,
  request: BacklogPostItemCommentRequest,
): Promise<BacklogPostItemCommentResult>;

export async function editItemComment(
  connection: PluginConnection,
  request: BacklogEditItemCommentRequest,
): Promise<BacklogPostItemCommentResult>;

export async function deleteItemComment(
  connection: PluginConnection,
  request: BacklogDeleteItemCommentRequest,
): Promise<Record<string, never>>;

export async function setItemCommentReaction(
  connection: PluginConnection,
  request: BacklogSetItemCommentReactionRequest,
): Promise<BacklogSetItemCommentReactionResult>;

export async function searchItemPeople(
  connection: PluginConnection,
  request: BacklogSearchItemPeopleRequest,
): Promise<BacklogSearchItemPeopleResult>;

export async function listItemActivity(
  connection: PluginConnection,
  request: BacklogItemActivityRequest,
): Promise<BacklogItemActivityResult>;
```

To fail, throw an `Error`. Its message reaches the user, with secret connection values replaced by `[secret]`. See [Errors](#errors).

## validateConnection

Ajour calls it with a connection whose `config` holds the form's values, without the [reserved fields](/developers/manifest#reserved-fields) and without any secret: the broker attaches saved and just-typed secrets to your `ajour.http` requests, and you never see them. The second argument, `context`, lists in `capabilities` the capabilities the user has on, such as `["connector"]`, so you check only the access they need. Check the credentials against the tool, then return:

- `normalizedConfig`: the values to store. Ajour stores them without its own [reserved fields](/developers/manifest#reserved-fields), so a field you leave out is lost. Trim strings and fix URLs here. Declare every key you return in the manifest: Ajour treats a key the manifest doesn't declare as secret, moves it to the vault and doesn't pass it back to you.
- `connectionSummary`: optional facts shown on the connection's row, such as the account name. Never secrets. Ajour replaces secret connection values in it with `[secret]`, drops an entry whose key holds one, and drops a summary of more than 50 entries.

## syncConnection

Ajour calls it with the [connection](#types) and every item it tracks for that connection, at most 1,000. Return the items to show, and the result of any estimate writes.

### What Ajour does with the items

- **Items with `stateDone: true`** are archived in Ajour if it tracks them. They never go to review.
- **Other items**, on a manual sync, wait in [Sync review](/plugins/sync-review) until the user imports them. On an automatic sync, new items go straight to the backlog. An item the user dismissed in review stays dismissed.
- **Tracked items missing from the result** of an automatic sync are archived, unless the user set the item's **When missing** to **Keep**.
- **After a time entry save**, Ajour keeps only your estimate results. It imports and stages nothing.
- **Every `state`** you report is added to the source states the user maps in **Settings › Workflow**.

So:

- Return every open item in your query, every time. Ajour does the diffing.
- Report tracked items that reached a done state with `stateDone: true`, even if your query no longer returns them. `workItems` tells you which items Ajour tracks.
- Keep `sourceId` stable. Ajour keys the item on `source`, the connection and `sourceId`, and sends `sourceId` back on every later call. The official plugins use the item's URL.
- Set `source` to your plugin `id`.

### Parents, subitems and context items

Give each item its parent's `sourceId` in `parentSourceId`. Ajour works out the depth from these links.

The items in `items` are the **candidates**: the items in the connection's scope, which the user can bring into the backlog. Return the items around them in `contextItems`: for every candidate, its direct parent and all of its direct children, in every state, done included, whatever their type or owner, when they are not candidates themselves. Ajour shows them as source items: a parent or subitem that opens in your tool, never in Ajour.

A context item has no description. Ajour never stages or commits it, never adds its `state` to the source states in **Settings › Workflow** and never writes to it. Each sync replaces the context items Ajour keeps for the connection, so send them every time.

Sync review and **Auto sync to backlog** commit only the selected candidates, never their parent. When a full sync returns one of the user's backlog items as a context item instead of a candidate, Ajour archives that backlog item as missing from sync, in every sync mode, unless **Keep when missing from sync** is on. A sync scoped to `sourceIds` or `changedSince` never archives this way: its answer leaves out unchanged candidates, so a changed child can name the user's own parent as context.

Ajour ignores `depth`, `childCount`, `parentTitle` and `selectable`. Older plugins sent a context parent as a candidate with `selectable: false`: Ajour reads such a candidate as a context item and never stages it.

### Descriptions

Declare `connector.description` and return the item's full description in `description` on every sync:

- `text`: the description converted to Markdown, up to 64,000 characters. Write a mention as `[@Display Name](mention:<id>)`, as in comments. Keep each image as a Markdown image whose address holds everything you need to restore it.
- `lost`: short names of what the conversion dropped, such as `"text colour"` or `"underline"`. Leave it out when nothing was lost. Images never count as lost.
- `cut`: `true` when the source's text was longer and you cut it to 64,000 characters.

Ajour keeps the text both sides last agreed on. On each sync, a description only the source changed follows the source, one only the user changed keeps the user's edit, and one changed on both sides becomes a conflict for the user to resolve. A newly imported item takes your text. Without `connector.description.write`, the description is read-only in Ajour, with a link to edit it in your tool. A `cut` description is always read-only, so a shortened copy is never written back, and so is one with `lost`, so an edit in Ajour never erases formatting your tool keeps.

With `connector.description.write`, the user edits the description in Ajour, and Ajour writes it back through [writeDescription](#writedescription). Set `maxLength` to your tool's limit, measured as your tool measures it; the editor then stops at the smaller of it and 64,000 characters.

A plugin that returns only `note`, up to 4,000 characters, keeps the older behaviour: Ajour takes it when the item first arrives, later syncs leave the description in Ajour as it is, and Ajour never writes it back. When `description` is present, `note` is ignored.

A description can start with a [frontmatter](/backlog/items#frontmatter) block, YAML between two `---` lines, whose `timelog` sets the item's project and task in Ajour. When you convert your tool's text, keep such a block at the very start, as written.

### Estimates

Ajour tracks three estimates, in hours: `originalEstimateHours`, `remainingEstimateHours` and `completedEstimateHours`. Sync goes both ways, field by field. For each tracked item, `workItems` has Ajour's values, and in `estimateSync` the value at the last sync, `baselineValue`.

For each field, compare Ajour's value, the tool's value and the baseline:

| Ajour changed | Tool changed | Do                                           | Return `status` |
| ------------- | ------------ | -------------------------------------------- | --------------- |
| No            | No           | Nothing.                                     | `noop`          |
| Yes           | No           | Write Ajour's value to the tool.             | `pushed`        |
| No            | Yes          | Nothing. Ajour takes the tool's value.       | `pulled`        |
| Yes           | Yes          | Nothing. Ajour asks the user in Sync review. | `conflict`      |

When the user picks **Keep local** in Sync review, the field comes with `resolution: "keep_local"`. Write Ajour's value and return `pushed`.

Return each field's result in `workItemUpdates`, with `nextBaselineValue` set to the value both sides now agree on. If a write fails, return `status: "error"` and a `message`, and leave out `nextBaselineValue`. Ajour replaces secret connection values in the message with `[secret]`. Do not throw: the other fields and items still sync.

Skip fields the user did not map. The official plugins ship this logic in `src/estimate-sync.ts`. Copy it from [the Jira plugin](https://github.com/les-cabochons/ajour-plugins/blob/main/plugins/jira/src/estimate-sync.ts).

### Comments on settled items

If you provide comments, Ajour brings a settled item back when someone else comments on it. For each settled item, `workItems` has `commentsSince`, the time it was settled. Return the comments posted after it in `commentFacts`, without their text: id, author and time, at most 50 per item, and `mentionsViewer` when one mentions the user. Return the user as `viewer`, in the same id space as comment authors, as in `listItemComments`.

Ajour ignores comments by the `viewer` and those before `commentsSince`. Fetch only the newest comments of each settled item, and skip an item whose comments fail rather than fail the sync. Leave both fields out if you don't provide comments.

### Priorities

Ajour has four priority levels: `urgent`, `high`, `medium` and `low`. Map your tool's priorities to these levels on sync, and back to a value of your tool on write. Leave `priority` out for an item with no priority, or a priority that maps to no level. Ajour never sees your tool's priority values.

## listSettleStates

Return the states an item can move to, for the settle dialog. Ajour passes the item's `sourceId`, so you can return only the states its workflow allows. The dialog groups states by `category`, in the order you return them. Mark done states with `done: true`. Picking one archives the item. Return at most 200 states.

## writeSettle

Ajour sends only what changed: `state`, `priority`, `assignee`, `title`, `addLabels`, `removeLabels`, `addBlockedBy` and `removeBlockedBy`, or several of them. Write them, then return the item's values in the tool after the write. Ajour stores them as the item's source values.

With `connector.assign`, `assignee` is the id of a person from your sync or `searchAssignees`, and `null` unassigns the item. See [Assignees](#assignees).

With `connector.title.write`, `title` is the item's new title. See [Titles](#titles).

With `connector.labels.write`, `addLabels` and `removeLabels` are label names. See [Labels](#labels).

With `connector.blockers.write`, `addBlockedBy` and `removeBlockedBy` are blockers' source ids. See [Blocking links](#blocking-links).

If your tool gives the change an id, such as a revision number, return it as `revision`, and return the same `revision` on the changes of [`listItemActivity`](#listitemactivity) that the write made. Ajour marks an agent's write in Activity only when its answer has a `revision`: without one, the answer doesn't say your tool changed anything, as when it was asked to close an issue the user had already closed, so Ajour can't tell the agent's change from the user's.

Ajour sends the write once the Undo toast closes, about 8 seconds after the user acts, or at the next launch if Ajour quit first. If you throw, Ajour restores the item's previous values and shows your message until the user dismisses it.

::: tip Check the target
`sourceId` comes from your own sync, but treat it as input. Before you send a credential to a URL built from it, check that it points at the connection's site. The Azure DevOps plugin refuses work item URLs outside the configured organization.
:::

## Assignees

Declare `capabilities.connector.assign` when your tool lets the user reassign an item. The settle dialog then shows an Assignee field, which starts on the item's assignee, and Ajour sends the person the user picks with the settle.

- **Sync.** Return each item's `assignee`: an id, a display name and an email when you know it. Leave it out, or send `null`, for an unassigned item. Keep `assignedTo` for older Ajour versions. Ajour brings a settled item back when a sync shows another assignee than the one it had when it was settled.
- **Several assignees.** When your tool assigns an item to several people, send one as `assignee`, the user when they are among them, and the rest as `otherAssignees`, at most 20. Ajour shows `assignee`, reads With from all of them, and keeps a settled item settled while the person it had is still one of them. Ajour records `[]` when you leave `otherAssignees` out.
- **The user.** Return the user as `viewerAssignee` on each full sync, in the same id space as `assignee`, so a process profile's `assignee: me` rule finds the user's items. Ajour keeps the last one it received for the connection. Without it, Ajour can't tell the user's items from someone else's. It may differ from `viewer`, which is in the id space of comment authors.
- **`searchAssignees`.** Ajour calls it when the field opens, with an empty `query`: return the people most likely to take the item, such as the people on it and those recently active in its project. It calls it again for each name the user types: search everyone the item can be assigned to. Return at most `limit` people.
- **`writeSettle`.** `assignee` is an id you returned. Assign the item to that person, or unassign it for `null`. With several assignees, replace only the one you send as `assignee`, and keep `otherAssignees`.

The ids are yours, and Ajour only hands them back. Use the id your write takes, which may not be your mention id: Azure DevOps mentions use the identity id, while its assigned-to field takes the unique name.

When a connection declares access choices, a typed `query` needs the one that lists `searchAssignees`, as people search does. Without it, Ajour lists the empty query's people and filters them by the typed name itself.

## Titles

Declare `capabilities.connector.title` with `write: true` when your tool lets Ajour rename an item. Titles always sync from your tool; the flag only adds the write, on [writeSettle](#writesettle), so it also needs `connector.settle`.

- **Who renames.** An agent's title edit through Ajour's MCP server reaches your tool, at once, with no Undo toast (ADR 0034). The user's own title edits stay in Ajour, so the next sync brings your title back. Without the flag, Ajour refuses an agent's title edit on your items and says the title follows your tool.
- **`writeSettle`.** `title` is 1 to 240 characters, trimmed: Ajour never writes a longer title than a sync can send. Rename the item, and write nothing when it already has that title. A title can come alone or with a state, priority or assignee.
- **Limits.** Set `maxLength` when your tool takes fewer than 240 characters, measured as your tool measures it. Ajour refuses a longer title rather than cutting it.
- **Access.** A title write needs the access choice that lists `writeSettle`, such as Edit work items. When it is off, Ajour holds the title for the user to review in Sync review, as it holds a settle.

## Labels

Declare `capabilities.connector.labels` (`{}`) when your tool puts labels or tags on items. Return each item's `labels` from `syncConnection`, done items included:

- `name`: the label as your tool shows it, up to 400 characters.
- `color`: six hex digits, without `#`, when your tool gives the label a color.

Send at most 100 per item. Leave `labels` out, or send `[]`, for an item without any: Ajour records an empty list. Ajour keeps the labels of the last sync, so one you removed in your tool leaves Ajour's item at the next sync. Without the flag, Ajour drops any `labels` you send.

Declare `labels` with `write: true` when Ajour may change them. The flag adds the write on [writeSettle](#writesettle), so it also needs `connector.settle`. Settle uses it to hand an item back with a process profile's `withChanges.agent`:

- **`writeSettle`.** `addLabels` and `removeLabels` are label names, at most 100 each, never the same name in both. Add and remove them, and keep the item's other labels. A label already there, or one to remove that isn't, writes nothing. Throw when a label to add can't exist, such as a GitHub label the repository doesn't have: Ajour then restores the item's labels and shows your message. Labels can come alone or with a state, priority, assignee or title.
- **Syncs.** While a label write waits, and after it lands until a sync that started later, Ajour keeps the labels it shows rather than the ones a sync sends.
- **Without the flag,** Ajour sends no labels, and the API refuses a settle with labels: "This plugin does not write labels."

## Changed since

Declare `capabilities.connector.changedSince` (`{}`) when your tool can list the items changed after a time. Between full syncs, Ajour then calls `syncConnection` with `syncOptions.changedSince`, an ISO time: about every minute while the user has the backlog on screen, and every 5 minutes while an agent handoff works. Full syncs still run at the connection's interval.

- Return only the items in your sync's scope that changed at or after that time, done items included, so Ajour archives the ones that closed. Return nothing else: Ajour archives no item a check leaves out.
- Return every changed item or fail. When your tool caps a list, or a read fails, throw: a check that returns part of the list would count as fresh. After a failed check, Ajour runs a full sync next.
- The time is in your tool's clock: a few minutes before the last full sync, as the `Date` header of its answers told Ajour. It stays the same until the next full sync, so a cached answer can serve a repeat, such as GitHub's 304 to an `If-None-Match` with the first page's ETag. When your tool's answers carry no `Date`, or its clock is more than 5 minutes from the user's, Ajour runs full syncs instead of checks.
- Read only the changed items' comments and estimates. The others wait for the next full sync.

Ajour watches the answers your requests get. A 429, a `Retry-After` header, an `X-RateLimit-Delay` header, or a 403 with `X-RateLimit-Remaining: 0`, on any request of the connection drops it back to its interval until a full sync succeeds without one, and Ajour sends no sync before the time a `Retry-After` or GitHub's `X-RateLimit-Reset` names, so you don't have to report rate limits. After a failed sync, Ajour waits 1, 2, 4, then 8 minutes, up to the connection's interval, before the next.

Without the flag, Ajour runs a full sync every 5 minutes while an agent handoff works, and nothing faster while the user has the backlog on screen.

## Spec trees

Declare `capabilities.connector.specTrees` (`{}`) when your sync can bring a spec's whole tree into the backlog ([ADR 0036](https://github.com/les-cabochons/ajour/blob/main/docs/adr/0036-a-specs-whole-tree-joins-the-backlog.md)). While the user has a [process profile](/developers/manifest#process-profiles) on for the connection, Ajour calls `syncConnection` with `syncOptions.specTrees`: the spec rules of the profiles on, without `showAs`.

```ts
type SpecRule =
  { itemTypes: string[] } | { labels: string[] } | { treeTop: true };

interface BacklogSpecTrees {
  rules: SpecRule[]; // every source project, unless it has its own
  projects?: Record<string, SpecRule[]>; // a source project's own; [] = no specs there
  created?: string[]; // source ids of tree tops agents created through Ajour, up to 500
}
```

An item is a spec when any rule of its source project (its `projectName`) matches it: its type is one of `itemTypes`, it has one of `labels`, or, for `treeTop`, it has no parent and has children. Compare names as written.

- **Which specs.** A spec is in scope when it is assigned to the user or is the spec of one of the user's items (the nearest item up its parents that is a spec). Leave out a spec the user only created ([#1154](https://github.com/les-cabochons/ajour/issues/1154)): a lead who writes the team's specs would get every one of them, with everyone's work under it. The user's items are those assigned to them: when your connection lists anyone's items, as Azure DevOps' "Open tasks across organization" does, only those assigned to the user bring their spec, or the trees of everyone's recent items would join and keep growing. You may leave out specs in a done state.
- **What Ajour created.** `created` names, by `sourceId`, the items agents created at the top of a tree on the connection through Ajour's MCP server with [`createItem`](#createitem), while the profile that created each is still on for its source project and your plugin still ships it. An item created under a parent is named only when its parent link failed (`parentLinked: false`), since it is then a tree top after all. Otherwise it isn't named: it comes with its parent's tree when the parent is in one, and otherwise follows the usual rules, the same as any other item nobody has. Read them by id, and return each with its whole tree as if it were a spec, whatever the rules say, while its source project's rules aren't `[]`: a spec an agent just created has no children yet, so a `treeTop` rule doesn't match it, and nobody has it. A source id your sync can't read, because it is gone or the token may not see it (GitHub answers not found or forbidden), or one in a done state Ajour doesn't track, you may leave out. Read each once: one you already read, such as an item assigned to the user, needs no second read.
- **What to return.** Every item under each spec in scope, at any depth, the spec included, as candidates with their `parentSourceId`, whoever they are assigned to. Your usual cap doesn't apply: read the tree in batches, as the Azure DevOps plugin reads it 200 work items at a time, past its query's limit of 200. Return a tree's done items when Ajour tracks them, so it archives them as done. The spec's own parent stays a context item.
- **Whole trees or nothing.** A full sync's answer replaces the connection's items: an item of a tree you leave out is archived as missing from sync. When a tree is too large to return, throw.
- **When.** Ajour sends `specTrees` with a full sync and a refresh of named items (`sourceIds`), never with a check (`changedSince`): a check lists only the user's changed items, Ajour archives nothing after it, and the trees refresh at the next full sync. A sync without `specTrees`, such as after the user turns the profile off, returns the user's own items again, and Ajour archives the trees' items as missing from sync, except those kept when missing from sync. A one-item refresh carries `specTrees` for a plugin that answers `sourceIds` with a full sync, whose answer would otherwise leave out someone else's tree item, so the refresh fails. A plugin that reads just the items `sourceIds` names, as the GitHub and Azure DevOps plugins do, can ignore `specTrees` there: Ajour archives nothing after a one-item sync.

Without the flag, Ajour sends no `specTrees`, and the user's own items stay the sync's scope whatever profiles are on.

## Blocking links

Declare `capabilities.connector.blockers` (`{}`) when your tool records that one item blocks another, such as GitHub issue dependencies or Azure DevOps Predecessor links. Ajour orders a spec's items by them: an item no other item in its spec blocks comes first (**Start**), the items that wait the longest come last (**Last**), and the others sit between (**Then**).

- **What to send.** Each candidate's `blockedBy`: the `sourceId`s of the items that block it, in the same connection, up to 100. Send `[]` for an item nothing blocks.
- **When.** Read the links in a full sync or a one-item refresh that carries `syncOptions.specTrees`. Leave `blockedBy` out of a check (`changedSince`) and of a sync without `specTrees`: Ajour then keeps the links it has.
- **Blockers outside the sync.** Send a blocker your sync doesn't return as a context item, with its `stateDone`, so Ajour knows whether it still blocks. Ajour counts a blocker it can't find as one that still blocks.
- **Cost.** Read the links with the items, in the same batched requests. The GitHub plugin asks each issue for its first 20 blockers in the search query and reads the rest of a longer list 20 issues per request; the Azure DevOps plugin reads relations with the work items and fetches the missing predecessors 200 at a time.

Without the flag, Ajour drops any `blockedBy` you send, and a spec's items keep the list's order.

Declare `blockers` with `write: true` when agents may change the links. Only agents do, through `set_blockers` and `create_work_item`'s `blocked_by` on Ajour's MCP server; the flag needs `connector.settle`.

- **`writeSettle`.** `addBlockedBy` and `removeBlockedBy` are the source ids of blockers to link and unlink, at most 100 each, never the same one in both and never the item itself. Ajour sends only items of the same connection, but `removeBlockedBy` can name a blocker your sync sent that Ajour never synced. A blocker already linked, or one to remove that isn't, writes nothing. Look every blocker up before you write anything, and throw when one can't be linked, such as an issue GitHub can't find or a work item of another organization. Blockers can come alone or with the other settle values.
- **Access.** Ajour counts blocking links as edits: the write waits for Sync review while your `connectionAccess` choice that lists `writeSettle` is off, as Azure DevOps' **Edit work items** does.
- **`createItem`.** With `createItem` too, the create request can carry `blockedBy`. Link them after the item exists, and name a link that fails in `missing`. Since a create can't wait for Sync review, Ajour refuses a create with `blockedBy` while the choice that lists `writeSettle` is off.
- **Syncs.** While a blocker write waits, and after it lands until a sync that started later, Ajour keeps the blockers it shows rather than the ones a sync sends.
- **Without the flag,** Ajour sends no blockers, and the API refuses a settle or a create with them: "This plugin does not write blocking links."

## listItemActivity

Declare `capabilities.connector.activity` (`{}`) to list an item's activity in the backlog peek: its creation and its state and assignee changes. Ajour asks when the peek opens, with the item's `sourceId` and a `limit` of up to 100, and never stores the answer. See [ADR 0008](https://github.com/les-cabochons/ajour/blob/main/docs/adr/0008-backlog-comments-are-fetched-and-written-at-once.md).

- Return at most `limit` changes, newest first. Each has an `id` unique within the item, a `kind` (`created`, `state` or `assignee`), and `at`, when your tool recorded it, in ISO 8601.
- For a state change, `from` and `to` are the state names your sync sends. For an assignee change, they are the people's display names. Leave one out for none, such as `from` on a first assignment.
- Return `actor`, who made the change, in the same id space as comment authors, and the user as `viewer`. Ajour's MCP server writes with the user's credentials, so your tool names the user for those changes: Ajour marks them "via Ajour MCP" from its own record of the writes it made, and only on changes whose `actor` is the `viewer`.
- Ajour marks a change only when it is sure. The change must have the values the write set: the state name your `writeSettle` returned, or the assignee's display name. `writeSettle` must have returned a `revision`, and the change must carry the same `revision`, or, when your changes carry none, come within two minutes of the write. When more than one change could be the write's, Ajour marks none. Leave `from` out when you don't know the previous value, rather than guess it.
- Include the `created` change only when it is among the newest `limit`.
- A read needs no access choice. If you call an endpoint the sync doesn't, declare it under the access choice that reads the backlog.

## createItem

Declare `capabilities.connector.createItem` (`{}`, or `{ "areaAndIteration": true }`) to let an agent create specs and items in your tool through Ajour's MCP server, with `create_spec` and `create_work_item` with `source`. Ajour never creates an item for the user. Plugin API 4 only.

- Declare a `connectionAccess` choice that lists `createItem` in its `operations`, off by default (`always: false`), such as GitHub's **Create work items**. Ajour refuses every create for a plugin without one, and calls `createItem` only while the connection has the choice on and gives agents **Read and write**. When your create goes through an endpoint the sync uses too, such as a GraphQL endpoint, the broker can't hold it back by the endpoint: check `connection.access` in `createItem` as well.
- The request has the `sourceProject` (as your sync's `projectName`), the `title`, and, when they apply, a Markdown `description`, the `itemType`, the `parentSourceId` of the item it goes under, the `labels` by name, the `assignee` by the id your people use, a `state`, and with `connector.blockers.write` the `blockedBy` source ids to link after the create (see [Blocking links](#blocking-links)). Ajour fills the type and labels from the process profile's `createAs` for the level, and the labels, assignee and state from its With change.
- With `areaAndIteration: true`, the request may also carry an `area` and an `iteration`, the paths an agent gave `create_spec`, whole or under the project, such as `Payments` or `Mercury\Payments`. Place the item there; without them, a child goes where its parent is and an item at the top in the project's root area with no iteration, as Azure DevOps does. Ajour refuses both, creating nothing, for a plugin that doesn't declare it.
- Look up everything first, and refuse with a reason, creating nothing, when your tool lacks a label, type, person or parent, or when the project is outside the connection. A plain error means nothing was created: Ajour tells the agent so. Throw one only when your tracker itself refused the create, in its own error shape rather than a proxy's plain message, or your plugin refused before sending it. Send the create with `redirect: "manual"`, so the broker hands a redirect back instead of following it and you never read a followed redirect's answer as the create's. Once an answer names the new item, return it whatever fails after, and list what you couldn't build in `missing`. Any other failure may follow a create that happened, such as an error from `ajour.http` whatever its code (the broker can refuse or drop an answer after it sent the request), a redirect, a 5xx or an answer that doesn't name the new item: throw an error with `mayHaveStarted: true`. Ajour then tells the agent it can't tell, and to look before creating it again, as it does after a timeout, a crash or a result it can't read. Ajour never sends a create twice.
- When a process profile applies to the create, Ajour keeps the `sourceId` of an item you create at the top of a tree, or under a parent whose link failed, and sends it in every full sync's [`specTrees.created`](#spec-trees) while that profile applies, so the item stays in the backlog.
- Return the new item's `sourceId`, the one your sync gives it, its `externalId` and `url`. Ajour refreshes it into the backlog at once by `sourceId`.
- A step after the create that fails, such as linking the parent or a blocker, must not fail the call: return the item with `missing`, up to 10 sentences, one per step. Ajour gives them to the agent, who fixes them rather than creating the item again.
- With a `parentSourceId`, return `parentLinked`: `false` when the link to the parent failed or wasn't confirmed, `true` otherwise. Ajour keeps an item whose parent link failed as a tree top. Without it, Ajour takes any `missing` step as the parent link.
- There is no delete.

## describeItemTypes

Declare `capabilities.connector.itemTypes` to tell the connection form about your item types, for its [fields by item type](/developers/manifest#fields-by-item-type). Ajour calls it once each time the user opens the form of a saved connection, while its backlog capability is on. A new connection makes no call.

The request lists the types the form shows: those of the connection's synced items, each with the `sourceId` of one of its items so you can find its project, then the types the saved value names, without one. Return, for each type you know:

- `iconSvg`: the type's icon, as SVG markup of at most 20,000 characters. Ajour draws it at 14px, as an image, so scripts and links in it do nothing. Leave it out and the row shows none.
- `fields`: the type's fields, each with its `name` and, if your tool has one, its `id`.
- `suggestions`: by the id of a field the `typeOverrides` field replaces, the names of the type's fields to use instead, best first.

When a type's chip is empty and the connection's field for it is not among the type's `fields`, by name or id in any case, the row says "Task has no Effort field.". With a suggestion, the chip shows your first one, dashed, and **Use it** fills the chip. Without one, the chip reads "none on this type". Nothing is saved until the user saves the form. Without `fields`, Ajour can't tell what a type lacks and says nothing. The chips also suggest the type's field names as the user types.

Add the types the request didn't name, such as those no synced item has yet: **Add a type** offers them. Return at most 200 types.

If you throw, the form works as it does without this function, and says under its heading that it couldn't read the item types. No access choice gates the call: it only reads.

## readDescription

Return the item's description as your tool holds it now, converted as in a sync: `text`, `lost` and `cut`. Ajour calls it in the background when the user starts editing, to warn when the description changed since the last sync, and before every save, to merge with what changed.

## writeDescription

Ajour sends the Markdown to write in `text`, and in `expected` the `text` your `readDescription` returned just before. Convert the item's current description as you do in `readDescription`:

- If it is still `expected`, write `text`, converted to your tool's format, and return `outcome: "written"` with the description as your tool now holds it, converted back.
- If it is not, someone changed it in between. Write nothing, and return `outcome: "conflict"` with the description as it is. Ajour records a conflict for the user to resolve.
- If it is, but its conversion now has `lost` entries, write only when each of them is in the request's `allowedLoss`. Ajour sends the names the user saw, on a connection with **Allow lossy conversion** on, before choosing **Save anyway**. Otherwise throw a message naming the loss. A `cut` description is never written.

Ajour has already merged the user's edit with what changed in your tool, line by line, so write `text` as it is. Keep images and mentions as the sync sent them. If the converted text is too long for your tool, or the write fails, throw: Ajour keeps the user's text and shows your message with Retry.

Ajour writes at once, with no Undo toast, and one write at a time per item.

## listItemComments

Return a page of an item's comments when the user opens it. Ajour asks for the newest 5, then 20 more each time the user presses **Show earlier comments**, passing the `earlierCursor` you returned. An agent the user allowed to read comments asks for up to 50 at a time. Return the page oldest first, and set `earlierCursor` while earlier comments remain. Return `total` when your tool says how many comments the item has.

Declare the features your tool supports under `capabilities.connector.comments`. The key alone means you list and post comments:

```json
"connector": {
  "comments": {
    "edit": true,
    "delete": true,
    "reactions": ["like", "heart"],
    "mentions": true,
    "maxLength": 32767
  }
}
```

- `reactions` lists the reactions your tool supports, in Ajour's names: `like`, `dislike`, `heart`, `hooray`, `laugh`, `confused`, `rocket` and `eyes`. Return each comment's counts and whether the user reacted.
- Convert each comment to Markdown. Write a mention as `[@Display Name](mention:<id>)`, where the id is yours and stays opaque to Ajour. Ajour shows it as a chip and never follows it.
- Return the user as `viewer`, in the same id space as comment authors, so Ajour can tell which comments are theirs.
- Set `restrictedTo` to the group or role that may read a restricted comment, such as a Jira role.
- Ajour never stores the comment text it fetches. It holds the newest page in memory for five minutes, so throw rather than return a partial page. See [ADR 0008](https://github.com/les-cabochons/ajour/blob/main/docs/adr/0008-backlog-comments-are-fetched-and-written-at-once.md).
- Ajour adds its own **Agent access** field to your connection form: None, the default, Read, or Read and write. It covers comments, descriptions when you declare `description.write`, and the state, priority and title writes of `settle` and `title.write`: an agent makes none of them without Read and write. A plugin that declares only `settle` or `title.write` gets the field too. The value never reaches your plugin. Calls for an agent arrive like the user's.

## postItemComment

Post the comment at once and return it as your tool stored it. A comment typed in the settle dialog, or posted by an agent, comes once its Undo toast closes, and after `writeSettle` when the settle writes. Ajour sends Markdown, with mentions as `[@Name](mention:<id>)`, and shows your returned comment at the end of the thread. If you throw, Ajour keeps the text as a draft and shows your message, so the user can send it again. Ajour doesn't retry a failed post. A settle or agent comment waits on the device for its Undo window, so after a quit it can reach you at the next launch. Declare `maxLength`, 1 to 10,000,000, when your tool limits comment length, measured as your tool measures it, and check the converted size before you send.

## Editing, deleting and reacting

Declare `edit`, `delete` and `reactions` under `capabilities.connector.comments` for what your tool allows. Ajour offers edit and delete only on the user's own comments, those whose author is your `viewer`.

- `editItemComment` saves at once and returns the comment as your tool stored it. If you throw, the editor keeps the text and shows your message.
- `deleteItemComment` comes once the Undo toast closes, about 8 seconds after the user deletes, or at the next launch if Ajour quit first. Return `{}`. If you throw, the comment comes back and Ajour shows your message.
- `setItemCommentReaction` adds the user's reaction when `reacted` is true and removes it otherwise. Return the comment's reactions after the change. Ajour shows the change before you answer and puts it back if you throw.

## Mentions

With `mentions: true`, Ajour suggests people when the user types `@` in a comment and calls `searchItemPeople` with what they typed. A bare `@` calls it with an empty `query`: return the people most likely to be mentioned, such as the item's assignee and commenters, or none. A `query` can hold up to three words, such as `Ana Silva`, so match it against whole names. Return at most `limit` people who can be mentioned on the item, with the ids your mentions use, and each one's `email` when you know it, which Ajour shows under the name. Ajour inserts `[@Display Name](mention:<id>)` and shows it as a chip; your `postItemComment` and `editItemComment` turn it into your tool's mention, so the person is notified.

## Errors

- Throw an `Error` whose message tells the user what to do, such as `Set a priority field on the Azure DevOps connection to write priority.`
- Prefix HTTP failures with the tool's name and status, such as `Jira request failed (401): …`.
- Ajour shows the message on the connection's row, in a toast, or in the settle error. It replaces secret connection values with `[secret]`, and cuts messages at 1,000 characters, so put the useful part first.
- A result that does not match the types below fails the whole call with a validation message. Test your results against the limits.

## Types

This block lists the shapes of the contract. `@ajour/plugin-sdk` ships the same types for plugin API 4, generated from Ajour's schemas, and is the source to import from; where the two differ, the SDK is right. In particular, an API 4 plugin's `PluginConnection` has no secret in `config`.

```ts
export type BacklogPriorityLevel = "urgent" | "high" | "medium" | "low";

export interface BacklogItemActivityRequest {
  sourceId: string;
  /** 1 to 100. */
  limit: number;
}

export interface BacklogItemActivityResult {
  viewer?: BacklogPerson;
  /** Newest first, at most `limit`. */
  changes: {
    id: string;
    kind: "created" | "state" | "assignee";
    /** ISO 8601. */
    at: string;
    actor?: BacklogPerson;
    /** States, or people by display name. Absent means none. */
    from?: string;
    to?: string;
    /** The `revision` your `writeSettle` returned for the write that made it. */
    revision?: string;
  }[];
}
export type PluginFieldValue = string | number | boolean;
export type PluginFieldValues = Record<string, PluginFieldValue>;
export type PluginSummaryValues = Record<string, string | number | boolean>;

/** The capabilities a user can turn on and off. "connector" is the backlog. */
export type SwitchableCapability =
  "connector" | "codeHost" | "calendar" | "team";

export interface PluginValidationContext {
  /** The capabilities the user has on. */
  capabilities: SwitchableCapability[];
}

export interface PluginValidationResult {
  /** Stored as the connection's config, as is. */
  normalizedConfig: PluginFieldValues;
  /** Shown on the connection's row. Never secret. */
  connectionSummary?: PluginSummaryValues;
}

export interface PluginConnection {
  id: string;
  pluginId: string;
  label: string;
  tenantLabel: string;
  autoSync: boolean;
  autoSyncIntervalMinutes: number;
  /** Unix milliseconds. */
  connectedAt: number;
  lastSyncAt?: number;
  lastError?: string;
  /** The normalizedConfig from validateConnection. */
  config: PluginFieldValues;
}

export interface BacklogImportCandidateInput {
  /** Your plugin id. */
  source: string;
  connectionId: string;
  connectionLabel: string;
  tenantLabel: string;
  /** Stable and unique within the connection. Up to 400 characters. */
  sourceId: string;
  /** The ID people see, such as "42", "ENG-1" or "acme/api#42". Up to 400 characters. */
  externalId: string;
  /** An absolute URL. */
  sourceUrl?: string;
  /** 1 to 240 characters. */
  title: string;
  /** The item's description, in Markdown. Up to 4,000 characters. Ignored with `description`. */
  note?: string;
  /** The full description, synced both ways. See Descriptions. */
  description?: {
    /** Markdown. Up to 64,000 characters. */
    text: string;
    /** What the conversion to Markdown dropped. Up to 20 names. */
    lost?: string[];
    /** The source's text was longer, and you cut it. */
    cut?: boolean;
  };
  /** Up to 400 characters: a GitHub `owner/repo` reaches 140. */
  projectName?: string;
  /** Such as "Bug" or "User Story". Up to 120 characters. */
  workItemType: string;
  /** Up to 120 characters. */
  state?: string;
  /** The state's category, such as "In Progress". */
  stateCategory?: string;
  /** True in a done category. Ajour archives done items. */
  stateDone?: boolean;
  /** Up to 240 characters. */
  assignedTo?: string;
  /** With `connector.assign`. Leave it out, or `null`, for an unassigned item. */
  assignee?: BacklogPerson | null;
  /** With `connector.labels`. Up to 100. See Labels. */
  labels?: { name: string; color?: string }[];
  /** With `connector.blockers`. Up to 100 source ids. See Blocking links. */
  blockedBy?: string[];
  priority?: BacklogPriorityLevel;
  /** Hours, 0 or more. */
  originalEstimateHours?: number;
  remainingEstimateHours?: number;
  completedEstimateHours?: number;
  /** The parent's `sourceId`. See Parents, subitems and context items. */
  parentSourceId?: string;
  /** Ignored. */
  parentTitle?: string;
  /** Ignored: Ajour works out the depth from `parentSourceId`. */
  depth: 0 | 1;
  /** Ignored, except that `false` makes the item a context item. */
  selectable?: boolean;
  /** Selected for import in Sync review. Defaults to true. */
  selected?: boolean;
  /** Ignored. */
  childCount?: number;
  /** When the item reached Ajour, in Unix milliseconds. Defaults to now. */
  pushedAt?: number;
}

export interface BacklogSyncEstimateFieldState {
  baselineValue?: number;
  remoteValue?: number;
  resolution?: "keep_local";
}

/** An item Ajour tracks for this connection, with Ajour's estimates. */
export interface BacklogSyncWorkItem {
  localWorkItemId: string;
  sourceId: string;
  originalEstimateHours?: number;
  remainingEstimateHours?: number;
  completedEstimateHours?: number;
  estimateSync?: {
    originalEstimateHours?: BacklogSyncEstimateFieldState;
    remainingEstimateHours?: BacklogSyncEstimateFieldState;
    completedEstimateHours?: BacklogSyncEstimateFieldState;
  };
  /** Set on settled items: report the comments posted after it (ISO 8601). */
  commentsSince?: string;
}

export interface BacklogSyncFieldUpdate {
  status: "noop" | "pushed" | "pulled" | "conflict" | "error";
  localValue?: number;
  remoteValue?: number;
  baselineValue?: number;
  nextBaselineValue?: number;
  message?: string;
}

export interface BacklogSyncWorkItemUpdate {
  localWorkItemId: string;
  sourceId: string;
  fields: {
    originalEstimateHours?: BacklogSyncFieldUpdate;
    remainingEstimateHours?: BacklogSyncFieldUpdate;
    completedEstimateHours?: BacklogSyncFieldUpdate;
  };
}

/** A candidate's direct parent or child that is not a candidate itself. */
export interface BacklogContextItem {
  sourceId: string;
  externalId: string;
  sourceUrl?: string;
  title: string;
  workItemType: string;
  state?: string;
  /** True in a done category: a done subitem counts as done. */
  stateDone?: boolean;
  /** The owner's display name. Leave it out when no one is assigned. */
  assignedTo?: string;
  parentSourceId?: string;
  remainingEstimateHours?: number;
}

export interface BacklogPluginSyncResult {
  /** The candidates: the items in the connection's scope. */
  items: BacklogImportCandidateInput[];
  /** The items around the candidates. Defaults to none. */
  contextItems?: BacklogContextItem[];
  workItemUpdates?: BacklogSyncWorkItemUpdate[];
  /** The user, in the id space of comment authors. Needed with `commentFacts`. */
  viewer?: BacklogPerson;
  /** The user, in the id space of `assignee`. With `connector.assign`. */
  viewerAssignee?: BacklogPerson;
  /** At most 1,000 items. */
  commentFacts?: BacklogItemCommentFacts[];
}

/** A comment without its text. */
export interface BacklogCommentFact {
  id: string;
  author: BacklogPerson;
  /** ISO 8601. */
  createdAt: string;
  mentionsViewer?: boolean;
}

export interface BacklogItemCommentFacts {
  localWorkItemId: string;
  /** At most 50. */
  comments: BacklogCommentFact[];
}

/** A state an item can move to when it is settled. */
export interface BacklogSettleState {
  name: string;
  category: string;
  done: boolean;
}

export interface BacklogSettleStatesRequest {
  sourceId: string;
}

export interface BacklogSettleStatesResult {
  states: BacklogSettleState[];
}

export interface BacklogItemTypesRequest {
  /** At most 200. `sourceId` is one synced item of the type. */
  types: Array<{ name: string; sourceId?: string }>;
}
export interface BacklogItemType {
  name: string;
  /** At most 20,000 characters. */
  iconSvg?: string;
  fields?: Array<{ name: string; id?: string }>;
  /** By overridden field id, the type's field names to propose, best first. */
  suggestions?: Record<string, string[]>;
}
export interface BacklogItemTypesResult {
  /** At most 200. */
  types: BacklogItemType[];
}

/** Only the fields the settle changed. At least one is set. */
export interface BacklogSettleWriteRequest {
  sourceId: string;
  state?: string;
  priority?: BacklogPriorityLevel;
  /** With `connector.assign`: a person's id, or `null` to unassign. */
  assignee?: string | null;
  /** With `connector.title.write`: the item's new title, 1 to 240 characters. */
  title?: string;
}

export interface BacklogSearchAssigneesRequest {
  sourceId: string;
  /** What the user typed; empty when the field opens. */
  query: string;
  /** 1 to 20. */
  limit: number;
}

export interface BacklogSearchAssigneesResult {
  /** In the id space of the settle write's `assignee`. */
  people: BacklogPerson[];
}

export interface BacklogReadDescriptionRequest {
  sourceId: string;
}

export interface BacklogReadDescriptionResult {
  /** As in a sync's `description`. */
  description: { text: string; lost?: string[]; cut?: boolean };
}

export interface BacklogWriteDescriptionRequest {
  sourceId: string;
  /** The Markdown to write. Up to 64,000 characters. */
  text: string;
  /** The text `readDescription` returned before the write. */
  expected: string;
  /** The `lost` names the user saw and saved anyway. */
  allowedLoss?: string[];
}

export interface BacklogWriteDescriptionResult {
  /** `conflict` when the tool no longer held `expected`, and nothing was written. */
  outcome: "written" | "conflict";
  /** The description as the tool holds it after the write, or as it is. */
  description: { text: string; lost?: string[]; cut?: boolean };
}

/** The item's values in the tool after the write. */
export interface BacklogSettleWriteResult {
  state?: string;
  stateCategory?: string;
  stateDone?: boolean;
  priority?: BacklogPriorityLevel;
  /** Your tool's id for the change, also sent on its activity changes. */
  revision?: string;
}

export type BacklogReaction =
  | "like"
  | "dislike"
  | "heart"
  | "hooray"
  | "laugh"
  | "confused"
  | "rocket"
  | "eyes";

/**
 * A person in the tool. A comment's author and a mention use the comments' id
 * space; an assignee uses the settle write's.
 */
export interface BacklogPerson {
  /** Up to 400 characters. */
  id: string;
  displayName: string;
  /** Shown under the name in the @ suggestions and the Assignee field. */
  email?: string;
}

export interface BacklogListItemCommentsRequest {
  sourceId: string;
  /** 1 to 50. */
  limit: number;
  /** An `earlierCursor` you returned before. */
  cursor?: string;
}

export interface BacklogComment {
  id: string;
  author: BacklogPerson;
  /** Markdown. Mentions are `[@Name](mention:<id>)`. */
  body: string;
  /** ISO 8601. */
  createdAt: string;
  /** ISO 8601, when the comment changed after it was posted. */
  updatedAt?: string;
  reactions?: {
    reaction: BacklogReaction;
    count: number;
    viewerReacted: boolean;
  }[];
  /** The group or role that may read it, when restricted. */
  restrictedTo?: string;
}

export interface BacklogPostItemCommentRequest {
  sourceId: string;
  /** Markdown. Mentions are `[@Name](mention:<id>)`. */
  body: string;
}

export interface BacklogPostItemCommentResult {
  /** The comment as your tool stored it. */
  comment: BacklogComment;
}

export interface BacklogEditItemCommentRequest {
  sourceId: string;
  commentId: string;
  /** Markdown. Mentions are `[@Name](mention:<id>)`. */
  body: string;
}

export interface BacklogDeleteItemCommentRequest {
  sourceId: string;
  commentId: string;
}

export interface BacklogSetItemCommentReactionRequest {
  sourceId: string;
  commentId: string;
  reaction: BacklogReaction;
  /** True to add the user's reaction, false to remove it. */
  reacted: boolean;
}

export interface BacklogSetItemCommentReactionResult {
  reactions: NonNullable<BacklogComment["reactions"]>;
}

export interface BacklogSearchItemPeopleRequest {
  sourceId: string;
  /** What the user typed after `@`; empty after a bare `@`. */
  query: string;
  /** 1 to 20. */
  limit: number;
}

export interface BacklogSearchItemPeopleResult {
  /** In the id space of `mention:<id>`. */
  people: BacklogPerson[];
}

export interface BacklogListItemCommentsResult {
  viewer: BacklogPerson;
  /** Oldest first, at most 50. */
  comments: BacklogComment[];
  total?: number;
  /** Set while earlier comments remain. */
  earlierCursor?: string;
}
```

Ajour's own schemas for these types are in [`packages/shared/plugins.ts`](https://github.com/les-cabochons/ajour/blob/main/packages/shared/plugins.ts) and, for comments, [`packages/shared/backlog-comments.ts`](https://github.com/les-cabochons/ajour/blob/main/packages/shared/backlog-comments.ts). They are the source of truth.
