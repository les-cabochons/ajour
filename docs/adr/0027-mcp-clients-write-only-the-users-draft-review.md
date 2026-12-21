# MCP clients may add to the user's draft review, and only to the draft

Amended by [ADR 0042](0042-agents-may-do-what-the-app-does-except-change-trust-settings.md): the agent panel's chat gets these tools too, without `propose_verdict`, and an agent edits and removes draft comments and settles and snoozes pull requests, each with Undo ([#1172](https://github.com/les-cabochons/ajour/issues/1172)). Still only the draft: no client posts, replies, resolves, submits, votes or merges.

Deck's review handoff ([#980](https://github.com/les-cabochons/ajour/issues/980)) hands a pull request to a coding tool, such as Claude Code or T3 Code, that reviews it with Ajour's MCP. The user also asks the same tools to "review my open pull requests" without opening Deck. Until now only Deck's own chat could write a review comment (ADR 0024), and only inside a chat turn the user started. We decided that any MCP client the user created may read the pull requests Deck lists (#981) and add comments to the user's draft review (#982), and that no client may post, vote or merge.

- **Only the draft.** A client's `add_draft_comment` goes to the draft review in the window, over the bridge, as the chat's draft comments do. Nothing reaches the code host until the user sends Finish review, so every word a tool wrote is read, edited or removed by the user first. A client has no tool that posts a comment, replies, resolves, submits a review, approves or merges.
- **Named.** The comment keeps the name of the client that added it, the name the user gave it in Settings › MCP, and shows "Draft · Claude Code". The name comes from the client's token, never from the call's input, so a client can't add a comment in another's name. Once sent, the comment is the user's on the code host like any other.
- **On lines the diff shows, at a head.** The client names the pull request and the head it read. The local API holds the pull request at that head, reading it into the content cache when Deck doesn't hold it yet, and quotes the lines from its diff: a line the diff doesn't show is refused, and the quoted text marks the comment outdated when a later push changes its lines, as the user's are. The window refuses a comment at a head other than the draft review's.
- **Once.** The same words on the same lines at the same head, from the same client, are added once, so a tool that retries a call doesn't double its comments. No claim is needed: the call isn't part of a turn that can be stopped, and the user removes a comment they didn't want from the page.
- **No consent per repository, and only Deck's list.** Deck's asks need the repository's consent because Ajour sends the code to an agent. A client the user created already runs on their computer, beside their clone, and holds their Ajour data; its reads ask nothing more. It reaches only the pull requests Deck lists, never another one its connection could read. An agent task's client, limited to the tools its task declares, and Deck's own conversation don't get these tools.

## Considered options

- **Let clients post at once, as the chat may.** Rejected. A chat write answers a message the user just typed in the same page; a tool's review runs on its own, often for minutes, and the user reads its findings afterwards. A draft is the place for that.
- **Bind each client to one pull request, as Deck's conversation is.** Rejected. "Review my open pull requests" lists and reads several, and the review handoff starts a tool that the user may point at another one.
- **Ask for consent per repository and client.** Rejected: the client already reads the same code from the user's clone, so a dialog would protect nothing and slow the first review.

## Consequences

- The review bot (#987, #988), which runs a handoff tool by itself, adds its comments the same way. Sending them is Ajour's step, under the repository's settings and review policy, never the tool's.
- With Ajour quit, nothing answers a client's draft comment: the draft review lives in the window.
