# An agent task's run is a chat Ajour starts

This amends [ADR 0021](0021-decks-agent-tasks-dont-require-mcp-to-be-on.md) and [ADR 0025](0025-timesheet-chats-are-conversations-with-the-users-tools.md) for a plugin's agent task, such as Enter in Workday. Everything else there stands. Spec [#1013](https://github.com/les-cabochons/ajour/issues/1013), tracer [#1015](https://github.com/les-cabochons/ajour/issues/1015).

A plugin task's run used to be a one-shot CLI process beside the agent panel's chats: the user could watch its card but not talk to it, and once it ended nothing but the card's summary was left. We decided:

- **A run is the first turn of a task chat.** Starting a task starts a timesheet chat that Ajour opens, keyed by the chat's id as any chat is (`timesheet:<chat>`). The window names the chat in the start (`PluginTaskRunRequest.chat`), and the run's turn is a `timesheet.chat` turn whose message is the task's filled prompt. Its `agent-turn` events stream the run into the chat as a reply, and the chat lists with the others. The run still has its agent session and its card, which shows at the top of its chat.
- **The task chat has the user's tools, the session tools and the browser.** Its client is a timesheet chat's (`StoredMcpClient.timesheetChat`) with the run's ID (`run`), which adds `begin_session`, `update_session`, `end_session`, `ask` and `wait_for_answer` for the run's session. The tools a task declares no longer narrow it: the user asks the chat for other things too, and a narrower list made those fail. Since a plugin's prompt starts it and it has the browser, it still never gets the local log tools, nor the scheduled task writes (`create_scheduled_task`, `delete_scheduled_task`), which a plugin's task may never declare (#1023): a prompt it planted would later run with every tool. Its conversation gets the browser a run had, Ajour's Chrome window or the user's own (ADR 0032), and keeps it while it stays open.
- **Starting a task turns MCP on.** The chat's client reaches the user's data with MCP off, as ADR 0025 says, but the user wants agent tasks to work with MCP on, so the start turns it on and its answer says so (`mcpTurnedOn`). The chat shows a note: "Turned on MCP so Enter in Workday can reach your timesheet. Turn it off in Settings › MCP."
- **The task chat's conversation is pinned while its run goes.** Ajour still holds one conversation at a time, but a task chat's stays beside it until its run ends: another chat's turn, or Deck's, waits for the run (`waitingFor: "agent-run"`) instead of closing it. A run started while another turn runs waits for that turn. When the run ends, the task chat's conversation stays open for what the user says next, unless another conversation took the agent, which closes it as `replaced`.
- **A quiet turn is not a stalled one.** The run's agent can wait minutes for the user's answer (`wait_for_answer`), so the turn's own output stall is off for it. The runner ends it instead: after its session stalled for 10 minutes, as failed, and 2 minutes after the agent ended its session, as done. While the turn waits for the slot, the session holds its deadline, as it does while a question waits, so a run queued behind a long turn doesn't stall before its agent starts.
- **The conversation keeps the timesheet chat's key.** The spec named it `task:<chat>`; a task chat is a timesheet chat, so it stays `timesheet:<chat>`, and a message the user sends in it later goes to the same conversation.
- **Stop on the card and Stop in the chat stop the same turn.** Either ends the run as cancelled.

## Considered options

- **Keep the one-shot run and show its output in the chat.** Rejected. The user could still not answer it, and the run would need its own process rules beside the conversations'.
- **Keep the declared tools as the task chat's limit.** Rejected. The chat is where the user follows up ("now do last week too"), and a call outside the list would fail there. The task's prompt runs in the user's own agent, so the list never bounded what that agent could do with its browser and files.
- **Let a new chat close a running task's conversation, as it closes any other.** Rejected. The run would stop mid-task because the user opened another chat.

## Consequences

- A task chat's run is kept by the agent's CLI in the user's profile, as any chat's conversation is (ADR 0021), so it can be continued: Claude Code and Codex no longer run a task with `--no-session-persistence` or `--ephemeral`. Your data says so.
- The Access section of a plugin with agent tasks says each task "Runs as a chat in the agent panel, with the Ajour tools a chat has." instead of listing its declared tools.
- `agent.run` names the run's turn and conversation (`turn_id`, `conversation_id`) and no longer has an exit code: the conversation's `agent.turn` and `agent.conversation` events carry the process. A launch step is `read_prompt`, `create_client`, `begin_session` or `start_turn`, and cleanup ends the session only; the conversation revokes the client when it closes.
- Continuing a task chat after its conversation closed (#1016) and steering a run while it works (#1017) build on this.
