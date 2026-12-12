# A spec's whole tree joins the backlog

[Sync every item type, nest backlog items at any depth…](https://github.com/les-cabochons/ajour/issues/335) keeps the backlog to the user's own items: someone else's parent or subitem is a **source item**, shown for context, opened in its source tool, never written to. A spec breaks that rule. Most items in a spec are with an agent or no one, not assigned to the user, yet the user has to see them in Group: Spec and on the spec page, peek them, and change who has them, and agents move them through Ajour's MCP server ([#1060](https://github.com/les-cabochons/ajour/issues/1060)).

So when a process profile is on, a spec in scope brings its whole tree into the backlog as backlog items, at any depth. A spec is in scope when it is assigned to the user, was created by the user, is the spec of any item already in scope, or was created through Ajour's MCP server. Outside spec trees, #335's rule stands: a parent never comes along.

## Considered options

- **Spec trees as source items, with a peek and writes added to source items.** It undoes two things #335 rules out (reading a source item inside Ajour, and writing to one) for every source item, not only those in specs.
- **Only the user's own items, plus #335's direct parent and children.** The spec page and Group: Spec would miss most of the work, and an item an agent creates would leave on the next full sync.

## Consequences

- The sync scope depends on the connection's process profiles: turning a profile on or off adds or removes whole trees on the next sync, through the existing missing-from-sync rule.
- An item an agent creates in a spec stays in the backlog, because its spec is in scope.
- A plugin fetches each spec's tree beyond its usual cap; the Azure DevOps plugin reads it in batches of 200.
- A spec's own parent, such as an Epic, stays a source item.
