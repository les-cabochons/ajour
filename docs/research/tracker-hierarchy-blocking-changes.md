# Deep hierarchy, blocking links and recent changes in Azure DevOps, GitHub and Jira

Research for ticket #1052 on the map "Agent work in Backlog" (#1051). Checked
on 2026-12-09 against Azure DevOps REST 7.1 and Microsoft Learn, the GitHub
REST docs and the live GraphQL schema, and the Jira Cloud REST v3 OpenAPI
spec (`swagger-v3.v3.json`). Facts marked _live_ were tried on
`les-cabochons/ajour` that day. Facts marked _unverified_ still need a live
check. The plugin notes describe `les-cabochons/ajour-plugins` at `20c4a43`.

## Summary

All three trackers can read and write a parent and child tree of any depth
Ajour needs. All three can also read and write blocking links.

- **Azure DevOps** reads a whole tree in one WIQL tree query plus batch reads
  of 200 ids each.
- **GitHub** reads it level by level, through `subIssues` in GraphQL or one
  `parent-issue:` search for each parent.
- **Jira** reads it one level per JQL search (`parent in (...)`).

"What changed since T" is cheap everywhere: a date filter in the query
language finds the changed items, and a per-item history says who changed
what.

All three can make a non-human the assignee. Only GitHub records a reason and
confidence for an agent's assignment, and only for its own agents. Jira lets
the writer tag a change with history metadata. Azure DevOps records only the
identity that made the change.

| Need                         | Azure DevOps                                                         | GitHub                                                                    | Jira Cloud                                                                 |
| ---------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Parent and child             | `System.LinkTypes.Hierarchy-Forward` / `-Reverse` relations          | Sub-issues: `parent`, `subIssues`, `subIssuesSummary`                     | `parent` field; `hierarchyLevel` per issue type                            |
| Depth                        | Unlimited, one parent per item (tree topology)                       | 8 levels, 100 sub-issues per parent                                       | Epic 1, Story 0, Subtask −1; more levels on Premium and Enterprise         |
| Whole tree under one root    | One WIQL `FROM WorkItemLinks … MODE (Recursive)` query               | One query per level (`subIssues(first: 100)` or `parent-issue:` search)   | One JQL search per level: `parent in (…)`                                  |
| Result caps                  | 20,000 per query, silently truncated; batch read 200 ids             | 100 per page; search 1,000 results                                        | `search/jql` up to 5,000 per page with `nextPageToken`                     |
| Blocking                     | `System.LinkTypes.Dependency-Reverse` (Predecessor) / `-Forward`     | `blockedBy` / `blocking`, REST `dependencies/blocked_by`                  | The site's "Blocks" link type (`is blocked by` / `blocks`)                 |
| Blocking writes              | JSON Patch on `/relations`                                           | REST POST/DELETE, GraphQL `addBlockedBy` / `removeBlockedBy`              | `POST /issueLink`, `DELETE /issueLink/{id}`                                |
| Changed since T              | WIQL `[System.ChangedDate] > T`; `reporting/workitemrevisions`       | Search `updated:>T`; REST `since=`; ETag 304 is free                      | JQL `updated >= T`; `changelog/bulkfetch` for 1,000 issues                 |
| Who changed what             | `workItems/{id}/updates` (`revisedBy`, field and relation deltas)    | `timelineItems(since:)` with `actor`                                      | Changelog `author` and `items`; `historyMetadata`                          |
| Non-human assignee           | Service principal or managed identity (since 2023)                   | `Bot` is an assignee type; Copilot through `agentAssignment`              | `accountType: app` with `appType` `service` or `agent` (Rovo)              |
| "Done by an agent" marker    | Only the identity in `System.ChangedBy` / `revisedBy`                | `AssignedEvent.intent` (rationale, confidence) for GitHub's own agents    | `historyMetadata` (actor, generator, cause) set by the writer              |
| Rate limits                  | 200 TSTU per sliding 5 minutes, delays not errors                    | 5,000 REST requests or GraphQL points per hour                            | API token: burst limits only; OAuth apps: 65,000 points per hour, shared   |

## What the plugins read today

- **Azure DevOps** (`plugins/azure-devops/src/azure-devops.ts`). It runs one
  flat `FROM WorkItems` WIQL with `$top: 200` (`executeWiqlQuery`), so the
  200 cap is the plugin's own choice. The REST limit is 20,000. It filters to
  Task, PBI, User Story, Requirement, Issue and Bug, `ORDER BY
[System.ChangedDate] DESC`. It reads fields and relations in two
  `workitemsbatch` calls of 200 ids, and keeps only `Hierarchy-Forward` and
  `Hierarchy-Reverse`. It reads no `Dependency` relations and no updates or
  revisions.
- **GitHub** (`plugins/github/src/issues.ts`). It sends one GraphQL search,
  `is:issue is:open assignee:@me archived:false`, in pages of 50 up to 1,000.
  It reads `id number url title body state stateReason repository assignees`
  and sets `depth: 0`. It reads no parent, sub-issues, issue type or
  dependencies, and sends no conditional requests.
- **Jira** (`plugins/jira/src/jira.ts`). It searches with
  `POST /rest/api/3/search/jql` (`maxResults: 200`, one page with no
  `nextPageToken` loop) and `ORDER BY updated DESC`. It requests `parent` and
  `subtasks` but not `issuelinks`. It fetches the missing parents in a second
  search and stops at depth 1. It authenticates with an API token (Basic).

## Azure DevOps

### Deep hierarchy

- Parent and child are `System.LinkTypes.Hierarchy-Forward` (Child) and
  `-Reverse` (Parent). The type has tree topology: one parent per item, no
  cycles. No depth limit is documented
  ([link type reference](https://learn.microsoft.com/en-us/azure/devops/boards/queries/link-type-reference?view=azure-devops)).
  Epic → Feature → PBI or User Story → Task is the default backlog setup. The
  link type itself doesn't require it.
- **One call for the whole tree.** A WIQL tree query returns every link under
  a root:

  ```sql
  SELECT [System.Id] FROM WorkItemLinks
  WHERE [Source].[System.Id] = 1234
    AND [System.Links.LinkType] = 'System.LinkTypes.Hierarchy-Forward'
    AND [Target].[System.WorkItemType] <> ''
  MODE (Recursive)
  ```

  `MODE (Recursive)` needs a tree-topology, forward link type. `ORDER BY` and
  `ASOF` don't work in tree queries
  ([WIQL syntax](https://learn.microsoft.com/en-us/azure/devops/boards/queries/wiql-syntax?view=azure-devops#query-for-links-between-work-items)).
  The response's `workItemRelations` holds `{rel, source, target}` entries.
  Each root comes back as an entry with only a `target`
  ([Query By Id sample](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/wiql/query-by-id?view=azure-devops-rest-7.1)).
  The `[Source]` clause can also select many roots at once, for example all
  Features in an area path.

- **Then batch reads.** WIQL returns ids only. Fields come from
  [`POST _apis/wit/workitemsbatch`](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/get-work-items-batch?view=azure-devops-rest-7.1),
  200 ids per call. A tree of N items costs 1 + ⌈N/200⌉ calls, or twice the
  batches if relations are also needed (see the `$expand` note below).
- **Caps.** A query returns at most 20,000 items, "truncated … no error is
  shown". A query has 30 seconds and 32,000 characters. An item has at most
  1,000 links
  ([work tracking limits](https://learn.microsoft.com/en-us/azure/devops/organizations/settings/work/object-limits?view=azure-devops)).
  The WIQL `$top` parameter is optional. The plugin's 200 is self-imposed.
- `$expand=Relations` cannot be combined with `fields` on `workitemsbatch`
  (the plugin comment, and the earlier
  [links research](https://github.com/les-cabochons/ajour/blob/research/backlog-links-and-attachments/docs/research/backlog-links-and-attachments.md)).
  A tree query already returns the hierarchy links, so the relations call can
  be dropped for hierarchy. It is still needed for dependencies.

### Blocking links

- `System.LinkTypes.Dependency-Forward` is Successor and `-Reverse` is
  Predecessor. Both have dependency topology, and Azure DevOps refuses
  circular links. The links may cross projects. Cross-organization links are
  `System.LinkTypes.Remote.Dependency-*`
  ([link type reference](https://learn.microsoft.com/en-us/azure/devops/boards/queries/link-type-reference?view=azure-devops)).
  "Is blocked by X" means X is this item's Predecessor, so the item carries a
  `Dependency-Reverse` relation to X.
- **Read:** through `relations` on the batch read, or a one-hop
  `FROM WorkItemLinks` query with
  `[System.Links.LinkType] = 'System.LinkTypes.Dependency-Reverse'` and
  `MODE (MustContain)`.
- **Write:**
  [Update](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/update?view=azure-devops-rest-7.1)
  with JSON Patch `add /relations/-`
  `{rel: "System.LinkTypes.Dependency-Reverse", url: <target>}`. Removal is
  `remove /relations/{index}`, by position, so send `test /rev` first.
  Needs `vso.work_write`.

### Recent changes

- **Which items changed:** a flat WIQL with
  `[System.ChangedDate] > '2026-12-09T10:00:00Z'` (pass `timePrecision=true`
  for time of day). It is cheap, but it can't be a tree query. Filter on the
  tree's ids or area path, or run the tree query and compare `System.Rev` from
  the batch read. A link change bumps `rev` and `ChangedDate` on the item
  whose relations changed.
- **Who changed what:**
  [`GET workItems/{id}/updates`](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/updates/list?view=azure-devops-rest-7.1)
  returns each revision's `revisedBy`, `revisedDate`, field `oldValue` and
  `newValue`, and `relations.added` and `removed`. It costs one call per item.
- **Org-wide feed:**
  [`GET _apis/wit/reporting/workitemrevisions?startDateTime=T`](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/reporting-work-item-revisions/read-reporting-revisions-get?view=azure-devops-rest-7.1)
  pages every revision after T with a `continuationToken`. It can filter by
  `types`, choose `fields` and `includeLatestOnly`, and stops at
  `isLastBatch`.
  [`reporting/workitemlinks?startDateTime=T&linkTypes=…`](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/reporting-work-item-links/get?view=azure-devops-rest-7.1)
  does the same for link changes. A saved `continuationToken` acts as a
  watermark: the next poll starts where the last one stopped. Scope it by
  project and type, since it isn't tied to a tree.
- **Rate limits:** 200 TSTUs per user in any sliding five-minute window. Over
  that, requests are delayed (up to 30 seconds), not refused. Watch
  `Retry-After`, `X-RateLimit-Remaining` and `X-RateLimit-Delay`
  ([rate limits](https://learn.microsoft.com/en-us/azure/devops/integrate/concepts/rate-limits?view=azure-devops)).
  Work item queries cost more as an organization grows.

### Agent assignees

- Service principals and managed identities can be organization members with
  an access level. Since September 2023 they can be the **Assigned To** of a
  work item
  ([GA announcement](https://devblogs.microsoft.com/devops/managed-identity-and-service-principal-support-for-azure-devops-now-in-general-availability-ga/);
  [service principals](https://learn.microsoft.com/en-us/azure/devops/integrate/get-started/authentication/service-principal-managed-identity?view=azure-devops)).
  Each one takes a paid licence in every organization where it has Basic. It
  can't sign in to the portal or create PATs, and it needs a Microsoft Entra
  token.
- There is no "assigned by an agent" field. `System.ChangedBy` and an update's
  `revisedBy` name whichever identity made the change. If the agent writes
  with the user's PAT, the change looks like the user's own. `bypassRules=true`
  on Update skips type rules and needs the "Bypass rules on work item updates"
  permission (permission name _unverified_). It is not an attribution channel.

## GitHub

### Deep hierarchy

- Sub-issues nest up to **eight levels**, with **100 sub-issues per parent**,
  and may cross repositories of the same owner
  ([Adding sub-issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/adding-sub-issues);
  [REST sub-issues](https://docs.github.com/en/rest/issues/sub-issues)).
- **REST:** `GET /repos/{o}/{r}/issues/{n}/sub_issues` (`per_page` up to 100)
  and `GET …/parent`. Writes: `POST …/sub_issues {sub_issue_id,
replace_parent}`, `DELETE …/sub_issue`, `PATCH …/sub_issues/priority`. Every
  issue object carries `parent_issue_url` and `sub_issues_summary {total,
completed, percent_completed}` (_live_).
- **GraphQL** (live schema): `Issue.parent`, `Issue.subIssues(first:)`,
  `Issue.subIssuesSummary`, mutations `addSubIssue`, `removeSubIssue`,
  `reprioritizeSubIssue`. `trackedIssues` and `trackedInIssues` belong to the
  older tasklist feature.
- **Issue types** are set per organization (Task, Bug and Feature by default,
  up to 25) through `Issue.issueType` and `updateIssueIssueType`
  ([issue types](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/managing-issue-types-in-an-organization)).
  Repositories owned by a user account have none, so `type` is null.
- **Whole tree in the fewest calls.** No call returns a subtree in one go.
  - One GraphQL query can nest `subIssues(first: 100)` a few levels deep. The
    point cost grows with the product of the `first` values at each level
    ([GraphQL limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api)).
  - Or, one level at a time, search
    `parent-issue:owner/repo#N` (_live_: 9 results for #1051). Batch the
    parents of one level with aliases.
  - Either way it is one round trip per level, at most eight.
  - `has:parent-issue` is ignored by the default search. `no:parent-issue`
    and `has:parent-issue` work after `is:issue` (_live_).

### Blocking links

- REST: `GET/POST …/issues/{n}/dependencies/blocked_by`,
  `DELETE …/dependencies/blocked_by/{issue_id}`, and
  `GET …/dependencies/blocking`
  ([REST issue dependencies](https://docs.github.com/en/rest/issues/issue-dependencies)).
  Every issue carries `issue_dependencies_summary {blocked_by, blocking,
total_blocked_by, total_blocking}` (_live_).
- GraphQL: `Issue.blockedBy`, `Issue.blocking`, `issueDependenciesSummary`,
  mutations `addBlockedBy`, `removeBlockedBy`.
- Search: `is:blocked` works only with REST `advanced_search=true` (_live_: 34
  results). The default GraphQL search returned 0. `blocked-by:` matched
  nothing either way.

### Recent changes

- **Which changed:** search `updated:>2026-12-09T00:00:00Z` (_live_), or REST
  `GET /repos/{o}/{r}/issues?since=T&sort=updated`. Search allows 30 requests
  per minute and returns 1,000 results at most
  ([search](https://docs.github.com/en/rest/search/search)). Whether adding a
  sub-issue or a dependency bumps the parent's `updated_at` is _unverified_.
  The child's link-added event appears on both issues' timelines.
- **Who changed what:** `timelineItems(since: T, itemTypes: [...])` with the
  types `ASSIGNED_EVENT`, `SUB_ISSUE_ADDED_EVENT`, `PARENT_ISSUE_ADDED_EVENT`,
  `BLOCKED_BY_ADDED_EVENT`, `BLOCKING_ADDED_EVENT`, `ISSUE_TYPE_CHANGED_EVENT`
  and their removals. Each event has an `actor`. REST has
  [timeline](https://docs.github.com/en/rest/issues/timeline) and
  [events](https://docs.github.com/en/rest/issues/events).
- **Conditional requests:** REST answers `etag`. A request with
  `If-None-Match` that gets `304` doesn't count against the primary limit
  ([best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#use-conditional-requests)).
  _Live:_ `sub_issues` returned `304`. GraphQL is POST and has no ETags.
- **Rate limits:**
  - Primary: 5,000 REST requests per hour per user, and separately 5,000
    GraphQL points per hour. GitHub App installations scale up to 12,500.
    Enterprise Cloud allows 15,000 REST and 10,000 GraphQL.
  - Secondary: 100 concurrent requests, 900 REST or 2,000 GraphQL points per
    minute per endpoint, 80 content-creating requests per minute and 500 per
    hour.
  - Sources:
    [REST limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api),
    [GraphQL limits](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api).

### Agent assignees

- The `Assignee` union is `Bot | Mannequin | Organization | User`.
  `addAssigneesToAssignable` takes `assigneeIds` ("users or bots") and an
  `agentAssignment` input for Copilot (target repository, base ref, custom
  instructions, custom agent) (live schema). The docs describe assigning
  Copilot only
  ([assigning issues](https://docs.github.com/en/issues/tracking-your-work-with-issues/using-issues/assigning-issues-and-pull-requests-to-other-github-users)).
  Whether any GitHub App's bot can be an assignee is _unverified_. A machine
  user (a plain account) always can.
- **Agent attribution exists.** Since the 2026-07 schema changes:
  - `AssignedEvent`, `ClosedEvent`, `LabeledEvent` and the issue type and
    field events carry `intent: IssueUpdateIntent {rationale, confidence}`.
  - The assign input accepts `assignees: [AssigneeUpdateInput {actorId,
rationale (280 chars), confidence, suggest}]`. `suggest: true` stores a
    pending suggestion for a human to accept
    ([GraphQL changelog](https://docs.github.com/en/graphql/overview/changelog),
    2026-07-14 and 2026-07-22).
  - The schema says this is for "an agent's" actions. Whether a third-party
    token may send `rationale` is _unverified_.

## Jira Cloud

### Deep hierarchy

- By default there are three levels: Epic (1), Story and other standard types
  (0), Subtask (−1). Premium and Enterprise can add levels above Epic. Changing
  the hierarchy breaks existing parent links
  ([configure the hierarchy](https://support.atlassian.com/jira-cloud-administration/docs/configure-the-issue-type-hierarchy/)).
  Every issue type has `hierarchyLevel` and `subtask`.
  `GET /rest/api/3/project/{id}/hierarchy` returns a team-managed project's
  levels.
- The `parent` field links every level, Epic → Story and Story → Subtask, in
  both company- and team-managed projects. JQL `parent = KEY` or
  `parent in (A, B, …)`. `hierarchyLevel >= 0` filters by level
  ([JQL fields](https://support.atlassian.com/jira-software-cloud/docs/jql-fields/)).
  `parentEpic in (…)` returns an epic's stories _and_ their subtasks in one
  search, in company-managed projects only
  ([JQL functions](https://support.atlassian.com/jira-software-cloud/docs/jql-functions/)).
- **Whole tree:** one `search/jql` per level with `parent in (…)`. That is
  three searches for a default site, or two with `parentEpic`.
  `POST /rest/api/3/search/jql` pages with `nextPageToken` and returns up to
  5,000 issues per page when you ask for few fields (default 50). JQL must be
  bounded. Results can lag recent writes: `reconcileIssues` takes up to 50 ids
  for read-after-write
  ([search and reconcile](https://developer.atlassian.com/cloud/jira/platform/search-and-reconcile/)).
  `POST /rest/api/3/issue/bulkfetch` reads up to 100 issues by key, or 1,000
  with explicit single-value fields.

### Blocking links

- Links are `fields.issuelinks[]`
  `{id, type {name, inward, outward}, inwardIssue | outwardIssue}`. The default
  link type is "Blocks" (outward "blocks", inward "is blocked by"). Admins can
  rename it, so match by `GET /rest/api/3/issueLinkType`, not by name
  ([configure linking](https://support.atlassian.com/jira-cloud-administration/docs/configure-issue-linking/)).
- JQL: `workItemIsBlockedBy = ABC-1`, `workItemLink["is blocked by"] = ABC-1`,
  or the `linkedWorkItems(ABC-1, "is blocked by")` function. The docs now say
  "work item" where the API says "issue". The JQL keywords keep their old
  names (`issueLinkType` and friends) alongside the new ones (_unverified_
  which ones the REST search accepts).
- **Write:** `POST /rest/api/3/issueLink {type: {name}, inwardIssue,
outwardIssue}` returns no id. `DELETE /rest/api/3/issueLink/{id}`. Needs
  the _Link issues_ permission, and linking must be on for the site.

### Recent changes

- **Which changed:** `updated >= "2026-12-09 10:00"` added to the tree's JQL.
  `updatedBy(user, from)` finds what one account changed.
- **Who changed what:**
  [`POST /rest/api/3/changelog/bulkfetch`](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-changelog-bulkfetch-post)
  takes up to 1,000 issue keys and up to 10 `fieldIds`. It pages with
  `nextPageToken` (up to 10,000 per page). Each history has `author`,
  `created`, `items[] {field, from, to, fromString, toString}` and
  `historyMetadata`. Per issue: `GET /issue/{key}/changelog`.
- **Rate limits** ([rate limiting](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/)):
  Since 2026-03-02, Forge, Connect and OAuth 2.0 apps have a points quota of
  65,000 per hour. The quota is shared across all tenants unless the app moves
  to a per-tenant tier. A read costs 1 point plus 1 per issue (2 per user). A
  write costs 1. API-token traffic, which is what the Jira plugin uses, keeps
  only the per-second burst limits. Over a limit Jira returns `429` with
  `Retry-After`.

### Agent assignees

- User accounts have `accountType` `atlassian`, `app` or `customer`. App
  accounts have `appType` `service` (service account) or `agent` (Rovo agent).
  `GET /user/assignable/search` filters by `accountType` and `appType`, and
  the user picker has `includeAiAgents` (OpenAPI `User` schema).
- Service accounts are free (5 per organization, more with Guard) and don't
  count toward Jira seats
  ([service accounts](https://support.atlassian.com/user-management/docs/understand-service-accounts/)).
  Whether one can be an assignee is _unverified_. They hold project roles like
  users, so they probably can.
- A Rovo agent can be put in the assignee field or added to a workflow
  transition, and its work shows as an agent session
  ([collaborate with AI agents](https://support.atlassian.com/jira-software-cloud/docs/collaborate-on-work-items-with-ai-agents/)).
  `POST /rest/api/3/agents/bulk/invoke/{uniform,batch}` starts a Rovo agent on
  up to 50 issues. It is experimental.
- **Attribution:** an edit (`PUT /issue/{key}`) or a transition accepts
  `historyMetadata {type, description, actor, generator, cause, extraData}`.
  The writer can tag a change as made by a named agent through Ajour. The
  changelog `author` is still the account that called.

## Consequences for the map

- **Reading a spec tree costs a handful of calls everywhere.**
  - Azure DevOps: one tree WIQL plus ⌈N/200⌉ batch reads.
  - GitHub: one round trip per level (≤ 8).
  - Jira: one search per level (≤ 3 on a default site).
  - The plugin's WIQL `$top: 200` is a plugin choice. The real cap is 20,000
    silently truncated items per query.
- **Blocking links are readable and writable in all three.** They need new
  fields in the backlog contract.
- **Refresh can be incremental.**
  - Azure DevOps: a `ChangedDate` filter or the `reporting/workitemrevisions`
    watermark.
  - GitHub: `updated:>T` search and free `304`s on REST.
  - Jira: `updated >= T` and `changelog/bulkfetch`.
  - In each, "who changed what" is one more call per changed item (Azure
    DevOps, GitHub) or per 1,000 items (Jira).
- **"Assigned by an agent" has no common signal.**
  - GitHub records rationale and confidence for its own agents.
  - Jira lets the writer stamp `historyMetadata`.
  - Azure DevOps shows only the calling identity.
  - If Ajour must show it everywhere, Ajour has to record it itself (or the
    agent uses its own identity: a service principal, a bot or machine user,
    or a Jira service account).
