# Settle and snooze

Your sidebar lists the items on your plate. Settle and snooze take items off it, for different reasons:

- **Settle** when there is nothing left for you to do, for now or for good. For example, you sent a pull request and wait for review.
- **Snooze** when you will come back to it later, at a time you know.

When you settle or snooze the item whose page is open, Ajour opens the next item in your sidebar, so you can go on down your plate. With no item after it, the one before it opens, and with none left, the Backlog page. **Undo** puts the item back and leaves you where you are. Settling or snoozing from the sidebar or the Backlog page doesn't change the page you're on.

## Settle an item

Press **Settle** on the item, or focus it and press <kbd>E</kbd>.

- A **manual** item is archived.
- A **synced** item becomes **settled**. It leaves your plate but stays in the backlog, in the sidebar's **Settled** section and on the Backlog page's **Settled** shelf.

Settling a synced item can also write a change to its source, such as moving the Azure DevOps work item to `Resolved` or lowering its priority. By default, **Settle** on a synced item opens the settle dialog so you can choose. Leave a field as it is to write nothing for it.

<Shot name="backlog-settle" alt="The settle dialog with a state and a priority" />

If you pick a done state, the button reads **Archive**, and the item is archived instead of settled.

If the item's plugin can assign items, the dialog also has an **Assignee** field, which starts on whoever has the item. Pick someone else to hand it over, or **Unassigned** to put it back in the team's pool. Type a name to search everyone the item can be assigned to. Subitems you settle with it keep their assignees.

If a process profile is on for the item and says it is with you, settling can also hand it back to the agent. The dialog shows **Hand back to the agent**, on by default. Hover it to see what Ajour writes, such as "Adds ready-for-agent and removes ready-for-human". The state and assignee you pick win over the profile's. When Ajour can't hand the item back, such as a plugin that can't write labels, the dialog says **Not handed back** with the reason. The item is still settled, and the Undo toast says why too. The hand-back is written with the settle, after the Undo toast. If GitHub or Azure DevOps refuses it then, such as a label the repository doesn't have, the whole settle fails and the item reopens with the reason: settle again with **Hand back to the agent** off.

If the item has [comments](/backlog/comments), the dialog also has a **Comment** field, such as "Waiting on the client's answer". Write it in Markdown, and type **@** to mention someone. <kbd>⌘</kbd> <kbd>Enter</kbd> settles. Ajour posts the comment after the change, and it joins the item's comments.

::: info Writes wait for the Undo toast
Ajour does not write to Azure DevOps or Jira right away. It sends the change, then the comment, when the Undo toast closes, after 8 seconds. If you press **Undo**, nothing is written, and the comment waits as a draft on the item's page. If you quit Ajour first, it sends them at the next launch.

A priority you change outside Settle waits for its Undo toast the same way.

If the write fails, Ajour restores the item. If the write or the comment fails, Ajour keeps the comment as a draft on the item and shows an error that stays until you dismiss it.
:::

### Settle rules

To skip the dialog, set a settle rule per source project in **Settings › Backlog › Settle rules**:

- **Ask**, the default, opens the settle dialog every time.
- **Apply** settles at once with a fixed state, a fixed priority, or both. Press <kbd>Shift</kbd> <kbd>E</kbd>, or hold <kbd>Shift</kbd> and press **Settle**, to open the dialog anyway.

Run a backlog sync before you set rules. The source projects appear after the first sync.

### Unsettle

A settled item comes back to your plate on its own when a sync shows a state, priority or assignee other than the ones it had when you settled it. An item you handed to someone else usually leaves your backlog instead, at the next sync, when your connection imports only the items assigned to you. Its page then says **Changed in the source since you settled it**.

It also comes back when someone else comments on it after you settled it, if it has [comments](/backlog/comments). Its page then names them, such as **Ana Silva commented since you settled it**. Your own comments don't bring it back.

To bring it back yourself, press **Unsettle**.

## Snooze an item

Press **Snooze** on the item, or focus it and press <kbd>B</kbd>. Pick when it returns:

<Shot name="backlog-snooze" alt="The Snooze until dialog" />

- **In an hour** or **In 3 hours**.
- **This afternoon**, at 13:00, before noon only.
- **Tomorrow**, at 9:00.
- **Next week**, on Monday at 9:00.
- Any date and time.

A snoozed item moves to the sidebar's **Snoozed** section, with its return time. When the time comes, it returns to your plate with a dot until you open it. Press **Unsnooze** to bring it back early.

Turn on **Settings › General › Changes end a snooze early** to also bring a synced item back when its state or priority changes in the source.

Snoozing never writes to the source tool.
