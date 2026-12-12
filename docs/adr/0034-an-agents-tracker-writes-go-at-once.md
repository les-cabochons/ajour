# An agent's tracker writes go at once, without the Undo window

[ADR 0001](0001-connector-writes-after-undo-window.md) holds every write to a source until the Undo toast closes, so a misclick costs nothing. Agents now work through specs by moving items, changing who has them and posting comments through Ajour's MCP server ([#1058](https://github.com/les-cabochons/ajour/issues/1058)). They also read the tracker directly, and so do other agents. A write held for the Undo window leaves the tracker stale while they act on it. So a write that comes from an MCP tool is sent to the tracker at once, with no Undo. The user's own writes keep ADR 0001's window.

## Considered options

- **Keep the Undo window for agents.** An agent that reads the tracker right after its own write, or a second agent, sees the old state. Agents don't misclick, so the window protects nothing.
- **Write at once, with Undo as a reverse write.** Rejected for the reason ADR 0001 gives: the earlier state may be unreachable through the tracker's workflow rules.

## Consequences

- A tracker write from an MCP tool returns no `undoToken`, and the agent's `undo` tool covers only local changes. The result says where the change went, such as "Written to Azure DevOps".
- An agent's tracker write shows no Undo toast. It shows as the row's change and in the peek's Activity, marked "via Ajour MCP". The user reverses it with an ordinary change.
- On a connection whose changes are held for Sync review, an agent's write is held like the user's, and the tool result says the tracker is unchanged.
