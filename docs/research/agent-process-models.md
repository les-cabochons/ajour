# How agent-driven processes model specs, items and their state

Research for the map **Agent work in Backlog: specs, their items, and what
waits on you** (ajour#1051), ticket ajour#1053. The question: how do
agent-driven development processes model their work and its state, so that one
**process profile** can describe them all and map them onto Spec → Backlog item
→ Subitem, who has an item, and Ajour's workflow states?

Checked on 2026-12-09 against these primary sources:

- Matt Pocock's skills, `mattpocock/skills` `main` (`1fffdf0`):
  `skills/engineering/{to-spec,to-tickets,triage,implement-spec,implement,wayfinder,setup-matt-pocock-skills}`.
  The local copies under `~/.claude/skills` match them apart from line endings
  and small wording drift.
- GitHub Spec Kit, `github/spec-kit` `main` (`27e1641`): `templates/`,
  `templates/commands/`, `extensions/github/commands/speckit.github.taskstoissues.md`,
  `extensions/catalog.community.json`, and the READMEs of two community
  extensions it lists (`mbachorik/spec-kit-jira`, `pragya247/spec-kit-azure-devops`).
- pstack, `cursor/plugins` `main`, folder `pstack/` (last change `aa9d1df`,
  2026-12-04): `README.md`, `skills/poteto-mode/SKILL.md` and its playbooks
  `multi-phase-plan`, `autopilot-full`, `autopilot-stack`, `pause-safely`,
  `session-pickup`, and the skills `figure-it-out` and `show-me-your-work`.
- Kiro docs, `kiro.dev/docs/specs/` (Specs, Feature Specs, Requirements-First,
  Quick Spec, Best practices; pages dated 2026-11-15).
- BMAD Method, `bmad-code-org/BMAD-METHOD` v7.2.1 (`5b9138e`):
  `skills/method/bmod-method/help/{ticketing-and-epics,ticketing-setup}.md`,
  `skills/method/bmod-method/scripts/tickets.py`,
  `skills/method/bmad-agent-po/assets/story-template.md`,
  `skills/method/bmad-build/plan-template.md`.
- Taskmaster, `eyaltoledano/claude-task-master` `main` (`c0c98d3`):
  `src/constants/task-status.js`, `apps/docs/capabilities/task-structure.mdx`,
  `apps/docs/command-reference.mdx`, `docs/cross-tag-task-movement.md`.

## What pstack is

pstack is a Cursor plugin by poteto (Cursor engineer, React core team) in the
`cursor/plugins` repository, also installable in Claude Code as
`pstack@cursor-plugins`. It is a set of workflow skills, not a spec or backlog
process: one entry skill, `/poteto-mode`, matches a request to one of 22
playbooks (bug fix, feature, multi-phase plan, autopilot, shipping…) and pulls
in principle skills as the steps need them. Its unit of delivered work is a
**pull request**, and it uses no issue tracker. Two other things share the name
and are not it: the Unix `pstack` stack-trace tool, and `kashyab12/uni-pstack`,
a community port of the same ideas.

## Summary

- Every process has the same three-part spine: one **spec-level document**,
  a set of **work units** derived from it, and optionally **steps inside a
  unit**. The names differ (spec, map, feature, epic, PRD, plan; ticket, task,
  story, PR; subtask, sub-issue), but no process needs more than three levels
  to show its current work.
- State lives in one of two places: **a tracker** (Pocock's skills, wayfinder,
  BMAD's optional tracker store, the Spec Kit tracker extensions) or **repo
  files** (Spec Kit, Kiro, BMAD's default store, Taskmaster, pstack's plan).
  Only the tracker side can reach Ajour through today's backlog plugins.
- **Who has it** is marked four different ways: a **label** (Pocock's
  `ready-for-agent` / `ready-for-human` / `needs-info`, wayfinder's ticket
  type), the **assignee** (Pocock's and wayfinder's claim), a **flag** (BMAD's
  `hitl`), or a **state** (Spec Kit's clarification markers, Kiro's phase
  approvals, BMAD's `done` and `in-review`, Taskmaster's `review`, pstack's
  operator gates). A profile needs rules over all four.
- **Order** is either explicit edges (Pocock: native GitHub dependencies;
  BMAD: `after`; Taskmaster: `dependencies`; pstack: a dependency graph in the
  plan), or position (Spec Kit phases and `[P]` marks), or inferred by the
  agent (Kiro's waves).
- **Workflow states** collapse onto five buckets everywhere: not started,
  in progress, in review, done, dropped. BMAD already ships exactly this map in
  code (`STATE_OF` in `tickets.py`).

## Process by process

### Matt Pocock's skills (`to-spec`, `to-tickets`, `triage`, `implement-spec`)

**Levels.** Spec → ticket. `to-spec` writes one spec issue (Problem
Statement, Solution, User Stories, Implementation Decisions, Testing Decisions,
Out of Scope). `to-tickets` breaks it into "tracer-bullet" tickets, vertical
slices "sized to fit in a single fresh context window". No third level. The
user's adaptation puts the spec in an Azure DevOps Feature, tickets in PBIs,
and adds Tasks under each PBI.

**Where state lives.** In the configured tracker: GitHub, GitLab or local
Markdown (`setup-matt-pocock-skills/issue-tracker-*.md`). On GitHub, tickets
become sub-issues of the spec "if the source was an existing issue"; otherwise
the body says `Part of #<parent>`. Locally, each ticket is
`.scratch/<feature>/issues/NN-<slug>.md` with a `Status:` line. Done is the
issue being closed, or a PR that closes it (`implement-spec` step 8).

**Human versus agent.** Five triage state labels, exactly one per issue:
`needs-triage` (maintainer must evaluate), `needs-info` (waiting on the
reporter), `ready-for-agent` (fully specified, for an AFK agent),
`ready-for-human` (needs human implementation, with the reason it can't be
delegated), `wontfix`. Plus two category labels, `bug` and `enhancement`.
`to-spec` and `to-tickets` both apply `ready-for-agent`: the spec and its
tickets carry the same label, so **the label does not tell a spec from a
ticket; only the parent link does.** Label strings are per repo, mapped in
`docs/agents/triage-labels.md`.

**Blocking and order.** Each ticket declares the tickets that block it, as
GitHub's native issue dependencies where available, else a `Blocked by` line.
The **frontier** is the open tickets whose blockers are all done. Expand,
migrate and contract steps of a wide refactor are tickets with edges too.

**What the agent writes, and when.** `to-spec` publishes the spec once, after
the conversation. `to-tickets` publishes tickets in dependency order after the
user approves the breakdown. `implement-spec` runs one implementer per ticket
on the frontier, merges each into one integration branch, opens a draft PR
after the first merge, and at the end closes tickets "the way the issue
tracker closes work". `triage` changes labels and posts briefs or notes, each
comment starting with an AI disclaimer.

### Wayfinder (Pocock)

**Levels.** Map → ticket. The map is one issue labelled `wayfinder:map`; its
tickets are sub-issues. A map comes before a spec: its destination is often
the spec.

**Where state lives.** The tracker: open or closed, the assignee, and the
`wayfinder:<type>` label. Decisions are resolution comments plus one line per
closed ticket in the map's Decisions so far.

**Human versus agent.** By ticket type, not by a state label:
`research` is AFK, `prototype` and `grilling` are HITL, `task` is either.
A session **claims** a ticket by assigning it before any work: "That assignee
_is_ the claim." Wayfinder tickets never carry triage labels.

**Blocking and order.** Native dependencies; the frontier is open, unblocked,
**unclaimed** children, first in map order.

**What the agent writes, and when.** Claim first, resolution comment and close
at the end, then a line in the map, then new tickets for fog that cleared.

### GitHub Spec Kit

**Levels.** Feature spec → user story → task. `/speckit.specify` writes
`specs/NNN-name/spec.md` with prioritised user stories (US1 P1, US2 P2…), each
independently testable. `/speckit.plan` writes `plan.md`, `research.md`,
`data-model.md`, `contracts/` and `quickstart.md`. `/speckit.tasks` writes
`tasks.md`: tasks `T001…` grouped into **phases** (Setup, Foundational, one
phase per user story, Polish), each line
`- [ ] T012 [P] [US1] Description with file path`.

**Where state lives.** Repo files only. The spec has a `**Status**: Draft`
line; a task is a Markdown checkbox, `[ ]` or `[X]`. `/speckit.implement`
"must mark the task off as [X]". `/speckit.converge` appends tasks for unbuilt
work. Nothing records in progress.

**Human versus agent.** No per-task marker. The human's moments are gates:
at most three `[NEEDS CLARIFICATION: …]` markers in the spec, answered by the
user; requirement checklists that `implement` treats as a read-only gate
("ask before proceeding").

**Blocking and order.** Position, not edges: phase 2 "BLOCKS all user
stories", stories then run in priority order or in parallel, and `[P]` marks
a task that touches different files with no unfinished dependency. A task can
say "depends on T012" in its text.

**What the agent writes, and when.** Each command writes its own file, in
order; `implement` ticks checkboxes as it goes.

**Trackers.** The bundled `github` extension's `taskstoissues` command creates
one flat GitHub issue per task, titled `T001: <description>`, skipping IDs that
already have one. It writes no hierarchy, no state and no dependencies.
Community extensions go further: **Jira** maps spec → Epic, phase → Story,
task → Task, and syncs task completion to Done; **Azure DevOps** maps user
story → User Story and task → Task under it. Two more in the catalog promise a human sign-off before every board write
(`spec-kit-ado`, "before every board change", and `spec-kit-jira` by
praveenlavu, "before every Jira or PR write"); their state models were not
read.

### pstack

**Levels.** Plan → PR. Most playbooks end in one PR. The **Multi-phase plan**
playbook writes a plan file: "what changes, the PR ids in landing order, and
the dependency graph", then one section per PR with checkboxes for what it
depends on, the files it edits, the change, the result, and its unit, live
and perf verification. A **decision trail** (`show-me-your-work`) is a TSV with
one row per decision.

**Where state lives.** The plan file's checkboxes, the PRs on the code host,
and the trail, which stays out of git unless a reviewer needs it.

**Human versus agent.** By action, not by item. The **operator** (the
human) owns: execution starting ("on the operator's explicit go"), items they
name as theirs ("stop at merge-ready"), any PR that changes an interaction
("waits for the operator's review before merge"), and irreversible writes
(force-push, deploys, deletion, customer messages). `autopilot-stack` hands
every verified PR to the operator unmerged.

**Blocking and order.** The plan's dependency graph and landing order;
stacked PRs base on their parent PR's branch.

**What the agent writes, and when.** The plan first, and no code until the go;
a trail row at each decision; a `wip:` commit and resume note on pause; PRs
opened early, verdicts at each head.

### Kiro specs

**Levels.** Spec → task. Each spec is `.kiro/specs/<name>/` with
`requirements.md` (user stories with EARS acceptance criteria) or `bugfix.md`,
`design.md`, and `tasks.md`. The docs read for this note don't show the
`tasks.md` line format, so whether tasks nest is not confirmed here.

**Where state lives.** `tasks.md` in the repo. The editor shows each task as
in progress or completed. Specs are meant to be committed and shared through
git.

**Human versus agent.** By phase: in a standard spec the human reviews and
approves requirements, then design, then tasks, before the next is generated.
Quick Spec drops those gates and front-loads clarifying questions. In the
task list the human can "mark optional tasks"; Run all Tasks runs only
incomplete, required ones.

**Blocking and order.** Inferred: Kiro "builds a dependency graph of the
tasks" and runs them in **waves**, each wave's tasks concurrently. The docs
also say generated tasks include "dependencies between tasks", without
showing how they are written.

**What the agent writes, and when.** One document per phase, then task status
while it runs. Requirements from Jira or Confluence come in through MCP; there
is no write-back to a tracker.

### BMAD Method (v7)

**Levels.** A "fractal ticket tree": program → initiative → epic → story,
plus a per-story build plan. Any of program, initiative or epic can be the
top. Each container has a `tickets/tickets.toml` listing its children in one
or two sentences; a refined story is `story-<slug>.md`; its build plan is
`story-<slug>-plan.md`. Standalone stories go in `backlog/`.

**Where state lives.** Repo files by default (`_bmad-output/`). The plan
holds `status`, `assignee`, `blocked_at` and `blocked_reason`. Plan statuses:
`draft`, `ready-for-dev`, `in-progress`, `in-review`, `built`, `done`,
`blocked`, `dropped`. `tickets.py` maps them onto five board states:

| Plan status | Board state |
| --- | --- |
| (none), `draft`, `ready-for-dev` | `backlog` |
| `in-progress`, `blocked` | `in-progress` |
| `in-review`, `built` | `review` |
| `done` | `done` |
| `dropped` | `dropped` |

A tracker store is optional: GitHub Issues, Jira, Linear, Notion or Trello,
published `at_inception` or `on_start`. `tickets.py mirror` writes the
tracker's id and assignee into the story, and a `tracker_status` overrides the
mapped state.

**Human versus agent.** A story's `hitl: true` means "a person executes part
of the work". `refined` turns true "once the user approves Requirements and
Verification". The plan's Intent block is "human-owned", frozen after
approval. `done` is "always human/orchestrator-marked": the build agent stops
at `built`.

**Blocking and order.** `after: [...]` lists prerequisites: a sibling id,
`<epic id>.<entry id>`, or an epic. "What's ready?" reports `ready_to_refine`,
`ready_to_start`, `in_progress` and `blocked`, rolled up through the tree.

**What the agent writes, and when.** The product-owner agent (Sofia) splits
initiatives into thin epics, refines an epic, then slices stories.
`bmad-build` runs one fresh chat per story, writes the plan, and advances it
to `built`.

### Taskmaster

**Levels.** Tag → task → subtask. `parse-prd` turns a PRD into tasks in
`tasks.json`; subtasks have ids like `5.2`. Tags are separate task lists
(per branch, per phase, or `backlog` vs `in-progress`), not a spec level.

**Where state lives.** `.taskmaster/tasks/tasks.json` in the repo. Status is
one of `pending`, `in-progress`, `review` ("completed and waiting for
review"), `done`, `deferred`, `cancelled`. External ids (GitHub issue, Jira
key) can go in a free-form `metadata` object; nothing syncs them.

**Human versus agent.** No marker. `review` is the only status that implies a
human.

**Blocking and order.** `dependencies: [ids]` and a `priority`;
`task-master next` picks the next task "based on dependencies and status".

**What the agent writes, and when.** Tasks at `parse-prd`, expansions into
subtasks on request, and status through the CLI or its MCP server as work
moves.

## Side by side

| | Spec level | Item level | Subitem level | State lives in | Who has it | Order |
| --- | --- | --- | --- | --- | --- | --- |
| Pocock skills | spec issue | ticket (sub-issue) | none (user adds ADO Task) | tracker | triage label, assignee | native blocking links |
| Wayfinder | map issue | ticket | none | tracker | ticket type label, assignee | native blocking links |
| Spec Kit | `spec.md` | user story or phase | task `T001` | repo files | clarification markers only | phases, `[P]` |
| Spec Kit + Jira ext. | Epic | Story (phase) | Task | tracker | none | none |
| pstack | plan file | PR | plan checkboxes | plan file, code host | operator gates by action | plan graph, PR stack |
| Kiro | spec folder | task | not confirmed | repo files | phase approvals | inferred waves |
| BMAD | epic (or initiative) | story | build plan | repo files, or tracker | `hitl`, `done` is human | `after` |
| Taskmaster | tag or PRD | task | subtask | repo JSON | `review` only | `dependencies` |

## The smallest common process profile

A process profile is data a backlog plugin ships (or the user edits) that
tells Ajour how to read one process out of items that already sync. It needs
four parts.

```ts
// Shape for discussion, not a schema yet.
type ProcessProfile = {
  id: string;
  name: string;
  levels: {
    spec: ItemMatch;
    item: ItemMatch;     // usually "child of a spec"
    subitem?: ItemMatch; // usually "child of an item"
  };
  whoHasIt: HolderRule[]; // first match wins; no match = nobody
  states?: Record<string, WorkflowStateHint>; // source state or label -> default bucket
};

// Any field set must match; several values in one field are alternatives.
type ItemMatch = {
  itemType?: string[];           // Azure DevOps "Feature", Jira "Epic"
  label?: string[];              // "wayfinder:map"
  position?: "root" | "child";   // root of a sub-issue tree, or under one
};

type HolderRule = {
  when: {
    label?: string[];            // "ready-for-human", "needs-info"
    sourceState?: string[];      // "In Review", "review"
    assignee?: "me" | "agent" | "someone-else" | "nobody";
    itemType?: string[];
  };
  holder: "you" | "agent" | "someone-else" | "nobody";
};

type WorkflowStateHint = "not-started" | "in-progress" | "in-review" | "done" | "dropped";
```

Points behind that shape:

- **Levels match on item type, label or position.** Position is needed
  because Pocock's spec and tickets carry the same label; only the sub-issue
  link separates them. Item type covers Azure DevOps and Jira. Label covers
  wayfinder.
- **Who has it has four values, not two.** `needs-info` waits on the reporter,
  who may not be the user, and an unclaimed `ready-for-agent` item is nobody's
  yet. "You" is the only value the "waiting on you" list needs.
- **The assignee alone can't say "agent".** In Pocock's skills and
  wayfinder, a session claims a ticket by assigning it to the developer who
  drives it, so an item an agent is working on is assigned to a human. Only
  the label says the agent has it. An assignee rule works for the reverse
  case, the user's adaptation where an agent assigns a Task to the developer.
- **Rules read labels, states, assignees and item types**, in that order of
  how often the processes use them. A field rule (BMAD `hitl`) can be a label
  once BMAD's tracker mirror writes it as one; it isn't needed for v1.
- **States are hints, not a new state machine.** Ajour already maps each
  source state to one workflow state; the profile only proposes defaults for
  the five buckets. BMAD's map shows the buckets are enough.
- **Blocking is not in the profile.** It belongs to the backlog contract (the
  map notes it has no blocking links today). Where a tracker has them, every
  process uses them the same way: blocked while any blocker is open.

### Each process as a profile

| Process | spec | item | subitem | whoHasIt rules | state hints |
| --- | --- | --- | --- | --- | --- |
| Pocock on GitHub | `position: root` with sub-issues | `position: child` | none | label `ready-for-human` → you; `needs-info` → someone else; `ready-for-agent` → agent | open → not started, closed → done; `wontfix` → dropped |
| Pocock, user's ADO adaptation | type Feature | type PBI | type Task | the triage labels as ADO tags, if the adaptation writes them; a Task assigned to me → you | ADO source states as today |
| Wayfinder on GitHub | label `wayfinder:map` | `position: child` | none | label `wayfinder:prototype` or `wayfinder:grilling` + assignee me → you; `wayfinder:research` → agent; assignee nobody → nobody | open/closed |
| Spec Kit via Jira ext. | type Epic | type Story | type Task | none in the source; assignee only | Jira states |
| Spec Kit via ADO ext. | none (no spec item) | type User Story | type Task | assignee only | ADO states |
| BMAD with a tracker | type or label for epic | story | none | `in-review`/`built` state → you; assignee | its own five-bucket map |
| pstack | no tracker items | | | | |
| Kiro, Taskmaster | no tracker items | | | | |

## What doesn't fit

- **Processes that keep state in repo files.** Spec Kit (`tasks.md`
  checkboxes), Kiro (`tasks.md`), BMAD's default store (TOML and YAML
  frontmatter), Taskmaster (`tasks.json`) and pstack's plan file never reach a
  tracker on their own. They fit only through their tracker bridges (Spec Kit's
  Jira and Azure DevOps extensions, BMAD's tracker store). Reading repo files
  directly would be a new kind of source, already listed under Not yet
  specified on the map.
- **More than three levels.** BMAD's program → initiative → epic → story, and
  Spec Kit's spec → user story → phase → task. A profile picks which level is
  the spec; containers above it don't show, and a level between item and
  subitem is lost.
- **Order without edges.** Spec Kit's phases and `[P]` marks, Kiro's inferred
  waves and pstack's landing order are positions, not links. Even Spec Kit's
  `taskstoissues` writes no dependencies.
- **Human or agent by step, not by item.** Wayfinder decides it by ticket type,
  BMAD's `hitl` covers "part of the work", and pstack by kind of action (merge,
  interaction change, irreversible write). The profile can only say who has
  the whole item now.
- **Gates that aren't items.** Spec Kit's clarification markers and checklists,
  Kiro's phase approvals, BMAD's `refined` and frozen intent, and pstack's
  "operator's explicit go" all wait on the human without any item to show.
  The nearest fit is a spec-level state such as Spec Kit's `Status: Draft`, if
  a tracker carries it.
- **The PR as the unit of work.** pstack has no items, only PRs and a plan.
  Ajour shows PRs in Deck, not Backlog, so pstack work would need a link from
  a spec to its PRs rather than a profile.
- **Specs with no state of their own.** A Pocock spec is open or closed and
  carries `ready-for-agent` from birth; its progress is only the roll-up of
  its tickets.
- **Agent activity logs.** pstack's decision trail, BMAD's plan and
  `implement-spec`'s draft PR record what the agent did, but no profile field
  carries them. That belongs to linking agent sessions to items, also under
  Not yet specified.
- **Taskmaster's tags and `deferred`.** Tags are parallel lists, not levels;
  `deferred` has no bucket and would map to not started.
