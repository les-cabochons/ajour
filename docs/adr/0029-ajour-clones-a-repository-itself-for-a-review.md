# Ajour clones a repository itself for a review

This amends [ADR 0023](0023-ajour-fetches-pull-requests-into-the-users-clone-with-the-users-git-setup.md) for reviews only. Everything else there stands.

A review handoff, and the review bot, need a local clone of the pull request's repository: Ajour fetches the head into it and checks out a worktree there ([#984](https://github.com/les-cabochons/ajour/issues/984)). Many repositories a user reviews are ones they never cloned, and the bot can't clone one for them. So when the user picked no clone of a repository, a review clones it into Ajour's own data folder ([#1005](https://github.com/les-cabochons/ajour/issues/1005)).

**The clone.** `git clone --filter=blob:none --no-checkout --no-tags --no-recurse-submodules` into `deck-repos/<hash>` beside the content cache, named by a hash of the plugin, connection and repository, so no name is in a path. It runs as ADR 0023's fetch does: the user's own Git sign-in and nothing of Ajour's, no prompt, no hooks, no maintenance, a deadline (ten minutes), and Stop ends it. Only from the pull request's own clone addresses, in the plugin's order, and only an HTTPS or SSH one that names a code host, never a folder, `file://`, `http://` or `git://` address. The clone's own configuration keeps hooks, garbage collection and maintenance off. Then Deck fetches the head and checks out its worktree exactly as in the user's clone, and the same rules remove the worktree.

**Whose clone first.** A clone the user picked for "Read your clone" is always used first. Ajour's own is only for reviews: an ask never clones, and reads only a clone the user picked.

**Kept, then deleted.** The clone stays for the next review of the repository, which fetches only the new head. It goes when it has gone 14 days without a review, at the next start or clone, or when the review clones' own size limit needs room, the least recently used first. Since it is Ajour's, Ajour deletes it outright, but only a direct child of `deck-repos` named like one, not a link or junction, recorded in the local API's machine-local state, read by no review now, and listing no worktree after `git worktree prune`: a worktree Deck kept keeps its clone too.

**Its own size limit.** The review clones have a limit apart from the content cache's 1 GB: 5, 10 (the default), 20 or 50 GB, set in Settings › Storage, which also shows their count and size and offers Delete clones and Open clones folder. A clone that alone passes the limit is deleted, and the review says so.

## Considered options

- **Ask the user to clone the repository and choose it.** The way before. Rejected: it stops every first review of a repository, and a bot can't do it at all.
- **Download a snapshot of the head through the code host connection.** Rejected for now: it needs no Git sign-in, but a snapshot has no history, which builds and tests often need, and every review would download the whole tree again.
- **Delete the clone after each review.** Rejected: every review would clone the repository from scratch.
- **Count the clones in the content cache's limit.** Rejected: one repository can pass 1 GB, and would push out the pull requests Deck keeps.

## Consequences

- A review can clone a large repository, with the user's Git sign-in, without asking. The Review view says "Still starting. Without your clone of api, Ajour clones it the first time, which can take a few minutes." when a start runs long.
- A host the user's Git can't sign in to, or a credential helper that would open a window, makes the clone fail: the review says so, and the window offers choosing the user's own clone.
- `handoff.start` records which clone a review read (`review_clone`: `yours`, `ajours_reused` or `ajours_cloned`) and why one couldn't be read (`clone_failure`), never a path or an address (ADR 0011).
