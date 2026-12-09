# A scheduled run reads a desktop app from a capture of its window only

A scheduled task ([ADR 0030](0030-scheduled-tasks-the-window-fires-the-local-api-records-each-occurrence-once.md)) often needs what another app shows, most often today's meetings ([#1025](https://github.com/les-cabochons/ajour/issues/1025)). A calendar in a web page is read with the browser: the task's **Use the browser** gives its chat Playwright MCP, as a plugin's agent task has. A desktop app such as Outlook has no page to read. So a task can name a desktop app's window, and at each run main captures that window and the chat's first message carries the image.

**Read, never drive.** The agent gets a picture of the window and nothing else: no tool clicks, types in or reads the app, and Ajour itself only brings the window up. Driving a desktop app (UI Automation, AppleScript, simulated input) would let an agent act in the user's mail and calendar with no page to scope it, and would break with each version of the app.

**One window, never the screen.** Main finds the window by the words its title holds and, on Windows, by its program's name, and captures that window by its handle with `desktopCapturer`. Nothing else on the screen reaches the agent. Ajour's own window is never offered or captured.

**Main decides, from what it holds.** The window asks main to capture with the task's match; main finds, restores, starts and captures. Main starts an app only when the user picked it in main's own file dialog, kept in a list in the user data folder, so a page can't make main start a program it names. A minimised window is restored on Windows by a fixed PowerShell script run with `execFile`, no shell, the match passed in environment variables rather than in the script. The chat's browser comes from the task as the local API saved it, read in the step that admits the turn, never from the window's request.

**A run that can't capture doesn't start.** A locked screen, a window that isn't there 20 seconds after starting its app, or an app that won't start ends the run `failed` with why, and starts no chat: an agent told to read a screenshot it doesn't have would guess.

**Each run says how it ended.** A run ends done, failed or stopped with a notice ([#1026](https://github.com/les-cabochons/ajour/issues/1026)): a toast with Open chat while the window shows, a system notification while it is hidden. One notice at a time: the next replaces it.

## Considered options

- **Drive the app through accessibility or automation APIs.** Rejected: see above, and every platform needs its own.
- **Capture the screen and let the agent find the app.** Rejected: it would send whatever else is open.
- **Read Outlook through Microsoft Graph.** Out of scope here: it needs a sign-in Ajour doesn't have, and a calendar plugin covers it.
- **Start any app path the task holds.** Rejected: a task's record can be written through MCP, and a path there would let a client start any program.

## Consequences

- Only the desktop app reads a desktop app; the web build hides the switch.
- An agent's `create_scheduled_task` ([#1023](https://github.com/les-cabochons/ajour/issues/1023)) can turn on Use the browser but never set a capture: the window a run reads is the user's choice in Settings, so a client can't make Ajour screenshot a window the user didn't name. `list_scheduled_tasks` shows the window and app words a task matches, never the app it starts.
- The capture lives in the chat's first turn only. It never goes into a wide event, a log or diagnostics ([ADR 0011](0011-wide-events-hold-no-content.md)); `window_capture.capture` records the reason and the image's size.
- A restored window stays restored, and a started app stays open.
- A screenshot shows only what the window shows: a calendar scrolled to another day gives the agent that day, and the starter's prompt tells it to add nothing then.
