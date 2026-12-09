# Ajour owns its Chrome window

With **Ajour's Chrome window**, Settings › Agents' default browser mode, an agent reads web pages in a Chrome that has Ajour's own profile folder, so the user's sign-ins to their web mail and calendar stay there for later runs. Until [#1048](https://github.com/les-cabochons/ajour/issues/1048) each agent CLI started its own Playwright MCP over stdio, and that process launched Chrome on the profile. Three things followed:

- **The window closed after each answer.** Codex runs a process per turn, so Chrome closed when the turn ended. A sign-in the agent asked for was cut off once its answer came, and a page it left was gone at the next turn.
- **Two agents fought over the profile.** Chrome opens a profile folder once. A plugin's agent task that started while a scheduled chat was warm had to close that chat first (`releaseBrowserProfile`), and lost what the chat had open.
- **The user couldn't open the window to sign in.** Only an agent could start it.

So Ajour, not the CLI, owns the browser in this mode.

**One Chrome, in the local API's process.** `AjourChrome` (`apps/api/src/agent-runner/ajour-chrome.ts`) launches Chrome with Playwright's persistent context on `agent-browser-profile` in the data folder: headed, the window's own size, Google Chrome's channel. Plugin runs, scheduled chats, timesheet chats and Settings' **Open Ajour's Chrome** share it, and a second start waits for the first, so the profile is never opened twice. It launches at the first browser tool call, or from Settings.

**Playwright MCP behind `/mcp/browser`, with the client's token.** `BrowserMcp` (`apps/api/src/browser-mcp.ts`) runs the bundled `@playwright/mcp` in process with `createConnection`, given a function that returns Ajour's Chrome, over the MCP SDK's Streamable HTTP transport. The CLI gets an HTTP MCP server named `playwright` at `http://127.0.0.1:<port>/mcp/browser` that sends its run's or chat's client token as a bearer, from `AJOUR_MCP_TOKEN`, the variable that already carries it to `/mcp/ajour`: Claude Code's `headers`, Codex's `bearer_token_env_var`, OpenCode's `{env:AJOUR_MCP_TOKEN}`. The token is never in a file or an argument. A request is served only when:

- it has no `Origin` header, so no web page can reach it (`browser_origin`);
- its token names a client that isn't revoked (`token_missing`, `token_unknown`, `token_revoked`), checked as on `/mcp/ajour`;
- Ajour allowed that client the browser (`browser_not_allowed`): a plugin run's client, or a conversation's, created while the mode is Ajour's Chrome window. A client the user created in Settings › MCP never is. Ajour withdraws it when the run ends or the conversation closes, before it revokes the client;
- its session, after the first request, is one this client opened (`unknown_session`).

Nothing else on the computer can drive the signed-in browser. There is no `--remote-debugging-port`: Playwright drives Chrome over a pipe (`--remote-debugging-pipe`) that only the local API's process holds.

**One driver at a time: the agent slot.** Ajour has one agent slot (`turn-slot.ts`): a plugin run holds it for the whole run, a chat's turn while it runs. A tool call runs only while its client holds the slot (`AgentRunner.drivesBrowser`); another is answered with a JSON-RPC error, "Another agent task or chat holds the browser now. Try again once it ended." (`not_driving`). A warm chat between turns, whose CLI still has its session open, can't click in the page a plugin run is using. Listing tools and opening a session need no slot, since a warm CLI does both when it starts. Settings' button never drives: it only brings the window in front, or opens a blank page when Chrome has none.

**A session per CLI process, the pages stay.** Each CLI process opens its own MCP session, and an initialize from a client closes that client's older sessions. With a context function, Playwright MCP never closes the context or its pages when a session ends, and a new session picks up the pages already open. Playwright MCP makes the first page the context lists its current tab, so each session gets a view of the context (`AjourChrome.session`) that lists its owner's last page first: a timesheet chat's, by its conversation key, which outlives the conversation, or a plugin run's, freed when the run ends. The page a session opens or selects (`browser_tabs`) becomes its owner's. An owner with no page gets one that is no one's, such as the blank page Chrome starts with, or a new tab, never another owner's page nor the one the user opened from Settings. So the next answer continues on the page the last one left, on every CLI and after a chat was reopened, even when a plugin run used the browser meanwhile. Each session gets its own work folder (`ajour-browser-*` in the system's temp folder, with the owning process's ID in `ajour.pid`), handed to Playwright MCP as the client's root, so its snapshots never land in the CLI's working folder. A folder is removed when its session closes, and a folder whose process is gone is removed when the local API starts.

**Lifecycle.** Chrome stays open between answers and between runs, and closes:

- **when Ajour quits:** `stopAppApiServer` stops the runner, closes the sessions, then closes Chrome (`shutdown`). A request that comes meanwhile is answered 503 (`browser_unavailable`), and a launch under way closes Chrome as soon as it's up;
- **when the user closes it** (`browser_closed`): the next tool call launches it again;
- **after 15 minutes idle** (`AJOUR_CHROME_IDLE_MS`, `idle`): no client is allowed the browser, which a warm conversation still is, and the page Settings opened or showed has been closed. A window the user opened stays as long as they keep it. 15 minutes leaves time for a sign-in the agent asked for and the user's reply, and keeps a forgotten window from holding the profile all day.

**Wide events hold lifecycle facts only** ([ADR 0011](0011-wide-events-hold-no-content.md)): `agent.browser` from launch to close, with who launched it, how long it took, why it closed and counts; `browser_mcp.request` for each request, with the method, the client, and the tool's name only when it is one of Playwright's own `browser_*` tools; `browser_mcp.sweep` for the start's sweep of session folders; `agent_browser.open` for the button. Never a URL, a page title or anything a page shows. `docs/logging-strategy.md` lists the fields and reasons.

**My Chrome is unchanged.** In that mode the CLI still starts Playwright MCP's CLI over stdio with `--extension`, run by Ajour's own binary with `ELECTRON_RUN_AS_NODE=1`, and drives the user's own Chrome through the Playwright extension. It has no Settings button.

## Considered options

- **Keep a stdio Playwright MCP per CLI, on the shared profile.** Rejected: it is what closed the window after each answer and made two agents fight over the profile.
- **Start Chrome with `--remote-debugging-port` and give each CLI `--cdp-endpoint`.** Rejected: any process of any user on the computer could connect to the port and drive a browser that is signed in to the user's mail, with no token.
- **Run Playwright MCP's own HTTP server (`--port`) as a child process.** Rejected: it has no authentication, so it is the same open local endpoint, and Ajour would still need a process to manage and a way to tell which agent drives.
- **Share one Chrome across processes with Playwright's `launchServer`.** Rejected: its WebSocket endpoint is guarded only by a random path, which leaks into every CLI's config, and the CLIs would still each need a Playwright MCP process.
- **Close a warm chat's browser when a plugin run starts (`releaseBrowserProfile`).** Replaced: the run and the chat now share the window, and the agent slot keeps them from driving it at once.

## Consequences

- Ajour's Chrome window no longer needs Electron's `runAsNode` fuse. My Chrome still does, so #415 stays open for it.
- In the desktop app Chrome is a child of Electron's main process, where the local API runs. Playwright's `playwright-core` launches it from there; `prepare-internal-api.cjs` already copies the version `@playwright/mcp` pins.
- **Proven on Windows** (`apps/api/src/agent-runner/ajour-chrome-real.test.ts`, opt-in with `AJOUR_REAL_CHROME=1`): after Ajour's shutdown, after its process exits without one, and after it is killed outright, no Chrome process for the profile is left, the browser or any process under it. A hard kill runs no exit handler, but Chrome quits when its debugging pipe closes with the process that held it. Playwright runs in the local API's process, so there is no separate Playwright process to leave behind.
- **Unproven on macOS and Linux.** The same pipe should end Chrome when Ajour's process ends, and Ajour's quit closes it the same way, but nobody has watched the processes there. Chrome's macOS helper processes and the app staying in the Dock after its last window are the things to check.
- **Unproven with a real sign-in.** The tests use a fake Chrome or a blank page. Whether a site's sign-in survives in the profile across runs, and whether Windows lets `bringToFront` raise the window over the user's work rather than flash it in the taskbar, needs a person.
- A Chrome left open by an Ajour that crashed in a way that kept the pipe open would hold the profile, and the next launch fails with "Ajour couldn't start Chrome. If Chrome is open with Ajour's profile from an earlier run, close it and try again."
- An agent that tries the browser while another holds the slot gets an error it can read and retry, instead of a window that changes under it.
