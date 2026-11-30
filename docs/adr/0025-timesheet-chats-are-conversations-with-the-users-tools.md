# Timesheet chats are conversations with the user's tools, and run with MCP off

This amends [ADR 0004](0004-mcp-sends-local-data-to-the-clients-model.md) and [ADR 0021](0021-decks-agent-tasks-dont-require-mcp-to-be-on.md) for the agent panel's timesheet chat only. Everything else there stands.

The agent panel becomes a chat about the user's timesheet: the user writes to the coding agent they picked in Settings › Agents, and the agent answers from Ajour's tools and makes the changes the user asks for, such as renaming many entries' notes or moving entries to another task. We decided:

- **Each chat is its own agent conversation**, keyed by the chat's id, which the window makes up (`timesheet:<chat>`). A message is a `timesheet.chat` core task, a turn of that conversation, and it shares Deck's conversations: Ajour still holds one conversation at a time, so a chat's turn closes an open pull request conversation and a Deck turn closes an open chat, each as `replaced`. The provider's conversation ID is remembered for both, so going back resumes either. Only a pull request's conversation has a head to rebind, and only it closes when a repository's consent is revoked.
- **Its client has the user's tools, without the session tools.** The conversation's own client (`StoredMcpClient.timesheetChat`) lists every read and write data tool, `submit_week` and `undo` included, and the local log tools: what a client the user creates in Settings › MCP has. It has no `begin_session`, `update_session`, `end_session`, `ask` or `wait_for_answer`: a turn has no agent session, the chat itself shows what the agent is doing, and the user answers in the chat. A call to one is refused with a sentence that says so (`outside_chat`), not filed in a session as a plugin task's undeclared tool is.
- **It runs with MCP off.** While MCP is off, `/mcp/ajour` answers a timesheet chat's client as it answers a pull request conversation's, and refuses everyone else as before. Its data tool calls reach the window over the bridge stream that needs no MCP, each with the turn it is part of (`BridgeToolCall.turn`), so the window shows the write in that chat; turning MCP off doesn't fail them. A call that comes while none of the chat's turns runs, between turns or after Stop, is refused (`chat_turn_ended`) and never reaches the window.
- **Writes apply at once, one action with one Undo.** The agent changes several entries with one `edit_entries` call, all or nothing, as `delete_entries` deletes them, and the window shows each write in the chat with its Undo. Nothing is proposed for the user to apply first.

## Considered options

- **Require MCP to be on for the chat.** Rejected. MCP on means every client the user creates reaches the whole timesheet. The user who only wants to ask the agent panel about their week would have to open the endpoint to every other agent on the machine too. The chat's client is Ajour's own, created for the chat the user started and revoked when it closes, so it opens nothing else.
- **Give the chat only the reads and a few writes.** Rejected. The chat is the place to ask for whatever the timesheet allows, and the user already gave those tools to any agent client they create. A smaller list would only send the user to a separate client for the rest.
- **Give the chat an agent session**, so its questions and progress show as a session's. Rejected. A chat turn already streams its text and its writes, and Stop ends it. A session would show the same work twice in the panel, with a deadline that means nothing to a chat.
- **Propose bulk writes for the user to apply.** Rejected. The user asked for the change in their message; one Undo for the whole action takes it back as easily as a second click would confirm it.
- **One conversation for every chat.** Rejected. Separate chats would share a history the user can't see, and a new chat would carry the last one's assumptions.

## Consequences

- With MCP off, sending a chat message is the user's opt-in to sending their timesheet to the agent's provider, for that chat, to the agent Settings › Agents names. Settings › MCP keeps describing the clients the user creates.
- The chat's turns need no Deck consent: they send no repository. Picking no agent, or one that isn't installed, refuses the message with Settings › Agents' sentences.
- The conversation's client is created when its first process starts and revoked when it closes, as a pull request conversation's is, and one a crash left is revoked when the API next loads its state. A stored client whose chat binding can't be read, or that names a pull request too, is dropped rather than kept with every tool.
- The CLI keeps the chat's provider conversation in the user's profile, as ADR 0021 says of Deck's.
- Wide events name the task `timesheet.chat`, never the user's words, the answer or the entries.
