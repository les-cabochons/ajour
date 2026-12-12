# Agent work is marked by labels and live handoffs, not the assignee

Backlog shows who each backlog item in a spec is **with**: the user, an agent, someone else, or no one. The assignee looks like the obvious source, but it can't tell an agent from the user. In Matt Pocock's skills and in wayfinder, a session claims an item by assigning it to the developer who drives it, so an item an agent is working on is assigned to a human. And no tracker (Azure DevOps, GitHub, Jira) has an "assigned by an agent" signal ([#1052](https://github.com/les-cabochons/ajour/issues/1052), [#1053](https://github.com/les-cabochons/ajour/issues/1053)).

So With is decided in this order, first match wins ([#1055](https://github.com/les-cabochons/ajour/issues/1055)):

1. **A live handoff on the item.** Working means an agent has it; Needs you means the user has it. A spec's handoff marks only the spec: its items keep their own rules.
2. **The process profile's rules**, in order: labels or tags (`ready-for-agent`, `ready-for-human`), then source state, then assignee, then item type. The assignee rule covers the reverse case, an agent assigning a subitem to the user. A profile may also name tracker accounts that are agents.
3. **Otherwise no one.**

## Considered options

- **The assignee alone.** Wrong for every process that claims by assigning the human.
- **Separate tracker accounts for agents.** Works only where a team can add bot users, and costs a licence in Azure DevOps and Jira. Kept as an optional rule, never required.
- **Ajour's own record of who handed what.** Lost the moment an agent edits the tracker directly, which the user's process does.

## Consequences

- A process must write its labels for Ajour to show agent work. Handing an item back through Settle may change labels, so the backlog contract needs label writes (today it writes state, priority and assignee).
- The agent's reason for handing an item to the user is a tracker comment starting with a marker the profile names, so it survives direct edits too.
