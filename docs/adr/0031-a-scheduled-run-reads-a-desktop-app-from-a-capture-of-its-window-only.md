# A scheduled run reads a desktop app from a capture of its window only

A scheduled task ([ADR 0030](0030-scheduled-tasks-the-window-fires-the-local-api-records-each-occurrence-once.md)) often needs what another app shows, most often today's meetings ([#1025](https://github.com/les-cabochons/ajour/issues/1025)). A calendar in a web page is read with the browser: the task's **Use the browser** gives its chat Playwright MCP, as a plugin's agent task has. A desktop app such as Outlook has no page to read. So a task can name a desktop app's window, and at each run main captures that window and the chat's first message carries the image.

**Read, never drive.** The agent gets a picture of the window and nothing else: no tool clicks, types in or reads the app, and Ajour itself only brings the window up. Driving a desktop app (UI Automation, AppleScript, simulated input) would let an agent act in the user's mail and calendar with no page to scope it, and would break with each version of the app.

**One window, never the screen.** Main finds the window by the words its title holds and captures that window by its handle with `desktopCapturer`. Nothing else on the screen reaches the agent. Ajour's own windows and processes are never offered or captured. A window whose title holds the words, and the app's name when set, comes first. With none, main takes the named app's window: Outlook on its mail still answers a task that reads its calendar, and the starter's prompt has the agent add nothing then. How the app is known differs:

- **Windows** names each window's program: a fixed PowerShell script matches the app's name against the program or the title, and falls back to the program's main window.
- **macOS** gives `desktopCapturer`'s window names only: a window's title, or its app's name when it has no title. So when a task names an app, main asks the system who owns each window (a fixed JavaScript for Automation script run with `osascript` through `execFile`, no shell, and none of the task's words in it: it lists each window's number and its owner's name, which needs no permission). A window counts only when its number, the one in the source's id, has an owner whose name holds the app's name; among those, a window whose title holds the words comes before the app's other windows. This is checked again on the sources of the final capture. When the owners can't be read, the run fails ("Couldn't tell which windows are Outlook's, so Ajour read nothing"); a window with no known owner is never read. Thunderbird's "Calendar" is never sent for an Outlook task, also when Outlook is closed: the run then starts the app the user picked, or fails as not found.
- **Linux** has neither an owner for a window nor a lock screen Electron can see, so a desktop app isn't read there: main refuses with "Reading a desktop app isn't available on this system", and the desktop bridge has no capture, which hides the switch.

**Main decides, from what it holds.** The window asks main to capture with the task's match; main finds, restores, starts and captures. Main starts or opens an app only by a path the user picked in main's own file dialog, kept in a list in the user data folder, on every system, so a page, a task written over MCP or a typed app name can't make main start a program. It never opens an app by its name.

- **Windows.** A minimised window is restored by the fixed PowerShell script, run with `execFile`, no shell, the match and Ajour's own process ids passed in environment variables rather than in the script. A started app's window is awaited by polling `desktopCapturer` once a second, and the script runs once more to restore it, so the wait stays within 20 seconds.
- **macOS.** `desktopCapturer` lists no minimised window. When the task has its app to start, main opens that path, which brings the app forward and its window back, and polls for it as for a started app. Without one, the run fails as "Couldn't find Outlook's window. If it's minimised, set Start it with so Ajour can bring it back".
- **Linux.** Not supported, see above.

**What a run reads is the task's as its claim read it.** The window captures right before the try to start the chat that the agent is free for, so the agent reads the window as it is when its turn starts. While the agent is busy a try captures nothing: bringing the app's window up every 30 seconds would pull it in front of the user's work for up to half an hour. The window asks the local API whether the agent is free (`free` on `GET /api/agent-chats/:chat/turn`), and the admission still decides: a start that finds the agent busy again after the capture waits, and the next try captures again. A run whose task reads another window or app since its claim stops as changed: the window checks the task the local API lists before it captures, and the start names the capture it used, which the local API compares with the task's record in the step that admits the turn, as it does the prompt.

**The browser is the record's, at each turn.** The chat's browser comes from the task as the local API saved it, read in the step that admits the turn, never from the window's request. A turn the user adds to a scheduled run's chat reads the task's record again: it has the browser only while the task still has Use the browser on, and none once the task is removed. Which task started a chat is kept in memory, so after Ajour restarts, its later turns have no browser.

**A capture never goes out on a guess about the lock.** The lock is checked before the search, after the window settles, and again after the last `desktopCapturer` call, so a screen that locks during it discards the image: the run fails as "Your screen was locked". A system that can't say whether the screen is locked (Windows or macOS where the query fails or answers unknown) fails the run too ("Couldn't tell whether your screen is locked, so Ajour read nothing").

**A run that can't capture doesn't start.** A locked screen, a window that isn't there 20 seconds after starting its app, or an app that won't start ends the run `failed` with why, and starts no chat: an agent told to read a screenshot it doesn't have would guess.

**Each run says how it ended.** A run ends done, failed or stopped with a notice ([#1026](https://github.com/les-cabochons/ajour/issues/1026)): a toast with Open chat while the window shows, a system notification while it is hidden. One notice at a time: the next closes it and shows its own. A run stopped before its chat started, as one turned off while it waited, has no notice; a failure always has one.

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
