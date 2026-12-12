# A chat's permission mode gates Ajour's own tools; outside clients use their own

This amends [ADR 0025](0025-timesheet-chats-are-conversations-with-the-users-tools.md), whose chats have the user's tools in full, for a chat in Read only or Ask. Everything else there stands. Spec [#1037](https://github.com/les-cabochons/ajour/issues/1037), tickets [#1038](https://github.com/les-cabochons/ajour/issues/1038), [#1039](https://github.com/les-cabochons/ajour/issues/1039) and [#1040](https://github.com/les-cabochons/ajour/issues/1040).

Every write a chat makes has Undo, and a task it starts has Stop, so a chat could run all of them at once. A user who wants to read a change before it happens had no way to say so, while T3 Code, Claude Code and Codex each have a permission mode. Once agents can start a plugin's task, which acts on a website in the user's name (#1038), that matters more. We decided:

- **A chat has a permission mode: Read only, Ask or Full access** (`chatPermissionSchema`). It belongs to the chat: the window keeps it on the stored chat and sends it with each `timesheet.chat` turn, and the turn keeps it. A new chat takes the default from Settings › Agents (`agentRunnerSettingsSchema.permission`), which is Full access, the old behavior. A chat kept from before modes is Full access. A task chat takes the mode of the chat that started it, and the default when a click or an outside client started it. A scheduled run's chat is Full access: no one is there to answer, and the prompt is the user's own.
- **Ajour's MCP server applies it, not the CLI.** A chat's call names its client, whose running turn gives the mode (`chatTurnOf`). In Read only, a write or `start_agent_task` is refused before it reaches the window or the runner: "This chat is read only. Switch it to Ask or Full access in the composer to make changes." In Ask, the call waits in the API for the user's Allow or Deny. Every Ajour tool stays pre-approved in the CLIs (`--allowedTools mcp__ajour`, Codex's approvals, OpenCode's `ajour_*: allow`), so no CLI flag changes per mode.
- **Never gated:** reads, the session tools of a task chat, Undo on a receipt, and the browser a run drives. The browser is Ajour's run, which the user started and can stop.
- **Outside clients keep their own modes.** A client the user added in Settings › MCP gets no prompt from Ajour. Every Ajour tool carries MCP hints instead (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so T3 Code in Full access runs a write at once and a stricter mode asks there first.

## Considered options

- **An Auto mode beside Full access.** Rejected for now. Everything a chat does has Undo or Stop, so it would act as Full access does. It comes back when Ajour has an action without either.
- **Map the mode onto each CLI's own permission flags.** Rejected. Ajour's tools reach the CLI through one MCP server for all three CLIs, and each CLI names and scopes approvals differently. The MCP server sees every call with its turn, so one gate there covers them all and says why in Ajour's words.
- **Prompt outside clients from Ajour too.** Rejected. The user already chose how that client asks, and a second prompt in another window would be one too many.
- **Per-tool rules, such as "always allow add_entries".** Out of scope for v1.

## Consequences

- `agent_tool.call` refuses a Read only chat's write as `chat_read_only`, and an Ask chat's as `user_denied`, `approval_expired` or `chat_turn_ended` (withdrawn by Stop).
- **Ask holds the call in the local API** (`ToolApprovals`), before the window claims it or the runner starts a task. The card is an `approval` event of the call's turn on the window's event stream, and `approval-settled` says how it ended; the answer is `POST /api/agent-turns/:turnId/approvals/:approvalId` (`agent_turn.approval`). A call waits at most as long as `wait_for_answer`, so it ends inside every CLI's tool timeout, and an Allow re-checks that the chat's turn is still the one that asked.
- **The card's event carries the call's input, not a summary.** The window writes the question from it with what it knows (`domain/agents/tool-approval.ts`), so the card names projects, entries and work items as the timesheet does, which the API can't. The window writes it once, when the card comes, and keeps it with the chat.
- **A start that can't happen is refused before its card**, with its reason: an unknown task, one already running, or what blocks it. The user is never asked for a start that would fail.
- **"Undo" that is never gated is the user's Undo on a receipt.** The agent's own `undo` tool is a write like any other: Read only refuses it and Ask asks first.
- `AgentRun.permission` says the mode a task chat started in, which the window keeps on the chat.
