// A realistic workspace for screenshots and measurements, written into
// localStorage before the app loads. `large` adds 600 backlog items and
// 1,800 entries, the workspace the performance budgets in docs/agents/code-standards.md are measured on.
// Its items are 10 Azure DevOps specs (Features) of 60 items each, PBIs with
// some Tasks below them, the last spec one chain 59 deep, and a turned-on
// Feature → PBI → Task profile (#1075, with state buckets for the spec
// headers' Spec progress, #1078), with blocking links between the PBIs of a
// spec and between the Tasks of a PBI for its blocking order (#1080), so
// the first spec's page (big-0) lists 59 items on its Items tab;
// `empty` leaves storage clear, as on a fresh install. `now`, in Unix
// milliseconds, places the workspace around that time instead of the clock's.
export function seedScript(options = {}) {
  return `(() => {
  const options = ${JSON.stringify(options)};
  const now = options.now === undefined ? new Date() : new Date(options.now);
  const iso = (d) => [d.getFullYear(), String(d.getMonth()+1).padStart(2,"0"), String(d.getDate()).padStart(2,"0")].join("-");
  const dayOffset = (n) => { const d = new Date(now); d.setDate(d.getDate()+n); return iso(d); };
  const today = iso(now);
  const dow = (now.getDay()+6)%7;
  const monday = (n) => dayOffset(n - dow);
  const h = (x) => Math.round(x*3600000);
  const t0 = now.getTime();
  const projects = [
    { _id:"p-atlas", name:"Atlas platform", displayName:"Atlas platform", code:"ATL", color:"#2563eb", icon:{kind:"preset",name:"dot"}, status:"active", tasks:[
      { _id:"t-atlas-dev", name:"Development", status:"active", createdAt:t0-9e6, billable:true, budgetMs:h(120), pinnedSlot:"1" },
      { _id:"t-atlas-review", name:"Code review", status:"active", createdAt:t0-8e6, billable:true, pinnedSlot:"2" },
      { _id:"t-atlas-meet", name:"Meetings", status:"active", createdAt:t0-7e6, billable:false },
    ]},
    { _id:"p-harbor", name:"Harbor mobile", displayName:"Harbor mobile", code:"HRB", color:"#d97706", icon:{kind:"preset",name:"dot"}, status:"active", tasks:[
      { _id:"t-harbor-dev", name:"Development", status:"active", createdAt:t0-6e6, billable:true, budgetMs:h(40) },
      { _id:"t-harbor-qa", name:"QA and release", status:"active", createdAt:t0-5e6, billable:true },
    ]},
    { _id:"p-internal", name:"Internal", displayName:"Internal", code:"INT", color:"#059669", icon:{kind:"preset",name:"dot"}, status:"active", tasks:[
      { _id:"t-int-admin", name:"Admin", status:"active", createdAt:t0-4e6, billable:false, pinnedSlot:"3" },
      { _id:"t-int-learning", name:"Learning", status:"active", createdAt:t0-3e6, billable:false },
    ]},
    { _id:"p-old", name:"Legacy CRM", displayName:"Legacy CRM", code:"CRM", color:"#7c3aed", icon:{kind:"preset",name:"dot"}, status:"archived", tasks:[
      { _id:"t-old-dev", name:"Maintenance", status:"archived", createdAt:t0-2e7, archivedAt:t0-1e7 },
    ]},
  ];
  const workflowStates = [
    { _id:"ws-todo", name:"To do", color:"#9ca3af", createdAt:1 },
    { _id:"ws-doing", name:"In progress", color:"#d97706", createdAt:2 },
    { _id:"ws-review", name:"In review", color:"#2563eb", createdAt:3 },
    { _id:"ws-done", name:"Done", color:"#059669", done:true, createdAt:4 },
  ];
  const wi = (id, title, extra) => ({ _id:id, title, status:"active", source:"manual", createdAt:t0-1e6, ...extra });
  const ado = (id, type, key, label) => ({ source:"azure_devops", sourceId:id, sourceExternalId:id, sourceConnectionId:"ado-work", sourceConnectionLabel:"Contoso", sourceProjectName:"Atlas", sourceWorkItemType:type, sourceStatusKey:key, sourceStatusLabel:label, sourceUrl:"https://dev.azure.com/contoso/atlas/_workitems/edit/"+id });
  const workItems = [
    wi("w1","Fix export rounding on half-hour entries",{ priority:1, workflowStateId:"ws-doing", projectId:"p-atlas", taskId:"t-atlas-dev", originalEstimateHours:4, remainingEstimateHours:1.5, completedEstimateHours:2.5, ...ado("48213","Bug","active","Active") }),
    wi("w2","Week grid: keyboard editing of cells",{ priority:2, workflowStateId:"ws-doing", projectId:"p-atlas", taskId:"t-atlas-dev", originalEstimateHours:8, remainingEstimateHours:5, completedEstimateHours:3, description:["As someone filling in a week, I want to move between Grid cells with the keyboard and type hours without the mouse.", "", "## Acceptance criteria", "", "- Arrow keys move between cells; Tab moves to the next row.", "- Typing a digit starts editing the focused cell, and Enter saves it.", "- Escape cancels the edit and puts the old value back.", "", "Out of scope: copying a cell to the rest of its row."].join(String.fromCharCode(10)), ...ado("48190","User Story","active","Active") }),
    wi("w2a","Arrow keys between cells",{ priority:2, workflowStateId:"ws-done", status:"archived", archivedAt:t0-2e5, parentWorkItemId:"w2", hierarchyLevel:1, projectId:"p-atlas", taskId:"t-atlas-dev", remainingEstimateHours:0, originalEstimateHours:2, completedEstimateHours:2 }),
    wi("w2b","Type a digit to edit hours",{ priority:2, workflowStateId:"ws-todo", parentWorkItemId:"w2", hierarchyLevel:1, projectId:"p-atlas", taskId:"t-atlas-dev", remainingEstimateHours:3, originalEstimateHours:3 }),
    wi("w3","Review PR: connector worker timeouts",{ priority:2, workflowStateId:"ws-review", projectId:"p-atlas", taskId:"t-atlas-review", remainingEstimateHours:1, originalEstimateHours:1 }),
    wi("w4","Harbor: offline sync conflict dialog",{ priority:3, workflowStateId:"ws-todo", projectId:"p-harbor", taskId:"t-harbor-dev", originalEstimateHours:6, remainingEstimateHours:6, source:"jira", sourceId:"HRB-412", sourceConnectionId:"jira-work", sourceConnectionLabel:"Jira Cloud", sourceProjectName:"Harbor", sourceWorkItemType:"Story", sourceStatusKey:"todo", sourceStatusLabel:"To Do", sourceUrl:"https://contoso.atlassian.net/browse/HRB-412" }),
    wi("w5","Release notes for 1.4",{ priority:3, workflowStateId:"ws-todo", projectId:"p-harbor", taskId:"t-harbor-qa", remainingEstimateHours:2, originalEstimateHours:2 }),
    wi("w6","Update expense policy doc",{ priority:4, workflowStateId:"ws-todo", projectId:"p-internal", taskId:"t-int-admin" }),
    wi("w7","Read the new OKLCH color guide",{ workflowStateId:"ws-todo", projectId:"p-internal", taskId:"t-int-learning", remainingEstimateHours:1 }),
    wi("w8","Investigate flaky nightly build",{ priority:2, workflowStateId:"ws-todo", projectId:"p-atlas", taskId:"t-atlas-dev", snoozedUntil:t0+26*3600000, remainingEstimateHours:3, originalEstimateHours:3, ...ado("48301","Bug","new","New") }),
    wi("w9","Waiting on design: settings icons",{ priority:3, status:"settled", settledAt:t0-2*86400000, workflowStateId:"ws-review", projectId:"p-atlas", taskId:"t-atlas-dev", ...ado("48102","Task","resolved","Resolved") }),
    wi("w10","Migrate CI to Node 26",{ priority:3, status:"archived", archivedAt:t0-3*86400000, workflowStateId:"ws-done", projectId:"p-internal", taskId:"t-int-admin", originalEstimateHours:4, completedEstimateHours:4, remainingEstimateHours:0 }),
  ];
  const e = (id, date, pid, tid, label, note, hrs, extra={}) => ({ _id:id, localDate:date, projectId:pid, taskId:tid, label, note, durationMs:h(hrs), sourceBlockIds:[], committedAt:t0-5e5, ...extra });
  // A committed copy of the entry's values. "changes" makes the copy differ, so the entry shows as updated.
  const committed = (entry, at, changes = {}) => ({ ...entry, commit: { at, localDate: entry.localDate, projectId: entry.projectId, taskId: entry.taskId, note: entry.note, durationMs: entry.durationMs, ...changes } });
  const timesheetEntries = [
    committed(e("e1", monday(0), "p-atlas","t-atlas-dev","Development","Export rounding spike", 3.5, {workItemId:"w1"}), t0-4e5),
    committed(e("e2", monday(0), "p-atlas","t-atlas-meet","Meetings","Sprint planning", 1), t0-4e5, { durationMs: h(0.5) }),
    committed(e("e3", monday(0), "p-internal","t-int-admin","Admin","Expense report", 0.5), t0-4e5),
    committed(e("e4", monday(0), "p-harbor","t-harbor-dev","Development","Conflict dialog scaffolding", 2.5, {workItemId:"w4"}), t0-4e5),
    e("e5", monday(1), "p-atlas","t-atlas-dev","Development","Week grid keyboard editing", 4, {workItemId:"w2"}),
    e("e6", monday(1), "p-atlas","t-atlas-review","Code review","Worker timeouts PR", 1.5, {workItemId:"w3"}),
    e("e7", monday(1), "p-atlas","t-atlas-meet","Meetings","1:1 with Sam", 0.5),
    e("e8", monday(1), "p-harbor","t-harbor-qa","QA and release","Smoke test 1.4 RC1", 1.5),
    e("e9", today, "p-atlas","t-atlas-dev","Development","Export rounding: fixed half-hour case", 2, {workItemId:"w1"}),
    e("e10", today, "p-atlas","t-atlas-meet","Meetings","Standup", 0.25),
    e("e11", today, "p-internal","t-int-learning","Learning","OKLCH guide", 0.75, {workItemId:"w7"}),
    committed(e("e12", monday(-7), "p-atlas","t-atlas-dev","Development","Last week carry-over", 6), t0-8e5),
    committed(e("e13", monday(-6), "p-atlas","t-atlas-dev","Development","", 7.5), t0-8e5),
    committed(e("e14", monday(-5), "p-harbor","t-harbor-dev","Development","", 8), t0-8e5),
    committed(e("e15", monday(-4), "p-atlas","t-atlas-review","Code review","", 4), t0-8e5),
    committed(e("e16", monday(-4), "p-internal","t-int-admin","Admin","", 3.5), t0-8e5),
    committed(e("e17", monday(-3), "p-atlas","t-atlas-dev","Development","", 6.5), t0-8e5),
  ];
  if (options.large) {
    const states = ["ws-todo", "ws-doing", "ws-review"];
    const tasks = [["p-atlas","t-atlas-dev"],["p-harbor","t-harbor-dev"],["p-internal","t-int-admin"]];
    // 10 specs of 60: each block's first item is the Feature, then PBIs
    // under it, every fourth item a Task under the PBI before it. The last
    // block is one chain, each item under the one before it.
    let pbi = "";
    let lastPbi = "";
    let lastTask = "";
    for (let i = 0; i < 600; i += 1) {
      const [pid, tid] = tasks[i % 3];
      const sourceId = String(90000 + i);
      const spec = i % 60 === 0;
      const chain = !spec && i >= 540;
      const task = chain ? i > 541 : !spec && i % 4 === 0 && pbi !== "";
      const type = spec ? "Feature" : task ? "Task" : "Product Backlog Item";
      const parentSourceId = spec ? undefined : chain ? String(90000 + i - 1) : task ? pbi : String(90000 + i - (i % 60));
      // Two of three PBIs wait on the PBI before them, each Task on the Task
      // before it under the same PBI, and a few on an item not synced.
      const blockedBy = chain || spec ? [] : task ? (lastTask ? [lastTask] : []) : lastPbi && i % 3 !== 0 ? [lastPbi] : [];
      if (!spec && !chain && i % 97 === 5) blockedBy.push("88888");
      if (!spec && !task) { pbi = sourceId; lastPbi = chain ? "" : sourceId; lastTask = ""; }
      if (task && !chain) lastTask = sourceId;
      if (spec) { pbi = ""; lastPbi = ""; lastTask = ""; }
      workItems.push(wi("big-" + i, "Work item " + i + ": " + ["refactor","fix","review","write","test"][i % 5] + " the " + ["sync","export","grid","dock","palette"][i % 5], { priority: (i % 4) + 1, workflowStateId: states[i % 3], projectId: pid, taskId: tid, remainingEstimateHours: (i % 8) + 1, originalEstimateHours: (i % 8) + 2, createdAt: t0 - 1e6 - i * 1000, ...ado(sourceId, type, "active", "Active"), ...(parentSourceId ? { parentSourceId } : {}), ...(blockedBy.length > 0 ? { blockedBy } : {}) }));
    }
    for (let i = 0; i < 1800; i += 1) {
      const [pid, tid] = tasks[i % 3];
      timesheetEntries.push(committed(e("big-e-" + i, dayOffset(-(Math.floor(i / 6) + 1)), pid, tid, "Development", "Entry " + i, 0.5 + (i % 4) * 0.5), t0 - 9e5));
    }
  }
  const timers = options.running === false ? [] : [ { _id:"timer-1", startedAt:t0-47*60000, localDate:today, workItemId:"w1", projectId:"p-atlas", taskId:"t-atlas-dev", note:"Export rounding: edge cases", accumulatedDurationMs:0 } ];
  // Capacity targets persist in milliseconds per weekday.
  const h8 = 8 * 3600000;
  const userPreferences = { themeMode: options.theme || "light", updateTrack:"stable", projectDataShapeId:"default", weeklyTimeViewStyle: options.weekStyle || "grid", weeklyCapacityTargets:{ monday:h8, tuesday:h8, wednesday:h8, thursday:h8, friday:h8, saturday:0, sunday:0 }, warnWhenOverCapacity:true, warnWhenSubmittingUnderCapacity:true, closeParentSubitems:"ask" };
  localStorage.clear();
  // An empty workspace: nothing persisted, so the app starts as on a fresh install.
  if (options.empty) return;
  const timesheetTombstones = [{ entryId: "e0", commit: { at: t0 - 4e5, localDate: monday(0), projectId: "p-atlas", taskId: "t-atlas-meet", note: "Sprint retro", durationMs: h(0.5) } }];
  // A store this version wrote holds its revision inside the state and in the
  // hint key; without them the first write reloads the state once.
  // The large workspace's specs read through a turned-on profile, kept as
  // the user's copy so no plugin needs to ship it. Its With rules put Tasks
  // with the user and PBIs with an agent, so rows show You and Agent and
  // every PBI and spec header counts "n need you" (#1079). Its With
  // changes let the Tasks with the user offer Reply and hand back (#1083).
  const featureProfile = { id:"feature-pbi-task", name:"Feature → PBI → Task", spec:{ itemTypes:["Feature"] }, levels:{ subitemTypes:["Task"] }, with:[{ when:{ itemTypes:["Task"] }, with:"you" }, { when:{ itemTypes:["Product Backlog Item"] }, with:"agent" }], withChanges:{ you:{ assignee:"me" }, agent:{ assignee:"unassigned" }, nobody:{ assignee:"unassigned" } }, stateBuckets:{ New:"notStarted", Active:"inProgress", Resolved:"inReview", Closed:"done", Removed:"dropped" } };
  const processProfiles = options.large ? { "ado-work": { profileIds:["copy:feature-pbi-task"], copies:[{ from:"feature-pbi-task", base:featureProfile, profile:{ ...featureProfile, id:"copy:feature-pbi-task" } }] } } : undefined;
  localStorage.setItem("ajour.local-state.v2", JSON.stringify({ projects, workflowStates, workItems, timesheetEntries, timesheetTombstones, timers, userPreferences, ...(processProfiles ? { processProfiles } : {}), revision: "seed" }));
  localStorage.setItem("ajour.local-state.revision", "seed");
  if (options.backlogLayout || options.backlogGrouping) localStorage.setItem("ajour.backlog-view", JSON.stringify({ ...(options.backlogLayout ? { layout: options.backlogLayout } : {}), ...(options.backlogGrouping ? { grouping: options.backlogGrouping } : {}) }));
  if (options.sidebar) localStorage.setItem("ajour.app-sidebar", options.sidebar);
  // The sidebar's per-device layout, such as { grouping: "project" }.
  if (options.sidebarLayout) localStorage.setItem("ajour.sidebar-layout", JSON.stringify(options.sidebarLayout));
  // A returning user: the unmapped count is the one seen last visit, so the
  // Backlog shows it quiet, not as news.
  localStorage.setItem("ajour.backlog-unmapped-seen", "4");
})()`;
}

/** The plugin overview the mocked API returns: plugins on, nothing connected. */
export const emptyPluginsOverview = {
  pluginsEnabled: true,
  plugins: [],
  connectionGroups: [],
  totalPendingImportCount: 0,
  totalSelectedImportCount: 0,
};
