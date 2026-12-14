# Manifest

Every plugin has a `plugin.json` file at its root. Ajour reads it when it installs or loads the plugin, and refuses the plugin if it does not match the schema below. Unknown keys are ignored.

For schema plugins, see [Schema API](/developers/schema-api#manifest).

## Example

```json
{
  "id": "jira",
  "version": "1.0.0",
  "apiVersion": 4,
  "displayName": "Jira",
  "description": "Sync Jira issues into backlog.",
  "iconSvg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\">…</svg>",
  "entrypoint": "dist/plugin.js",
  "capabilities": { "connector": { "settle": true } },
  "connectionFields": [
    {
      "id": "label",
      "label": "Connection label",
      "type": "text",
      "required": true
    },
    {
      "id": "tenantLabel",
      "label": "Workspace",
      "type": "text",
      "required": true
    },
    { "id": "baseUrl", "label": "Site URL", "type": "url", "required": true },
    {
      "id": "apiToken",
      "label": "API token",
      "type": "password",
      "required": true,
      "secret": true
    }
  ]
}
```

## Fields

| Field              | Type   | Rules                                                                                                                                                                                                                                                                                                |
| ------------------ | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`               | string | Lowercase letters and digits, separated by single `.`, `_` or `-`. Up to 120 characters. Use the same ID as in your [plugin source](/developers/plugin-source), which allows no dots.                                                                                                                |
| `version`          | string | Semver: `1.2.3` or `1.2.3-beta.1`.                                                                                                                                                                                                                                                                   |
| `apiVersion`       | number | Must be `4`, the current plugin API.                                                                                                                                                                                                                                                                 |
| `displayName`      | string | 1 to 120 characters.                                                                                                                                                                                                                                                                                 |
| `description`      | string | Optional. Up to 500 characters.                                                                                                                                                                                                                                                                      |
| `iconSvg`          | string | Inline SVG markup, up to 20,000 characters.                                                                                                                                                                                                                                                          |
| `entrypoint`       | string | Relative path to a `.ts`, `.mts`, `.js`, `.mjs` or `.cjs` file inside the package. TypeScript runs as written: see [Plugin files](/developers/plugin-source#plugin-files). No symlinks. Leave it out for a plugin that runs no code, with only `agentTask`, `projectProperties` or `taskProperties`. |
| `capabilities`     | object | At least one of `connector`, `codeHost`, `calendar`, `team`, `projectSource`, `agentTask`, `projectProperties` and `taskProperties`, and `timeSync` beside `projectSource`. See below.                                                                                                               |
| `connectionFields` | array  | 1 to 50 [connection fields](#connection-fields). Optional, and empty by default, for a plugin that runs no code.                                                                                                                                                                                     |

The `id` is permanent. It names the install folder, and it is the `source` of every item your plugin syncs. Changing it orphans the user's connections and items.

## Capabilities

```json
"capabilities": {
  "connector": { "settle": true },
  "codeHost": {}
}
```

| Capability                  | Means                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `connector`                 | The backlog capability. The plugin exports `syncConnection`. See [Backlog API](/developers/backlog-api).                                                                                                                                                                                                                                                                                                                                                |
| `connector.settle`          | Optional. `true` if the plugin exports `listSettleStates` and `writeSettle`, and can write states and priorities. Without it, Ajour settles items locally and never writes.                                                                                                                                                                                                                                                                             |
| `connector.assign`          | Optional. `true` if the plugin sends each item's `assignee`, exports `searchAssignees`, and writes an `assignee` on settle. The settle dialog then offers an Assignee field. See [Backlog API](/developers/backlog-api#assignees).                                                                                                                                                                                                                      |
| `connector.comments`        | Optional. The plugin lists and posts comments on its items, with the features it declares. See [Backlog API](/developers/backlog-api#listitemcomments).                                                                                                                                                                                                                                                                                                 |
| `connector.description`     | Optional. `{ "write": true, "maxLength": 1000000 }`. The plugin's sync sends each item's full `description`, and with `write` it writes the user's edits back. `maxLength` is the source's limit, measured as the source measures it. See [Backlog API](/developers/backlog-api#descriptions).                                                                                                                                                          |
| `connector.title`           | Optional. `{ "write": true }`, with `maxLength` when the source takes fewer than 240 characters. With `write`, `writeSettle` takes a `title`, so an agent's title edit reaches the source. Needs `connector.settle`. An older Ajour ignores it. See [Backlog API](/developers/backlog-api#titles).                                                                                                                                                      |
| `connector.itemTypes`       | Optional. `true` if the plugin exports `describeItemTypes`: each item type's icon and fields, for the rows of a [`typeOverrides` field](#fields-by-item-type). An older Ajour ignores it. See [Backlog API](/developers/backlog-api#describeitemtypes).                                                                                                                                                                                                 |
| `connector.processProfiles` | Optional. Up to 10 [process profiles](#process-profiles): how Ajour reads a way of working, such as specs and who has each item, out of your synced items. Data only; no plugin code runs for them.                                                                                                                                                                                                                                                     |
| `connector.changedSince`    | Optional. `{}`. `syncConnection` lists only the items changed after `syncOptions.changedSince`, so Ajour can check every minute while the user watches the backlog. An older Ajour ignores it. See [Backlog API](/developers/backlog-api#changed-since).                                                                                                                                                                                                |
| `connector.specTrees`       | Optional. `{}`. With a process profile on, a full sync gets `syncOptions.specTrees` and also returns the whole tree of each spec in scope, whoever has its items. An older Ajour ignores it. See [Backlog API](/developers/backlog-api#spec-trees).                                                                                                                                                                                                     |
| `connector.labels`          | Optional. `{}`, or `{ "write": true }`. The plugin's sync sends each item's `labels`, such as GitHub labels or Azure DevOps tags. The item page and the peek show them, for process profiles to read. With `write`, `writeSettle` takes `addLabels` and `removeLabels`, so Settle can hand an item back. Needs `connector.settle`. An older Ajour ignores it. See [Backlog API](/developers/backlog-api#labels).                                        |
| `connector.blockers`        | Optional. `{}`, or `{ "write": true }`. A full sync with `syncOptions.specTrees` sends each item's `blockedBy`: the items that block it in your tool, for the blocking order of a spec's items. With `write`, `writeSettle` takes `addBlockedBy` and `removeBlockedBy`, and `createItem` takes `blockedBy`, for agents' `set_blockers`. Needs `connector.settle`. An older Ajour ignores it. See [Backlog API](/developers/backlog-api#blocking-links). |
| `connector.activity`        | Optional. `{}`. The plugin exports `listItemActivity`: an item's creation and its state and assignee changes, for the backlog peek's Activity. An older Ajour ignores it. See [Backlog API](/developers/backlog-api#listitemactivity).                                                                                                                                                                                                                  |
| `connector.createItem`      | Optional. `{}`, or `{ "areaAndIteration": true }` to take an area and an iteration. Plugin API 4. The plugin exports `createItem`, so an agent can create a spec or an item through Ajour's MCP server. Ajour calls it only when one of your `connectionAccess` choices lists `createItem` and the connection has it on. An older Ajour ignores it. See [Backlog API](/developers/backlog-api#createitem).                                              |
| `codeHost`                  | The plugin exports `syncPullRequests`. See [Code host API](/developers/code-host-api).                                                                                                                                                                                                                                                                                                                                                                  |
| `calendar`                  | The plugin exports `listCalendarEvents`. Read-only. See [Calendar API](/developers/calendar-api).                                                                                                                                                                                                                                                                                                                                                       |
| `team`                      | `{ "apiVersion": 1 }`. The plugin exports `createTeam` and `syncTeamProjects`, and keeps a team's shared projects in step. See [Team API](/developers/team-api).                                                                                                                                                                                                                                                                                        |
| `projectSource`             | `{}`. Plugin API 4 only. The plugin exports `syncProjects`, and brings the user's projects, tasks and budgets from the system that holds them, read only. See [Project source API](/developers/project-source-api).                                                                                                                                                                                                                                     |
| `timeSync`                  | `{}`, or `{ "notes": true }` to sync notes too. Plugin API 4 only, and only beside `projectSource`. The plugin exports `syncTimeEntries`, and keeps the user's time entries in step with the same system, both ways. See [Time sync API](/developers/time-sync-api).                                                                                                                                                                                    |
| `agentTask`                 | The plugin declares tasks that a coding agent runs from a prompt. No plugin code runs. See [Agent tasks](#agent-tasks).                                                                                                                                                                                                                                                                                                                                 |
| `projectProperties`         | Text properties the plugin adds to every project. No plugin code runs. See [Project properties](#project-properties).                                                                                                                                                                                                                                                                                                                                   |
| `taskProperties`            | Text properties the plugin adds to every task. No plugin code runs. See [Task properties](#task-properties).                                                                                                                                                                                                                                                                                                                                            |

The backlog capability is declared under the `connector` key.

Ajour only calls the functions your capabilities declare.

When a plugin declares more than one of `connector`, `codeHost`, `calendar`, `team`, `projectSource` and `timeSync`, the user turns each on and off separately, as **Backlog items**, **Pull requests**, **Calendar events**, **Projects**, **Managed projects** and **Time entries**. A capability that an update adds starts off for users who had the plugin. **Time entries** starts off on a new install too, and turning it on calls `validateConnection` for each connection first. Agent tasks, project properties and task properties follow the plugin's own switch.

## Process profiles

A backlog plugin can ship process profiles under `connector.processProfiles`. A profile tells Ajour which synced items are specs, backlog items and subitems, who each item is **with** (you, an agent, someone else or nobody), what change puts an item with each, and how source states count towards a spec's progress. Ajour applies the rules itself: it never calls into the plugin to read them. No profile is on until the user turns it on in the connection's **Process** section, in an order they choose, and a source project can follow its own list. When several are on, a spec follows the first profile whose spec rule matches it. With [`connector.specTrees`](/developers/backlog-api#spec-trees), the spec rules of the profiles on also go to your full sync, which brings each spec's whole tree into the backlog.

Keep each profile's `id` stable across versions: the user's lists name it. A user can copy a profile and edit the copy, which Ajour keeps on their computer. A copy doesn't follow your updates: when you change a profile someone copied, its connection's Process section says your version changed and offers Compare and Reset. Profiles nobody copied follow your plugin at once.

```json
"connector": {
  "settle": true,
  "processProfiles": [
    {
      "id": "wayfinder",
      "name": "Wayfinder",
      "description": "A map is an issue labelled wayfinder:map. A claimed grilling item is yours; a claimed research item is an agent's.",
      "spec": { "labels": ["wayfinder:map"], "showAs": "Map" },
      "with": [
        { "when": { "labels": ["wayfinder:grilling"], "assignee": "me" }, "with": "you" },
        { "when": { "labels": ["wayfinder:research"], "assignee": "me" }, "with": "agent" }
      ],
      "withChanges": {
        "you": { "assignee": "me" },
        "agent": { "assignee": "me" },
        "nobody": { "assignee": "unassigned" }
      },
      "stateBuckets": { "Open": "notStarted", "Closed": "done" }
    }
  ]
}
```

| Key              | Means                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`             | Required. Lowercase letters, digits and dashes, unique within the plugin. Keep it across versions: the user's turned-on lists name it.                                                                                                                                                                                                                                                                                                                                         |
| `name`           | Required. Up to 60 characters, shown in the Process section.                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `description`    | Optional. Up to 240 characters, shown under the name.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `spec`           | Required. Exactly one of `itemTypes` (source item types), `labels` (source labels) or `treeTop: true` (an item with no parent link and children in Backlog). `showAs` optionally names the spec in the list, such as `"Map"`: Backlog's Group: Spec shows it beside the spec's title.                                                                                                                                                                                          |
| `levels`         | Optional. A spec's children are backlog items and anything deeper is a subitem. `itemTypes` narrows the backlog items and `subitemTypes` the subitems: a child whose type one list leaves out takes the other level when that list names its type. Group: Spec indents rows by their depth in the tree.                                                                                                                                                                        |
| `with`           | Optional. Rules in order, first match wins; no match is nobody. Each `when` may name `labels`, `states`, `assignee` (`me`, `agent`, `someoneElse`, `nobody`), `itemTypes` and `done`; all given must hold, and several values in one are alternatives. `with` is `you`, `agent`, `someoneElse` or `nobody`.                                                                                                                                                                    |
| `withChanges`    | Optional. For each of `agent`, `you` and `nobody`: `addLabels`, `removeLabels`, a `state`, and an `assignee` (`me`, `agent`, `unassigned`, or `unchanged`, the default). Settle's hand-back is the `agent` change.                                                                                                                                                                                                                                                             |
| `reasonMarker`   | Optional. The start of the tracker comment that says why an item is with you, such as `"Needs you:"`.                                                                                                                                                                                                                                                                                                                                                                          |
| `stateBuckets`   | Optional. Source state name (any case) to `notStarted`, `inProgress`, `inReview`, `done` or `dropped`, for up to 50 states. They drive a spec's Spec progress, and the first state in a bucket is the one a spec header offers to move to. They also map the source states the user hasn't mapped in Settings › Workflow, never changing a mapping. A state not named counts by the item's workflow state, which follows its state category.                                   |
| `createAs`       | Optional. Per level (`spec`, `item`, `subitem`): the `itemType` and `labels` an item is created as.                                                                                                                                                                                                                                                                                                                                                                            |
| `handoffPrompts` | Optional. The default handoff prompt for a `spec` and an `item`: a spec's hand off fills the Spec set of the handoff templates, a backlog item's or subitem's the Item set. The user's saved template wins: a Spec prompt they wrote, or an Item prompt they changed from the default. A spec's prompt may list its open items in blocking order with `{{spec.items}}`. Each prompt may use only the handoff slots and the `slug` filter: Ajour refuses the profile otherwise. |

Each With change must give the With it names under the same profile's `with` rules wherever those rules allow it, whatever the item held before: remove the labels that compete with it, and change the assignee when a rule reads it. Ajour applies the change in memory and reads With again before it writes anything, and refuses a change whose result isn't the With it names, with a reason. So where the rules decide by what an item is, as in the example where a research item is an agent's whoever claims it, putting it with you is refused rather than written.

An item outside every spec has no With. A live handoff on an item decides first (Working is the agent, Needs you is the user), then the rules. `assignee: me` needs your sync to name the user as `viewerAssignee` (see [Backlog API](/developers/backlog-api#assignees)); without it, an item assigned to a person matches neither `me` nor `someoneElse`. `assignee: agent` matches the accounts the user picks as agent accounts.

Every key is checked: a misspelt one fails the manifest. Agent accounts are not part of a profile; the user names them per connection, from your `searchAssignees` people. Blocking comes from the tracker's own links, not from a profile. List the catalog feature `process-profiles` in your plugin's `ajour` block so the catalog says the plugin ships them.

## Agent tasks

An agent task is a Markdown prompt that Ajour gives to the user's coding agent, Claude Code, Codex or OpenCode, with the Ajour MCP tools and a Chrome window. Ajour only reads the prompt file. A plugin that declares only `agentTask` runs no code and needs no `entrypoint`.

A task can run once the user has turned on MCP, picked an installed agent in **Settings › Agents**, and filled the task's required settings. Until then, the button is disabled and says what is missing. One task runs at a time.

```json
"capabilities": {
  "agentTask": {
    "tasks": [
      {
        "id": "commit-week",
        "label": "Commit to Workday",
        "placement": "commit-week",
        "prompt": "prompts/commit-week.md",
        "estimateMinutes": 10,
        "weekLink": "{{settings.timesheetUrl}}",
        "settings": [
          { "id": "timesheetUrl", "label": "Workday timesheet URL", "type": "url", "required": true }
        ]
      }
    ]
  }
}
```

| Key               | Type   | Rules                                                                                                                                                                                                                                                                                                                            |
| ----------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | string | Lowercase letters, digits and `-`, up to 63 characters, starting with a letter or digit. Keep it unique in the plugin.                                                                                                                                                                                                           |
| `label`           | string | The button label on the Commit page. 1 to 60 characters.                                                                                                                                                                                                                                                                         |
| `placement`       | string | `commit-week`: a button next to **Mark as committed** on the Commit page. `submit-week`: a button alongside **Submit week**, greyed out like it until every change is committed. Both act on the week on screen.                                                                                                                 |
| `prompt`          | string | Relative path to a Markdown file in the package. A regular file, no symlinks, at most 64 KB.                                                                                                                                                                                                                                     |
| `estimateMinutes` | number | A whole number from 1 to 240: how long a run usually takes. The agent panel uses it to tell a slow run from a stuck one.                                                                                                                                                                                                         |
| `weekLink`        | string | Optional. A URL template for **Open the week in…**, up to 500 characters. Shown only when it fills to an `https:` URL.                                                                                                                                                                                                           |
| `settings`        | array  | Optional. Up to 20 fields with the [connection field](#connection-fields) keys. The user fills them on the plugin's page, under Tasks. Tasks share a setting by its `id`: declare it in each task that uses it.                                                                                                                  |
| `tools`           | array  | Plugin API 4 only, and required there. The Ajour MCP data tools the task's run may use, such as `get_week_changes`, `list_commits` or `list_scheduled_tasks`. A task can't declare `create_scheduled_task` or `delete_scheduled_task`. The run's agent sees only these and the session tools; Ajour refuses a call to any other. |

A `submit-week` task looks the same, such as `"id": "submit-week"`, `"label": "Check Workday and submit"`, `"placement": "submit-week"`, `"prompt": "prompts/submit-week.md"`. Its prompt ends with the `submit_week` tool.

A plugin can declare up to 10 tasks.

The tasks of a plugin share their settings. A setting `id` holds one value for every task that declares it, and the plugin's page asks for it once, with the label, type and default of the first task that declares it. Each task still decides with `required` whether it needs the setting to run.

### Slots

The prompt and `weekLink` can use these slots. A slot Ajour does not know fails the install.

::: v-pre

| Slot                | Value                                                                   |
| ------------------- | ----------------------------------------------------------------------- |
| `{{weekOf}}`        | The ISO date of the week's Monday, such as `2026-10-12`.                |
| `{{sessionId}}`     | The agent session Ajour opened for the run. Empty in `weekLink`.        |
| `{{settings.<id>}}` | The value of the task setting `<id>`, its default, or empty when unset. |

:::

A setting marked `secret` can fill neither the prompt nor `weekLink`. The prompt goes to the agent, and the user opens the week link with a click, to a host the plugin chooses. Ajour refuses to run a task whose prompt uses a secret setting, and a `weekLink` that uses one is not shown: the Commit page says why in its place.

### What the agent gets

Ajour puts its own rules before your prompt. The agent must report in its session, ask the user only when it cannot go on, mark each change as committed once the external tool saved it, and never type a password or a code. Your prompt describes the steps in the external tool. The agent can use the [MCP tools](/app/agents#what-agents-can-do), including `get_week_changes`, which lists the week's added, updated and deleted entries, each with a stable `externalId` and a `version`, and `mark_entries_committed`, which takes each applied change's `entryId` and `version`. Ajour refuses the call when the user changed an entry, or a project or task property it reads, since the agent read it. `get_week_changes` leaves out local time and changes on a task that is Not known yet, and `mark_entries_committed` refuses those. `get_week_status` gives a week's lock state, uncommitted change count, committed hours and pace, with a `version`. `submit_week` takes that `version` and locks the week, which a `submit-week` task calls as its last step. Ajour refuses it when the week changed since the agent read its status.

## Project properties

A plugin can add text fields to every project. A plugin that declares only `projectProperties` runs no code and needs no `entrypoint`.

```json
"capabilities": {
  "projectProperties": {
    "section": "Workday",
    "fields": [
      { "id": "name", "label": "Workday name", "defaultFrom": "fullName" },
      { "id": "code", "label": "Workday code", "defaultFrom": "code" }
    ]
  }
}
```

| Key                    | Rules                                                                    |
| ---------------------- | ------------------------------------------------------------------------ |
| `section`              | The section title. 1 to 60 characters.                                   |
| `fields`               | 1 to 10 fields.                                                          |
| `fields[].id`          | Lowercase letters, digits and `-`, up to 63 characters. Unique.          |
| `fields[].label`       | The row label. 1 to 60 characters.                                       |
| `fields[].defaultFrom` | Optional. `fullName` or `code`: the Ajour project value used as default. |

Fields are plain text, up to 240 characters.

Ajour shows the fields in a section of the project's properties card, titled `section`, collapsed until the user opens it. An empty value shows the default in grey: the project's full name for `fullName`, its code for `code`. Agents read the values in `get_week_changes`, under `projectProperties.<plugin id>.<field id>`, with defaults filled in.

## Task properties

A plugin can add text fields to every task, such as the task your tool knows a task by. A plugin that declares only `taskProperties` runs no code and needs no `entrypoint`.

```json
"capabilities": {
  "taskProperties": {
    "section": "Workday",
    "fields": [
      {
        "id": "task",
        "label": "Workday task",
        "defaultFrom": "name",
        "helpText": "Leave it empty when Workday has a task with this name."
      }
    ]
  }
}
```

| Key                    | Rules                                                           |
| ---------------------- | --------------------------------------------------------------- |
| `section`              | The section title. 1 to 60 characters.                          |
| `fields`               | 1 to 10 fields.                                                 |
| `fields[].id`          | Lowercase letters, digits and `-`, up to 63 characters. Unique. |
| `fields[].label`       | The field label. 1 to 60 characters.                            |
| `fields[].defaultFrom` | Optional. `name`: the task's name is the default.               |
| `fields[].helpText`    | Optional. Shown under the field. 1 to 240 characters.           |

Fields are plain text, up to 240 characters.

Ajour shows the fields in a section of the task editor, titled `section`. A field with `defaultFrom: "name"` holds the name your tool knows the task by. Ajour shows it as **Commits as**: Its own name, Another task… (one of the project's other tasks, picked under it), Not known yet or Local only. The last two clear the field. Ajour keeps their time out of the Commit page and the agent tools, and a project the user made Local only gives no choice. The task list then shows "→ 07 Run" after the task's name, the Commit page shows "as 07 Run", and with your plugin's names the Commit page's lines name the task that way. Other fields are a text box.

Agents read the values in `get_week_changes` and `get_week_status`, under `taskProperties.<plugin id>.<field id>`, with defaults filled in. A task that is not mapped gives its own name.

## Connection fields

Ajour draws the connection form from `connectionFields`, in order. The values reach your plugin as `config`, keyed by `id`.

| Key                  | Type                        | Rules                                                                                                                                                                                                                      |
| -------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                 | string                      | 1 to 120 characters. Keep it unique: values are keyed by it.                                                                                                                                                               |
| `label`              | string                      | The form label. 1 to 120 characters.                                                                                                                                                                                       |
| `type`               | string                      | `text`, `password`, `url`, `select`, `number`, `checkbox` or `typeOverrides`. See [Fields by item type](#fields-by-item-type).                                                                                             |
| `placeholder`        | string                      | Optional. Up to 240 characters. Says what to type, such as "Name this connection", never an example value or a default. Ajour shows it in italics in an empty field.                                                       |
| `helpText`           | string                      | Optional. Shown under the field. Up to 500 characters.                                                                                                                                                                     |
| `required`           | boolean                     | Defaults to `false`.                                                                                                                                                                                                       |
| `secret`             | boolean                     | Defaults to `false`. See below.                                                                                                                                                                                            |
| `defaultValue`       | string, number or boolean   | Optional.                                                                                                                                                                                                                  |
| `options`            | array of `{ value, label }` | For `select`. Up to 50.                                                                                                                                                                                                    |
| `min`, `max`, `step` | number                      | Optional, for `number`.                                                                                                                                                                                                    |
| `overrides`          | array of field IDs          | For `typeOverrides` only. 1 to 4 IDs of `text` connection fields that aren't secret.                                                                                                                                       |
| `capability`         | string                      | Optional. `connector`, `codeHost`, `calendar`, `team`, `projectSource` or `timeSync`: the capability the field configures. The form hides the field, and skips its required check, while the user has that capability off. |

Values are strings, numbers or booleans. Strings are at most 4,000 characters. Without a `defaultValue`, a checkbox starts unchecked, a number at `min` or 0, and other fields empty.

### Fields by item type

A `typeOverrides` field lets each item type use other text fields than the connection's own. For example, a connection names Effort as its original estimate field, and Tasks use Original Estimate instead. `overrides` lists the text fields a type can replace.

```json
{
  "id": "estimateFieldsByType",
  "label": "By work item type",
  "type": "typeOverrides",
  "capability": "connector",
  "overrides": ["originalEstimateFieldName", "remainingEstimateFieldName"]
}
```

The form shows the field under Field mapping, with its label as a heading and its `helpText` under it. It lists one row per item type in the connection's synced items, with the item count, and one input per overridden field. An empty input means the type uses the connection's field. The user can add a type by name, and remove a type that has no synced items. A new connection shows no types until its first sync.

Your plugin receives a JSON text, `{ "<type name>": { "<field id>": "<text>" } }`, with only the filled inputs, or `""` for none. Read it with `parseTypeOverrides` from the SDK, and look up a type's text with `typeOverrideFor`, which matches type names in any case. Check the texts in `validateConnection` and return the value in `normalizedConfig`.

With `connector.itemTypes`, each row also shows the type's icon, its inputs suggest the type's fields, and a type that lacks the connection's field says so and proposes one. **Add a type** then offers your other types. See [describeItemTypes](/developers/backlog-api#describeitemtypes).

A `typeOverrides` field can't be `secret` or `required`, and it belongs in `connectionFields` only. An Ajour that doesn't know this field type refuses to install the plugin.

### Secret fields

A field with `secret: true` belongs to Ajour. It is never sent back to the form after it is saved: the form shows its state (Saved, Token rejected and so on), with Replace and Remove. If the user edits the connection and leaves the field as it is, Ajour keeps the saved value. Your plugin never receives it, not even its own, and can't return one: the broker attaches it to your requests, as `network.auth` says.

::: warning Secrets sit in the vault
Ajour keeps secret fields in a vault file encrypted by the operating system, and refuses to save one when the computer can't encrypt. Anything on the same computer that runs as the same user is outside what Ajour guards against. Tell users which permissions your plugin needs, so they can give a token no more than that.
:::

### Reserved fields

Ajour handles these field IDs itself. Declare the ones that apply, so the form shows them with your labels.

| ID                        | Type     | Meaning                                                                                                                                                          |
| ------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `label`                   | text     | Required. The connection's name in Ajour.                                                                                                                        |
| `tenantLabel`             | text     | Required. The account, site or client, shown next to the label.                                                                                                  |
| `autoSync`                | checkbox | Sync backlog items on a timer while Ajour is open, straight into the backlog. Defaults to `false`.                                                               |
| `autoSyncIntervalMinutes` | number   | Minutes between automatic syncs, 1 to 1440. Defaults to 15. A team syncs on it whenever **Projects** is on.                                                      |
| `pullRequestAutoSync`     | checkbox | Sync pull requests on the timer. Without this field, pull requests follow `autoSync`.                                                                            |
| `agentAccess`             | select   | Do not declare it. Ajour adds **Agent access** to a plugin with comments or that writes descriptions, state, priority or titles, and drops a field with this ID. |
| `allowLossyConversion`    | checkbox | Do not declare it. Ajour adds **Allow lossy conversion** to a plugin that writes descriptions, and drops a field with this ID.                                   |

Ajour removes these from `config` before it calls your plugin, and from the `normalizedConfig` you return. The first four reach you as properties of the [connection](/developers/backlog-api#types) instead.

### Imported task icon

A backlog plugin can also declare a `taskIconDisplayMode` select field. Ajour reads it to decide which icon an imported item shows:

| Value      | Icon                                                           |
| ---------- | -------------------------------------------------------------- |
| `always`   | Always the plugin's icon. The default.                         |
| `fallback` | The item's project icon, or the plugin's icon with no project. |
| `never`    | The item's project icon, never the plugin's.                   |

## API 4 access declarations

`network` declares the base address, auth scheme, endpoints and request headers.
`connectionAccess` declares choices that gate operations and endpoints.
`runtime` declares `start` and the default memory ceiling. Secret fields go
to Ajour's vault and never reach plugin code. `validateConnection` receives
the connection with only non-secret `config`, rather than a raw settings map.
An agent task must declare its `tools`. Team sync is paused on API 3.

### Saved connections upgrade with the plugin

A connection saved on API 3 keeps its label, settings and tracked items when its plugin moves to API 4; the user pastes nothing again, because secrets already sit in the vault. Ajour changes a saved value only where API 4 can't express what API 3 accepted. The one case today is the official GitHub plugin: an address whose host is `github.com` or `www.github.com`, in any scheme, case, port or path, becomes `https://github.com`, once, when Ajour first loads its state at the version that runs only API 4. An API 4 manifest can match a derived host only against the saved host or its subdomains, and the broker keeps the scheme the user saved, so `www.github.com` and `http://github.com` could not reach `api.github.com` otherwise. Plan the same for your plugin: if API 4 can't reach a saved form, tell the Ajour maintainers; the plugin itself can't rewrite a saved address.

See the typed `PluginApi4Manifest` contract in `packages/plugin-sdk` and
[Runtime](/developers/runtime). G2 remains best effort within allowed access.
