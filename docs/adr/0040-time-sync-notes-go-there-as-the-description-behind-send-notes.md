# Time sync notes go there as the description, behind Send notes

Amends [ADR 0018](0018-time-entries-sync-both-ways-through-a-time-sync-plugin.md)'s "Notes never leave Ajour" (spec [#1098](https://github.com/les-cabochons/ajour/issues/1098), [#1101](https://github.com/les-cabochons/ajour/issues/1101)).

A user who keeps a live copy of their time in another system, such as ChronOps, saw there the project, task and hours of each entry but no description, so they typed it twice, and a description written there never came back. ADR 0018 kept notes in Ajour because a note can be private. It still can: notes go only where the user says so.

**The contract.** The `timeSync` capability takes one option, `notes: true`, and still refuses any other. An entry's values and a remote entry gain an optional `note`, trimmed, at most 4,000 characters. Ajour sends it only to a connection whose plugin declares notes and whose Send notes switch is on. An empty note means the entry has none, so the plugin clears the description. A missing one means Ajour doesn't say, so the plugin keeps the description it holds. A plugin that declares notes answers the description as `note` on every entry, and Ajour reads it only while Send notes is on.

**The switch.** Send notes is a connection field Ajour owns, as Allow lossy conversion is: a checkbox, off by default, shown only for a plugin that declares notes and only while Time entries is on. A plugin cannot declare or preset it, and it never reaches the plugin's config.

**The rules.** A note is one more value: when one side changed it, that side wins, and when both did, the later change wins. The synced copies hold a note only while Send notes is on. Turning it on, a copy without a note agrees on none: an entry with a note sends it, and an entry without one sends no note, so the plugin keeps the description, which the round's listing then takes as the note. Turning it off drops the notes from the copies and sends nothing, so every description there stays.

## Considered options

- **Keep notes in Ajour.** Rejected. Users type the description twice, or their lead sees bare hours.
- **Send notes whenever the plugin declares them.** Rejected. A note can be private, and the user should decide per connection, as they do for Time entries itself.
- **Send an empty note on the first round with the switch on.** Rejected. It would wipe descriptions written there for every entry without a note in Ajour.

## Consequences

- An Ajour older than this one refuses the `notes` option, because the capability's schema is strict: it fails the plugin's install and hides an installed copy, and the catalog can't say it needs a newer Ajour. A plugin that declares notes is released after the Ajour that reads them.
- The plugin SDK goes to 0.5.0. The example planner declares notes and stores them, for Ajour's tests.
- Commits are unchanged: the timesheet tool still gets what it got.
