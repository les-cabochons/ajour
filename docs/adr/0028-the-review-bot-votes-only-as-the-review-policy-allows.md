# The review bot votes only as the user's review policy allows

ADR 0024 keeps every verdict away from an agent: Deck's chat submits a comment review at most, because text an agent reads in a pull request could argue it into approving, and an approval is the one write others act on without reading. The review bot ([#980](https://github.com/les-cabochons/ajour/issues/980)) changes that on purpose. The user turns it on for a repository, and, when they choose "Send with the bot's verdict", it may approve or request changes on the pull requests it reviews. We decided it may, only inside a review policy the user writes, and only as Ajour checks that policy itself.

- **The policy is rules Ajour enforces, plus words the bot reads.** Each rule ([#986](https://github.com/les-cabochons/ajour/issues/986)) has structured checks (repository, author, target branch, kinds of change, risky areas, paths, changed lines, checks) and an outcome: MAY approve, MUST NOT approve, MUST NOT request changes or MUST NOT send. Ajour evaluates those. Each rule also has free-form instructions, an Agent SOP's constraints with MUST, SHOULD and MAY, which go to the bot in its prompt. The instructions guide the review; they never change what Ajour allows.
- **Safe by default.** A MUST NOT beats a MAY whatever the order of the rules, and the bot approves nothing without a matching MAY approve. A refused approval or request for changes is sent as a comment, never turned into the other verdict.
- **Ajour's facts, never the bot's.** The checks read the code host's facts from the last sync, and the summary's rules and the diff at the head the bot reviewed, read by Ajour. Never an agent's regroup, and never anything the bot says. A check whose fact Ajour couldn't read holds for a MUST NOT rule and for no other, so missing data can't allow a vote, nor keep a rule that forbids one from matching.
- **The bot proposes; Ajour sends.** The bot's tool can't submit a review. It proposes a verdict with `propose_verdict`, for the run whose id only that run's prompt carries, while the run works; a proposal names nothing else, and the policy still gates it, and Ajour sends the review after the thread ends, once it checked the policy at that head (#988). A head that moved since sends nothing.
- **Only its own words, signed.** A run sends only the draft comments that name it, checked in the same step that names the submission, so a comment the user or another tool adds never rides along; anything else in the draft keeps it a draft. Ajour signs the summary and each comment with the agent and the tool that ran it, a footer the bot can't leave out.
- **A guard, failing closed.** Before anything a bot wrote goes out, a deterministic scan looks for credentials, this computer's secret values, random-looking strings and links off the code host, then a judge model, one turn with the agent of Settings › Agents, says whether it is only a review of the diff. Any flag, a judge that can't run, or a draft that changed meanwhile keeps the review a draft. The judge reads text an injection may have written, so it is one gate among the policy, the signature and the scan, never the only one.
- **Only the bot.** The policy limits the review bot's sends. The user's own Finish review, and the chat, are unchanged.

## Considered options

- **Keep the bot to comments, as the chat.** Rejected by the user: routine pull requests, such as a dependency bump with passing checks, are the reason to have the bot at all.
- **Let the bot's verdict through as it is, behind a warning.** Rejected: one injected line in a description could approve anything in the repository.
- **First matching rule decides, as mail filters do.** Rejected: one looser rule placed above a safety rule would skip it. With MUST NOT always winning, an exception is written by narrowing the MUST NOT rule with "is not".
- **Free-form text only, read by the bot.** Rejected: the bot judging its own limits is what the policy exists to avoid. The text stays for what a check can't say.

## Consequences

- The review policy is kept on this computer, with the window's local state, and every send records which rules decided it in the Review view and in Diagnostics.
- A repository with the bot set to send and no MAY approve rule gets comments only, which is the default.
