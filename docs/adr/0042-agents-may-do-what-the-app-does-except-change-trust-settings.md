# Agents may do what the app does, except change trust settings

This amends [ADR 0004](0004-mcp-sends-local-data-to-the-clients-model.md) and [ADR 0025](0025-timesheet-chats-are-conversations-with-the-users-tools.md). Everything else there stands.

The agent panel's chat answered "I can't do that from this chat" to "recommit these entries" and to "run my calendar scan now": no tool marked entries as not committed, and none ran a scheduled task. A map of the app's actions (spec [#1161](https://github.com/les-cabochons/ajour/issues/1161)) found 185 of them, and tools for 38. Projects, tasks, preferences, Sync review and hand-offs had none. We decided:

- **Every action the user takes in the app has a tool, or a written reason it has none.** A new tool follows the existing ones: one tool per action, with its own input schema, run in the window through the same store action as the UI, with the same refusals. It returns an `undoToken` whenever its change stays in Ajour, also where the UI offers no Undo, such as creating a project. A change the local API keeps returns no `undoToken`, because the agent's `undo` takes the window's tokens only: a scheduled task created, edited or removed in the chat has its Undo on the chat's line, a dismissed staged item has the app's Undo toast, and an outside client's change to a scheduled task has none, as its create and delete had none before.
- **Trust settings stay manual, for every agent.** No tool changes who may use Ajour's MCP server (Settings › MCP), what agents may do on a connection or its secrets, plugins (installing, updating, removing, their sources, unsigned plugins, process and command approvals), Settings › Agents (the agent, its browser, its model, the instructions Ajour writes for it), Deck's consents and clones, review bots and the review policy, or the vault. Neither does any tool install code: Update and restart, the update track, the `ajour` command, development plugin folders. A comment someone else wrote, which an agent reads, could otherwise widen what agents may do.
- **The MCP clients the user adds get the same tools as the chat.** A plugin's agent task may declare the data tools (entries, weeks, projects, tasks, backlog, comments). It never declares the app control tools (scheduled task runs and edits, preferences, Sync review, hand-offs), as [ADR 0030](0030-scheduled-tasks-the-window-fires-the-local-api-records-each-occurrence-once.md) keeps `create_scheduled_task` from it: a plugin's task could otherwise plant or run a lasting prompt.
- **An action with no Undo that acts outside Ajour waits for an Allow card** in the chat ([#1040](https://github.com/les-cabochons/ajour/issues/1040)), in every permission mode, such as starting a hand-off or deleting a worktree. Its tool doesn't ship before that card. Outside clients see it with `destructiveHint: true` and decide with their own mode.
- **A test keeps the chat level with the menus.** Every action id in `apps/web/src/domain/actions/object-actions.ts` maps to the tools that do it, to the open ticket that adds its tool, or to why no agent does it (`apps/web/src/features/agents/agent-action-parity.test.ts`). A new menu action with none of them fails it.

## Considered options

- **One generic `run_action` tool** that runs any menu action by its id. Rejected. Menu actions that open a dialog take different inputs, which one tool would hide from the agent, and the window could no longer check each input against its own schema.
- **Read-only MCP clients, with writes only in the chat.** Rejected. The user who adds a client in Settings › MCP chose to give it their data; a smaller list would send them to the chat for the rest, as ADR 0025 says of a smaller chat.
- **Let the chat change trust settings, since the user is the one asking.** Rejected. The chat reads entry notes, item descriptions and comments other people wrote. One that tells the agent to turn on a connection's writes, or to approve a plugin's command, would act with the user's own authority.

## Consequences

- The chat's prompt calls it the user's assistant inside Ajour, not a timesheet assistant, and names the trust settings it leaves to the user.
- Each new tool lists for the chat and for a client the user added, and for a plugin's task only when it is a data tool the task declares. A data tool a plugin declares is a new manifest value: a plugin release that uses one first parses its real `ajour.json` entry with `parseSourceManifest`.
- The new tools' names and descriptions name no product. They say "the external timesheet", never a plugin's name.
