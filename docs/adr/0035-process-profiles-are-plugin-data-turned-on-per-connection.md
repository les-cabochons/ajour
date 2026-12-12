# Process profiles are plugin data, turned on per connection

A **process profile** tells Ajour how to read one way of working out of synced backlog items: which items are specs, backlog items and subitems, who each item is **with**, which change puts an item with the user, an agent or no one, and how its source states count towards **Spec progress** ([#1057](https://github.com/les-cabochons/ajour/issues/1057)). Profiles are declarative data that a backlog plugin ships in its manifest, such as "Matt Pocock skills" and "Wayfinder" in the GitHub plugin, or "Feature → PBI → Task" in the Azure DevOps plugin. The user can copy a profile and edit the copy. Each connection turns on an ordered list of profiles, and a source project can override that list, the same scope as the workflow-state mappings. No profile is on until the user turns one on.

## Considered options

- **Profiles built into Ajour.** Ajour can't know each tracker's item types, tags or states, and a new process would wait for an Ajour release.
- **Only profiles the user writes.** Every user would rebuild the same rules for well-known processes.
- **Plugin code that decides levels and With.** Rejected with views drawn by plugins: ADR 0007 keeps plugin code sandboxed, and Ajour must apply the rules without calling into a plugin on every row.
- **A profile per Ajour project.** Backlog connections aren't linked to Ajour projects; items reach a project one by one.

## Consequences

- A profile is a new manifest value, so both catalog lists and `parseSourceManifest` must accept it before a plugin ships one.
- When several profiles are on, each spec belongs to the first profile whose spec rule matches it; its items and subitems use that profile's rules. Items outside every spec have no With.
- A profile's state buckets drive Spec progress directly, and fill only the source states the user hasn't mapped in Settings › Workflow. They never change a mapping the user made.
- Agent accounts are a per-connection setting, not part of a profile: a plugin can't know an organization's bot users.
- A copied profile stays as the user left it when the plugin updates. Settings says the plugin's version changed and offers Compare and Reset.
- Blocking stays out of profiles. It comes from the tracker's own links through the backlog contract.
