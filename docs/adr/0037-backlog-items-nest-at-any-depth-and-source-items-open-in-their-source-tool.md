# Backlog items nest at any depth, and items outside the backlog are source items

Ajour's backlog had two levels, a backlog item and its subitems, and each backlog plugin squeezed its source tool's tree into them differently: Azure DevOps dropped Features and Epics, Jira turned Epic → Story → Sub-task into a subitem of a subitem, and GitHub ignored sub-issues. Syncing a subitem also pulled its parent into the backlog, even when the parent belonged to someone else. [#335](https://github.com/les-cabochons/ajour/issues/335) lets every item type sync and shows an item's real parent and subitems. This ADR replaces the one-level rule in the glossary.

**Backlog items nest at any depth.** A backlog item keeps its parent link: a parent backlog item for a manual item, a parent source id for a synced one. Ajour derives the depth from those links, guards against cycles in source data, and stores no hierarchy level. There is no limit on depth. A plugin sends each item's parent and never flattens its tool's tree.

**Items outside the backlog are source items.** After each sync Ajour keeps a source item for every item the sync returned, and replaces the previous set. A source item opens as its backlog item when one exists for its source id, and opens in its source tool otherwise. Ajour never changes, settles or writes to a source item. A parent or subitem that is not in the user's backlog is therefore shown as context and opened where it lives. Syncing an item no longer brings its parent into the backlog: a parent joins only when the user syncs it, or when it is in the connection's import scope.

**The backlog contract stays on plugin API 3.** A sync returns candidates as before, now with a parent link and without depth, child count, parent title and selectable. It also returns context items: for every candidate, its direct parent and all its direct children, in every state, whatever their type or owner, when they are not candidates themselves. Every item, candidate or context, carries its source id, external id, URL, title, type, state, whether that state is done, owner display name, parent link and remaining estimate. The plugin decides which items are in scope, and Ajour never names source types or states. From now on Ajour ignores depth, child count, parent title and selectable. Those fields go away in API 4, together with the `connector` to `backlog` rename of [#208](https://github.com/les-cabochons/ajour/issues/208).

**A backlog item reported as a context item is missing from sync.** When a sync returns one of the user's backlog items as a context item instead of a candidate, Ajour archives it as missing from sync, in every sync mode, unless Keep when missing from sync is on. This is how a backlog item that only came in as someone else's parent leaves the backlog, with no migration step. An archived backlog item then opens its source tool like any other source item.

## Considered options

- **Bump the plugin API to 4 now.** Rejected. The API version is global, and [ADR 0007](0007-plugins-are-untrusted-and-run-in-sandboxed-renderers.md) reserves API 4 for the sandbox, which drops compatibility with API 3. Bumping it for this contract would tie the two together.
- **Wait for #208's API 4.** Rejected. It would block this work behind a rename and the sandbox for no gain: the new fields are additive, and the ones that go away are ignored until API 4 removes them.
- **Keep the two-level rule and flatten each tool's tree in each plugin.** Rejected. It is what made the three plugins disagree, and it hides the chain the user works in.
- **Bring every parent into the backlog.** Rejected. It filled the backlog with items the user doesn't work on, and left the user no way to keep an item out.

## Consequences

- The close, settle, reopen and delete cascades walk descendant backlog items at any depth, along backlog item to backlog item links. They stop at source items and never write to one.
- "Show subitems", a subitem's priority following its parent, custom ordering and the project and task a subitem inherits apply only when the parent is a backlog item. An item whose parent is a source item behaves as a top-level item.
- Subitem progress counts every direct subitem of both kinds. A source item in a done state counts as done, and the hours left include the remaining estimates of the open ones.
