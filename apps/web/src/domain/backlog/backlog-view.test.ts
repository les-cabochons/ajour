import { describe, expect, it } from "vitest";
import {
  ARCHIVED_STATE_FILTER,
  DEFAULT_BACKLOG_VIEW_SETTINGS as defaults,
  groupBacklogItems,
  isBacklogReorderPeer,
  orderBacklogItems,
  selectBacklogViewItems,
  splitBacklogShelves,
  getDisplaySettingsHiding,
  getFilterFieldsHiding,
  getNewItemFilterPreset,
} from "./backlog-view";
import type { LocalAppState, LocalWorkItem } from "@/domain/local-state";
import { DEFAULT_PROJECT_ICON } from "@/domain/projects/project-icon";
import { readProcess } from "@/domain/backlog/process-profiles";
const now = 1000000000;
const item = (
  _id: string,
  patch: Partial<LocalWorkItem> = {},
): LocalWorkItem => ({
  _id,
  title: _id,
  status: "active",
  source: "manual",
  createdAt: 1,
  ...patch,
});
const workflowStates = [
  { _id: "todo", name: "To do", color: "#000000", createdAt: 1 },
  { _id: "done", name: "Done", color: "#000000", createdAt: 1, done: true },
];
const projects: LocalAppState["projects"] = ["p", "q", "archived"].map(
  (_id) => ({
    _id,
    name: _id,
    status: _id === "archived" ? "archived" : "active",
    icon: DEFAULT_PROJECT_ICON,
    color: "#000000",
    tasks: [],
  }),
);
describe("backlog view selection", () => {
  const workItems = [
    item("active"),
    item("settled", { status: "settled" }),
    item("recent", {
      status: "archived",
      workflowStateId: "done",
      archivedAt: now - 1,
    }),
    item("old", { status: "archived", workflowStateId: "done", archivedAt: 1 }),
    item("missing", {
      status: "archived",
      workflowStateId: "done",
      archivedByMissingSync: true,
      archivedAt: now - 1,
    }),
    item("child", { parentWorkItemId: "active", workflowStateId: "todo" }),
  ];
  const state = { workItems, workflowStates, projects };
  it("shows recent done items and standalone subitems with active and settled items", () => {
    expect(
      selectBacklogViewItems(state, defaults, [], { now }).map((i) => i._id),
    ).toEqual(["active", "settled", "recent", "child"]);
  });
  it("supports all and none done windows while missing-sync archives need the Archived filter", () => {
    expect(
      selectBacklogViewItems(state, { ...defaults, doneWindow: "all" }, [], {
        now,
      }).map((i) => i._id),
    ).toEqual(["active", "settled", "recent", "old", "child"]);
    expect(
      selectBacklogViewItems(
        state,
        {
          ...defaults,
          doneWindow: "none",
          showSettled: false,
          showSubitems: false,
        },
        [],
        { now },
      ).map((i) => i._id),
    ).toEqual(["active"]);
  });
  it("shows every archived item under the Archived state filter", () => {
    const archived = { field: "state" as const, value: ARCHIVED_STATE_FILTER };
    expect(
      selectBacklogViewItems(
        state,
        { ...defaults, doneWindow: "none" },
        [archived],
        { now },
      ).map((i) => i._id),
    ).toEqual(["recent", "old", "missing"]);
    expect(
      selectBacklogViewItems(
        state,
        defaults,
        [archived, { field: "state", value: "todo" }],
        { now },
      ).map((i) => i._id),
    ).toEqual(["recent", "old", "missing", "child"]);
  });
  it("keeps to the user's own work when asked, except settled items (#1154)", () => {
    const mine = new Set(["active", "recent"]);
    expect(
      selectBacklogViewItems(state, defaults, [], {
        now,
        isUsers: (workItem) => mine.has(workItem._id),
      }).map((i) => i._id),
    ).toEqual(["active", "settled", "recent"]);
  });
  it("uses OR within a property and AND between properties", () => {
    const state = {
      workflowStates,
      projects,
      workItems: [
        item("a", { priority: 1, projectId: "p" }),
        item("b", { priority: 2, projectId: "p" }),
        item("c", { priority: 1, projectId: "q" }),
      ],
    };
    expect(
      selectBacklogViewItems(
        state,
        defaults,
        [
          { field: "priority", value: "1" },
          { field: "priority", value: "2" },
          { field: "project", value: "p" },
        ],
        { now },
      ).map((i) => i._id),
    ).toEqual(["a", "b"]);
  });
  it.each([
    { values: [""], expected: ["missing", "unknown"] },
    { values: ["todo"], expected: ["known"] },
    { values: ["", "todo"], expected: ["missing", "unknown", "known"] },
    { values: ["deleted"], expected: [] },
  ])("filters resolved workflow states for $values", ({ values, expected }) => {
    const state = {
      workflowStates,
      projects,
      workItems: [
        item("missing"),
        item("unknown", { workflowStateId: "deleted" }),
        item("known", { workflowStateId: "todo" }),
      ],
    };
    expect(
      selectBacklogViewItems(
        state,
        defaults,
        values.map((value) => ({ field: "state" as const, value })),
        { now },
      ).map((workItem) => workItem._id),
    ).toEqual(expected);
  });
  it.each([
    { values: [""], expected: ["missing", "unknown"] },
    { values: ["p"], expected: ["known"] },
    { values: ["", "p"], expected: ["missing", "unknown", "known"] },
    { values: ["deleted"], expected: [] },
    { values: ["archived"], expected: ["archived-project"] },
  ])("filters resolved projects for $values", ({ values, expected }) => {
    const state = {
      workflowStates,
      projects,
      workItems: [
        item("missing"),
        item("unknown", { projectId: "deleted" }),
        item("known", { projectId: "p" }),
        item("archived-project", { projectId: "archived" }),
      ],
    };
    expect(
      selectBacklogViewItems(
        state,
        defaults,
        values.map((value) => ({ field: "project" as const, value })),
        { now },
      ).map((workItem) => workItem._id),
    ).toEqual(expected);
  });
  it.each([
    {
      values: [""],
      expected: [
        "missing",
        "unknown",
        "wrong-project",
        "unknown-project",
        "no-project",
      ],
    },
    { values: ["p-task"], expected: ["known"] },
    { values: ["q-task"], expected: ["other-known"] },
    { values: ["deleted"], expected: [] },
    { values: ["archived-task"], expected: ["archived-assignment"] },
    {
      values: ["", "p-task"],
      expected: [
        "missing",
        "unknown",
        "wrong-project",
        "unknown-project",
        "no-project",
        "known",
      ],
    },
  ])(
    "filters tasks within their assigned project for $values",
    ({ values, expected }) => {
      const state = {
        workflowStates,
        projects: projects.map((project) => ({
          ...project,
          tasks: [
            {
              _id: `${project._id}-task`,
              name: "Task",
              status: project.status,
              createdAt: 1,
            },
          ],
        })),
        workItems: [
          item("missing", { projectId: "p" }),
          item("unknown", { projectId: "p", taskId: "deleted" }),
          item("wrong-project", { projectId: "p", taskId: "q-task" }),
          item("unknown-project", { projectId: "deleted", taskId: "p-task" }),
          item("no-project", { taskId: "p-task" }),
          item("known", { projectId: "p", taskId: "p-task" }),
          item("other-known", { projectId: "q", taskId: "q-task" }),
          item("archived-assignment", {
            projectId: "archived",
            taskId: "archived-task",
          }),
        ],
      };
      expect(
        selectBacklogViewItems(
          state,
          defaults,
          values.map((value) => ({ field: "task" as const, value })),
          { now },
        ).map((workItem) => workItem._id),
      ).toEqual(expected);
    },
  );
  it("filters running entries, zero estimates, and source connections", () => {
    const state = {
      workflowStates,
      projects,
      workItems: [
        item("a", { sourceConnectionId: "c", completedEstimateHours: 0 }),
        item("b"),
      ],
    };
    expect(
      selectBacklogViewItems(
        state,
        defaults,
        [
          { field: "connection", value: "c" },
          { field: "running", value: "yes" },
          { field: "hasEstimate", value: "yes" },
        ],
        { now, runningWorkItemId: "a" },
      ).map((i) => i._id),
    ).toEqual(["a"]);
  });
});
describe("the Settled and Done shelves", () => {
  const items = [
    item("open"),
    item("earlier", { status: "archived", archivedAt: 10 }),
    item("settled first", { status: "settled", settledAt: 5 }),
    item("latest", { status: "archived", archivedAt: 20 }),
    item("settled last", { status: "settled", settledAt: 15 }),
  ];
  it("takes settled and archived items out of the groups, latest first", () => {
    const { grouped, settled, done } = splitBacklogShelves(items, []);
    expect(grouped.map((i) => i._id)).toEqual(["open"]);
    expect(settled.map((i) => i._id)).toEqual([
      "settled last",
      "settled first",
    ]);
    expect(done.map((i) => i._id)).toEqual(["latest", "earlier"]);
  });
  it("keeps archived items in their groups when asked, as on the state board", () => {
    const { grouped, settled, done } = splitBacklogShelves(items, [], {
      doneInGroups: true,
    });
    expect(grouped.map((i) => i._id)).toEqual(["open", "earlier", "latest"]);
    expect(settled.map((i) => i._id)).toEqual([
      "settled last",
      "settled first",
    ]);
    expect(done).toEqual([]);
  });
  it("keeps settled items in the list's order when asked, as under With: You", () => {
    const { grouped, settled, done } = splitBacklogShelves(items, [], {
      settledInGroups: true,
    });
    expect(grouped.map((i) => i._id)).toEqual([
      "open",
      "settled first",
      "settled last",
    ]);
    expect(settled).toEqual([]);
    expect(done.map((i) => i._id)).toEqual(["latest", "earlier"]);
  });
  it("has no shelves under the Archived state filter, where the page is the archive", () => {
    const { grouped, settled, done } = splitBacklogShelves(items, [
      { field: "state", value: ARCHIVED_STATE_FILTER },
    ]);
    expect(grouped).toEqual(items);
    expect(settled).toEqual([]);
    expect(done).toEqual([]);
  });
});
describe("backlog ordering and grouping", () => {
  const items = [
    item("z", { priority: 2, createdAt: 2 }),
    item("a", { priority: 2, createdAt: 3, remainingEstimateHours: 0 }),
    item("b", { priority: 1 }),
    item("c"),
  ];
  it("keeps the custom order within priority levels and places missing priorities last", () => {
    expect(
      orderBacklogItems(items, items, "priority_asc").map((i) => i._id),
    ).toEqual(["b", "z", "a", "c"]);
  });
  it("preserves the persisted descending priority order with No priority first", () => {
    expect(
      orderBacklogItems(items, items, "priority_desc").map((i) => i._id),
    ).toEqual(["c", "z", "a", "b"]);
  });
  describe("which items a move reorders among", () => {
    const high = item("high", { priority: 2 });
    const otherHigh = item("other-high", { priority: 2 });
    const medium = item("medium", { priority: 3 });
    const highSubitem = item("high-subitem", {
      priority: 2,
      parentWorkItemId: "high",
    });
    const unprioritized = item("unprioritized");

    it("moves top-level items among each other under Custom, whatever their level", () => {
      expect(isBacklogReorderPeer("custom", high, medium)).toBe(true);
      expect(isBacklogReorderPeer("custom", high, high)).toBe(true);
      expect(isBacklogReorderPeer("custom", highSubitem, highSubitem)).toBe(
        false,
      );
      expect(isBacklogReorderPeer("custom", high, highSubitem)).toBe(false);
    });

    it.each(["priority_asc", "priority_desc"] as const)(
      "moves items within their level under %s, subitems included",
      (ordering) => {
        expect(isBacklogReorderPeer(ordering, high, otherHigh)).toBe(true);
        expect(isBacklogReorderPeer(ordering, highSubitem, high)).toBe(true);
        expect(isBacklogReorderPeer(ordering, high, medium)).toBe(false);
        expect(isBacklogReorderPeer(ordering, high, unprioritized)).toBe(false);
        expect(
          isBacklogReorderPeer(ordering, unprioritized, item("none")),
        ).toBe(true);
      },
    );

    it.each(["created", "remaining", "title"] as const)(
      "moves nothing under %s",
      (ordering) => {
        expect(isBacklogReorderPeer(ordering, high, high)).toBe(false);
        expect(isBacklogReorderPeer(ordering, high, otherHigh)).toBe(false);
      },
    );
  });
  it("orders by newest creation, title, or remaining estimate with absent estimates last", () => {
    expect(
      orderBacklogItems(items, items, "created").map((i) => i._id),
    ).toEqual(["a", "z", "b", "c"]);
    expect(orderBacklogItems(items, items, "title").map((i) => i._id)).toEqual([
      "a",
      "b",
      "c",
      "z",
    ]);
    expect(
      orderBacklogItems(items, items, "remaining").map((i) => i._id),
    ).toEqual(["a", "z", "b", "c"]);
  });
  it("keeps empty workflow columns for drops and groups unknown states under No state", () => {
    const groups = groupBacklogItems(
      { workflowStates, projects: [] },
      [item("a", { workflowStateId: "unknown" })],
      "state",
      { keepEmpty: true },
    );
    expect(groups.map((g) => g.label)).toEqual(["No state", "To do", "Done"]);
    expect(groups[0]?.items[0]?._id).toBe("a");
    expect(
      groupBacklogItems({ workflowStates, projects: [] }, [], "state", {
        keepEmpty: true,
      }).map((g) => g.label),
    ).toEqual(["To do", "Done"]);
  });
  it("keeps assigned archived projects marked while omitting empty archived projects", () => {
    const groups = groupBacklogItems(
      {
        workflowStates,
        projects: [
          {
            _id: "active",
            name: "Active project",
            icon: DEFAULT_PROJECT_ICON,
            color: "#000000",
            status: "active",
            tasks: [],
          },
          {
            _id: "archived",
            name: "Archived project",
            icon: DEFAULT_PROJECT_ICON,
            color: "#000000",
            status: "archived",
            tasks: [],
          },
          {
            _id: "empty",
            name: "Empty archived project",
            icon: DEFAULT_PROJECT_ICON,
            color: "#000000",
            status: "archived",
            tasks: [],
          },
        ],
      },
      [item("assigned", { projectId: "archived" }), item("unassigned")],
      "project",
      { keepEmpty: true },
    );
    expect(groups).toMatchObject([
      { kind: "project", projectId: "active", archived: false, items: [] },
      {
        kind: "project",
        projectId: "archived",
        archived: true,
        items: [{ _id: "assigned" }],
      },
      { kind: "project", archived: false, items: [{ _id: "unassigned" }] },
    ]);
    expect(groups.map((group) => group.label)).toEqual([
      "Active project",
      "Archived project",
      "No project",
    ]);
  });
});

describe("a new item under the filters", () => {
  const withTask: LocalAppState["projects"] = projects.map((project) =>
    project._id === "p"
      ? {
          ...project,
          tasks: [{ _id: "t", name: "Dev", status: "active", createdAt: 1 }],
        }
      : project,
  );
  const state = { workItems: [], workflowStates, projects: withTask };

  it("takes each field filtered to one value it can set", () => {
    expect(
      getNewItemFilterPreset(state, [
        { field: "project", value: "q" },
        { field: "state", value: "todo" },
        { field: "priority", value: "2" },
      ]),
    ).toEqual({ projectId: "q", workflowStateId: "todo", priority: "2" });
    // A task names its project too.
    expect(
      getNewItemFilterPreset(state, [{ field: "task", value: "t" }]),
    ).toEqual({ projectId: "p", taskId: "t" });
  });

  it("leaves a field alone when it has several values or one it can't set", () => {
    expect(
      getNewItemFilterPreset(state, [
        { field: "priority", value: "1" },
        { field: "priority", value: "2" },
        { field: "state", value: "done" },
        { field: "project", value: "archived" },
        { field: "running", value: "yes" },
      ]),
    ).toEqual({});
    expect(
      getNewItemFilterPreset(state, [
        { field: "state", value: ARCHIVED_STATE_FILTER },
        { field: "project", value: "q" },
        { field: "task", value: "t" },
      ]),
    ).toEqual({ projectId: "q" });
  });

  it("names the filter fields that hide an item", () => {
    const hidden = item("new", { priority: 3, projectId: "q" });
    const filters = [
      { field: "priority" as const, value: "1" },
      { field: "priority" as const, value: "2" },
      { field: "project" as const, value: "q" },
    ];

    expect(
      getFilterFieldsHiding(
        { ...state, workItems: [hidden] },
        filters,
        { now },
        "new",
      ),
    ).toEqual(["priority"]);
    expect(
      getFilterFieldsHiding(
        { ...state, workItems: [{ ...hidden, priority: 2 }] },
        filters,
        { now },
        "new",
      ),
    ).toEqual([]);
  });

  it("names only the filters an item fails, whatever the display settings hide", () => {
    const child = item("child", { parentWorkItemId: "parent", projectId: "q" });
    const filters = [
      { field: "project" as const, value: "q" },
      { field: "priority" as const, value: "1" },
    ];
    const hiddenSubitems = { ...defaults, showSubitems: false };

    // Subitems are off, so selection hides the child: that is the display
    // setting's doing, and the matching Project filter stays.
    expect(
      getFilterFieldsHiding(
        { ...state, workItems: [child] },
        filters,
        { now },
        "child",
      ),
    ).toEqual(["priority"]);
    expect(
      getFilterFieldsHiding(
        { ...state, workItems: [child] },
        [filters[0]!],
        { now },
        "child",
      ),
    ).toEqual([]);
  });

  it("names the display settings that hide an item", () => {
    const child = item("child", { parentWorkItemId: "parent" });
    const settled = item("settled", { status: "settled" });
    const plain = item("plain");
    const off = { ...defaults, showSubitems: false, showSettled: false };

    expect(getDisplaySettingsHiding(off, child)).toEqual(["showSubitems"]);
    expect(getDisplaySettingsHiding(off, settled)).toEqual(["showSettled"]);
    expect(getDisplaySettingsHiding(off, plain)).toEqual([]);
    expect(getDisplaySettingsHiding(defaults, child)).toEqual([]);
  });
});

describe("grouping by spec", () => {
  const skills = {
    id: "matt-pocock-skills",
    name: "Matt Pocock skills",
    spec: { treeTop: true as const },
    with: [],
  };
  const wayfinder = {
    id: "wayfinder",
    name: "Wayfinder",
    spec: { labels: ["wayfinder:map"], showAs: "Map" },
    with: [],
  };
  const synced = (sourceId: string, patch: Partial<LocalWorkItem> = {}) =>
    item(`gh-${sourceId}`, {
      title: `Issue ${sourceId}`,
      source: "github",
      sourceConnectionId: "github-1",
      sourceId,
      ...patch,
    });
  // In the page's order: the second spec's items come first.
  const workItems = [
    synced("20", { parentSourceId: "2" }),
    synced("1"),
    synced("2", { labels: [{ name: "wayfinder:map" }] }),
    synced("11", { parentSourceId: "1" }),
    synced("12", { parentSourceId: "1" }),
    synced("111", { parentSourceId: "11" }),
    item("local"),
    synced("9"),
  ];
  const process = readProcess({
    connections: [
      {
        connectionId: "github-1",
        available: [skills, wayfinder],
        settings: { profileIds: ["wayfinder", "matt-pocock-skills"] },
      },
    ],
    items: workItems,
  });
  const group = (items: readonly LocalWorkItem[]) =>
    groupBacklogItems({ workflowStates, projects }, items, "spec", {
      keepEmpty: false,
      specs: { process, workItems },
    });

  it("groups items under their spec header, subitems below their parent, No spec last", () => {
    const groups = group(workItems);
    expect(
      groups.map((entry) => ({
        label: entry.label,
        items: entry.items.map((workItem) => workItem._id),
      })),
    ).toEqual([
      { label: "Issue 2", items: ["gh-20"] },
      { label: "Issue 1", items: ["gh-11", "gh-111", "gh-12"] },
      { label: "No spec", items: ["local", "gh-9"] },
    ]);
    const first = groups[0]!;
    const second = groups[1]!;
    expect(first.kind === "spec" && first.showAs).toBe("Map");
    expect(second.kind === "spec" && second.showAs).toBeUndefined();
    expect(second.kind === "spec" && second.spec?._id).toBe("gh-1");
    expect(
      second.items.map((workItem) =>
        second.kind === "spec" ? second.depths.get(workItem._id) : undefined,
      ),
    ).toEqual([0, 1, 0]);
  });

  it("puts a hidden parent's subitems where the first of them comes in the list", () => {
    const byId = (id: string) =>
      workItems.find((workItem) => workItem._id === id)!;
    // As an ordering by title, descending, would list them.
    const shown = ["gh-1", "gh-111", "gh-12"].map(byId);
    const groups = group(shown);
    expect(groups[0]!.items.map((workItem) => workItem._id)).toEqual([
      "gh-111",
      "gh-12",
    ]);
  });

  it("indents a subitem only under the rows shown above it", () => {
    const byId = (id: string) =>
      workItems.find((workItem) => workItem._id === id)!;
    // gh-11 is filtered out, and the order puts gh-12 before its subitem.
    const groups = group(["gh-1", "gh-12", "gh-111"].map(byId));
    const tree = groups[0]!;
    expect(tree.items.map((workItem) => workItem._id)).toEqual([
      "gh-12",
      "gh-111",
    ]);
    // gh-111 is no subitem of gh-12, so it sits at gh-12's depth.
    expect(
      tree.items.map((workItem) =>
        tree.kind === "spec" ? tree.depths.get(workItem._id) : undefined,
      ),
    ).toEqual([0, 0]);
  });

  it("orders a spec's items by blocking order, subitems among their siblings, the list's order breaking ties (#1080)", () => {
    const blocked = [
      synced("1"),
      synced("11", { parentSourceId: "1", blockedBy: ["12"] }),
      synced("12", { parentSourceId: "1" }),
      synced("13", { parentSourceId: "1", blockedBy: ["11"] }),
      synced("14", { parentSourceId: "1" }),
      synced("121", { parentSourceId: "12", blockedBy: ["122"] }),
      synced("122", { parentSourceId: "12" }),
    ];
    const blocking = readProcess({
      connections: [
        {
          connectionId: "github-1",
          available: [skills],
          settings: { profileIds: ["matt-pocock-skills"] },
        },
      ],
      items: blocked,
    });
    const [tree] = groupBacklogItems(
      { workflowStates, projects },
      blocked,
      "spec",
      { keepEmpty: false, specs: { process: blocking, workItems: blocked } },
    );
    expect(tree!.items.map((workItem) => workItem._id)).toEqual([
      "gh-12",
      "gh-122",
      "gh-121",
      "gh-14",
      "gh-11",
      "gh-13",
    ]);
  });

  it("shows a spec's header while the spec is shown, even with no item shown", () => {
    const groups = group([workItems[1]!]);
    expect(groups.map((entry) => [entry.label, entry.items.length])).toEqual([
      ["Issue 1", 0],
    ]);
  });

  it("lets Custom move a spec's own items among themselves, not their subitems", () => {
    const byId = (id: string) =>
      workItems.find((workItem) => workItem._id === id)!;
    const options = { bySpec: process };
    expect(
      isBacklogReorderPeer("custom", byId("gh-11"), byId("gh-12"), options),
    ).toBe(true);
    expect(
      isBacklogReorderPeer("custom", byId("gh-11"), byId("gh-11"), options),
    ).toBe(true);
    expect(
      isBacklogReorderPeer("custom", byId("gh-111"), byId("gh-12"), options),
    ).toBe(false);
    // Outside every spec, top-level items still move.
    expect(
      isBacklogReorderPeer("custom", byId("local"), byId("gh-9"), options),
    ).toBe(true);
    // Not grouped by spec, a spec's items are subitems.
    expect(isBacklogReorderPeer("custom", byId("gh-11"), byId("gh-12"))).toBe(
      false,
    );
  });

  it("groups a deep tree in linear time", () => {
    const count = 20_000;
    const chain = Array.from({ length: count }, (_, index) =>
      synced(
        String(index),
        index > 0 ? { parentSourceId: String(index - 1) } : {},
      ),
    );
    const startedAt = performance.now();
    const deepProcess = readProcess({
      connections: [
        {
          connectionId: "github-1",
          available: [skills],
          settings: { profileIds: ["matt-pocock-skills"] },
        },
      ],
      items: chain,
    });
    // The page's order lists the deepest first.
    const groups = groupBacklogItems(
      { workflowStates, projects },
      [...chain].reverse(),
      "spec",
      { keepEmpty: false, specs: { process: deepProcess, workItems: chain } },
    );
    const elapsed = performance.now() - startedAt;
    const [tree] = groups;
    expect(tree?.kind === "spec" && tree.spec).toBe(chain[0]);
    expect(tree!.items.map((workItem) => workItem._id)).toEqual(
      chain.slice(1).map((workItem) => workItem._id),
    );
    expect(
      tree!.kind === "spec" && tree!.depths.get(chain[count - 1]!._id),
    ).toBe(count - 2);
    expect(elapsed).toBeLessThan(5000);
  });

  it("puts every item under No spec while no profile is on", () => {
    const groups = groupBacklogItems(
      { workflowStates, projects },
      workItems,
      "spec",
      {
        keepEmpty: false,
        specs: {
          process: readProcess({ connections: [], items: workItems }),
          workItems,
        },
      },
    );
    expect(groups.map((entry) => [entry.label, entry.items.length])).toEqual([
      ["No spec", workItems.length],
    ]);
  });
});
