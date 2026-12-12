import { describe, expect, it } from "vitest";
import type { LocalProject } from "@/domain/local-state";
import {
  addProject,
  addProjectTask,
  createOrRestoreProjectTask,
  createProject,
  dropTimeSyncTargets,
  findPinnedTask,
  getFavorites,
  getPinnedTasksBySlot,
  getTaskTimeSyncOverride,
  getTimeSyncTarget,
  normalizeProject,
  reorderProjects,
  reorderProjectTask,
  setProjectFavorite,
  setProjectTaskFavorite,
  setProjectTaskPinnedSlot,
  setProjectTaskStatus,
  setProjectTimeSyncTarget,
  updateProject,
  updateProjectTask,
  type ProjectFactories,
} from "@/domain/projects/project-transitions";
import { getTaskBudgetMs } from "@/domain/projects/task-budget";
import { getSharedTableStepOrder } from "@/lib/table-drag";

function createFactories(): ProjectFactories {
  let nextId = 1;

  return {
    createId: (prefix) => `${prefix}-${nextId++}`,
    now: () => 500,
  };
}

function createFixtureProject(
  id: string,
  taskStatuses: Array<"active" | "archived"> = ["active"],
): LocalProject {
  return {
    _id: id,
    name: id,
    displayName: id,
    color: "#123456",
    icon: { kind: "preset", name: "dot" },
    status: "active",
    tasks: taskStatuses.map((status, index) => ({
      _id: `${id}-task-${index + 1}`,
      name: `Task ${index + 1}`,
      status,
      createdAt: 100 + index,
      archivedAt: status === "archived" ? 200 + index : undefined,
      billable: true,
    })),
  };
}

describe("project creation and hydration", () => {
  it("normalizes a project and its tasks when creating it", () => {
    const project = createProject(
      {
        name: "  Mercury  ",
        displayName: "  Mercury Client  ",
        color: "#123456",
        tasks: [
          {
            name: "Build",
            status: "archived",
            billable: false,
            budgetMs: -1,
            adjustmentMs: 1.4,
          },
        ],
      },
      createFactories(),
    );

    expect(project).toMatchObject({
      _id: "project-1",
      name: "Mercury",
      displayName: "Mercury Client",
      status: "active",
      tasks: [
        {
          _id: "task-2",
          status: "archived",
          createdAt: 500,
          archivedAt: 500,
          billable: false,
          budgetMs: undefined,
          adjustmentMs: 1,
        },
      ],
    });
  });

  it("preserves an imported project status", () => {
    expect(
      createProject(
        {
          name: "Archived",
          color: "#123456",
          status: "archived",
        },
        createFactories(),
      ).status,
    ).toBe("archived");
  });

  it("hydrates legacy task defaults with one stable timestamp", () => {
    const legacy = createFixtureProject("project-1");
    const task = legacy.tasks[0]!;
    delete (task as Partial<typeof task>).createdAt;
    task.status = "archived";
    task.archivedAt = undefined;
    task.billable = undefined;

    expect(normalizeProject(legacy, () => 700).tasks[0]).toMatchObject({
      createdAt: 700,
      archivedAt: 700,
      billable: true,
    });
  });

  it("hydrates missing project status and clears stale active archive dates", () => {
    const legacy = createFixtureProject("project-1");
    delete (legacy as Partial<typeof legacy>).status;
    legacy.tasks[0]!.archivedAt = 200;

    const normalized = normalizeProject(legacy, () => 700);

    expect(normalized.status).toBe("active");
    expect(normalized.tasks[0]?.archivedAt).toBeUndefined();
  });

  it("keeps plugin property overrides and drops broken ones", () => {
    const normalized = normalizeProject(
      {
        ...createFixtureProject("project-1"),
        pluginProperties: {
          "workday-agent": { name: "Tech", code: 7 },
        } as never,
      },
      () => 1,
    );

    expect(normalized.pluginProperties).toEqual({
      "workday-agent": { name: "Tech" },
    });
  });

  it("returns the created project ID with the updated collection", () => {
    const operation = addProject(
      [],
      { name: "Mercury", color: "#123456" },
      createFactories(),
    );

    expect(operation.result).toBe("project-1");
    expect(operation.projects[0]?.name).toBe("Mercury");
  });
});

describe("project ordering", () => {
  it("reorders only selected project slots", () => {
    const projects = [
      createFixtureProject("one"),
      createFixtureProject("fixed"),
      createFixtureProject("two"),
    ];

    expect(
      reorderProjects(projects, ["two", "one"]).map(({ _id }) => _id),
    ).toEqual(["two", "fixed", "one"]);
  });

  it("rejects an incomplete project order", () => {
    const projects = [createFixtureProject("one"), createFixtureProject("two")];

    expect(reorderProjects(projects, ["two", "missing"])).toBe(projects);
  });

  it("persists Move up among active projects like a drag", () => {
    const archived = { ...createFixtureProject("old"), status: "archived" };
    const projects = [
      createFixtureProject("one"),
      archived as LocalProject,
      createFixtureProject("two"),
    ];
    // The sidebar's order: active projects only.
    const activeIds = projects
      .filter((project) => project.status === "active")
      .map((project) => project._id);

    const next = getSharedTableStepOrder(activeIds, "two", -1);

    expect(
      reorderProjects(projects, next!.order).map(({ _id }) => _id),
    ).toEqual(["two", "old", "one"]);
    expect(getSharedTableStepOrder(activeIds, "one", -1)).toBeNull();
  });
});

describe("project task lifecycle", () => {
  it("adds a task with canonical defaults", () => {
    const project = createFixtureProject("project-1", []);
    const [updated] = addProjectTask(
      [project],
      project._id,
      { name: "Build" },
      createFactories(),
    );

    expect(updated?.tasks[0]).toMatchObject({
      _id: "task-1",
      name: "Build",
      status: "active",
      billable: true,
      createdAt: 500,
    });
  });

  it("adds a task with its billable flag, budget and adjustment", () => {
    const project = createFixtureProject("project-1", []);
    const [updated] = addProjectTask(
      [project],
      project._id,
      { name: "Review", billable: false, budgetMs: 7_200_000, adjustmentMs: 0 },
      createFactories(),
    );

    expect(updated?.tasks[0]).toMatchObject({
      name: "Review",
      billable: false,
      budgetMs: 7_200_000,
      adjustmentMs: undefined,
    });
  });

  it("reorders active tasks and keeps archived tasks after them", () => {
    const project = createFixtureProject("project-1", [
      "active",
      "archived",
      "active",
    ]);

    const [updated] = reorderProjectTask(
      [project],
      project._id,
      "project-1-task-3",
      0,
    );

    expect(updated?.tasks.map(({ _id }) => _id)).toEqual([
      "project-1-task-3",
      "project-1-task-1",
      "project-1-task-2",
    ]);
  });

  it("rejects non-integer task positions", () => {
    const project = createFixtureProject("project-1", ["active", "active"]);
    const projects = [project];

    expect(
      reorderProjectTask(
        projects,
        project._id,
        project.tasks[0]!._id,
        Number.NaN,
      ),
    ).toEqual(projects);
    expect(
      reorderProjectTask(projects, project._id, project.tasks[0]!._id, 0.5),
    ).toEqual(projects);
  });

  it("normalizes editable task values without overwriting omitted fields", () => {
    const project = createFixtureProject("project-1");
    project.tasks[0]!.budgetMs = 100;
    project.tasks[0]!.adjustmentMs = 20;

    const [updated] = updateProjectTask(
      [project],
      project._id,
      project.tasks[0]!._id,
      {
        billable: undefined,
        budgetMs: -1,
        adjustmentMs: 12.6,
      },
    );

    expect(updated?.tasks[0]).toMatchObject({
      name: "Task 1",
      billable: true,
      budgetMs: undefined,
      adjustmentMs: 13,
    });
  });

  it("archives once and clears the timestamp when restored", () => {
    const project = createFixtureProject("project-1");
    const taskId = project.tasks[0]!._id;
    const [archived] = setProjectTaskStatus(
      [project],
      project._id,
      taskId,
      "archived",
      () => 800,
    );
    const [archivedAgain] = setProjectTaskStatus(
      [archived!],
      project._id,
      taskId,
      "archived",
      () => 900,
    );
    const [restored] = setProjectTaskStatus(
      [archivedAgain!],
      project._id,
      taskId,
      "active",
      () => 1_000,
    );

    expect(archivedAgain?.tasks[0]?.archivedAt).toBe(800);
    expect(restored?.tasks[0]).toMatchObject({
      status: "active",
      archivedAt: undefined,
    });
  });
});

describe("pinned task slots", () => {
  function slotsOf(projects: LocalProject[]) {
    return projects.flatMap((project) =>
      project.tasks.map((task) => [task._id, task.pinnedSlot]),
    );
  }

  it("assigns a free slot to one task", () => {
    const projects = [createFixtureProject("alpha", ["active", "active"])];

    const pinned = setProjectTaskPinnedSlot(
      projects,
      "alpha",
      "alpha-task-2",
      "3",
    );

    expect(slotsOf(pinned)).toEqual([
      ["alpha-task-1", undefined],
      ["alpha-task-2", "3"],
    ]);
    expect(findPinnedTask(pinned, "3")?.task._id).toBe("alpha-task-2");
  });

  it("moves a taken slot to the new task, even across projects", () => {
    const projects = setProjectTaskPinnedSlot(
      [createFixtureProject("alpha"), createFixtureProject("beta")],
      "alpha",
      "alpha-task-1",
      "1",
    );

    const moved = setProjectTaskPinnedSlot(
      projects,
      "beta",
      "beta-task-1",
      "1",
    );

    expect(slotsOf(moved)).toEqual([
      ["alpha-task-1", undefined],
      ["beta-task-1", "1"],
    ]);
    expect(getPinnedTasksBySlot(moved).size).toBe(1);
  });

  it("frees the old slot when a task changes slot", () => {
    const projects = setProjectTaskPinnedSlot(
      [createFixtureProject("alpha")],
      "alpha",
      "alpha-task-1",
      "1",
    );

    const changed = setProjectTaskPinnedSlot(
      projects,
      "alpha",
      "alpha-task-1",
      "0",
    );

    expect(slotsOf(changed)).toEqual([["alpha-task-1", "0"]]);
    expect(findPinnedTask(changed, "1")).toBeUndefined();
  });

  it("clears a slot and leaves other tasks and projects untouched", () => {
    const beta = createFixtureProject("beta");
    const projects = setProjectTaskPinnedSlot(
      setProjectTaskPinnedSlot(
        [createFixtureProject("alpha", ["active", "active"]), beta],
        "alpha",
        "alpha-task-1",
        "1",
      ),
      "alpha",
      "alpha-task-2",
      "2",
    );

    const cleared = setProjectTaskPinnedSlot(
      projects,
      "alpha",
      "alpha-task-1",
      undefined,
    );

    expect(slotsOf(cleared)).toEqual([
      ["alpha-task-1", undefined],
      ["alpha-task-2", "2"],
      ["beta-task-1", undefined],
    ]);
    expect(cleared[1]).toBe(beta);
  });

  it("moves a slot saved with a task edit or a new task", () => {
    const projects = setProjectTaskPinnedSlot(
      [createFixtureProject("alpha", ["active", "active"])],
      "alpha",
      "alpha-task-1",
      "2",
    );

    const edited = updateProjectTask(projects, "alpha", "alpha-task-2", {
      name: "Renamed",
      pinnedSlot: "2",
    });
    const added = addProjectTask(
      edited,
      "alpha",
      { name: "Fresh", pinnedSlot: "2" },
      createFactories(),
    );
    const untouched = updateProjectTask(added, "alpha", "alpha-task-1", {
      name: "Keeps no slot",
    });

    expect(slotsOf(edited)).toEqual([
      ["alpha-task-1", undefined],
      ["alpha-task-2", "2"],
    ]);
    expect(slotsOf(untouched)).toEqual([
      ["alpha-task-1", undefined],
      ["alpha-task-2", undefined],
      ["task-1", "2"],
    ]);
  });

  it("keeps an archived task's slot but does not resolve it", () => {
    const projects = setProjectTaskPinnedSlot(
      [createFixtureProject("alpha", ["archived"])],
      "alpha",
      "alpha-task-1",
      "4",
    );
    const archivedProject = setProjectTaskPinnedSlot(
      [{ ...createFixtureProject("beta"), status: "archived" }],
      "beta",
      "beta-task-1",
      "5",
    );

    expect(getPinnedTasksBySlot(projects).get("4")?.task._id).toBe(
      "alpha-task-1",
    );
    expect(findPinnedTask(projects, "4")).toBeUndefined();
    expect(findPinnedTask(archivedProject, "5")).toBeUndefined();
  });

  it("drops an unknown slot when hydrating a stored task", () => {
    const project = createFixtureProject("alpha", ["active", "active"]);
    const stored = {
      ...project,
      tasks: [
        { ...project.tasks[0]!, pinnedSlot: "7" },
        { ...project.tasks[1]!, pinnedSlot: "11" },
      ],
    } as LocalProject;

    expect(slotsOf([normalizeProject(stored, () => 1)])).toEqual([
      ["alpha-task-1", "7"],
      ["alpha-task-2", undefined],
    ]);
  });
});

describe("favorites", () => {
  function favoriteIds(projects: LocalProject[]) {
    return getFavorites(projects).map((favorite) =>
      favorite.kind === "project" ? favorite.project._id : favorite.task._id,
    );
  }

  it("lists starred tasks and projects together, newest star first", () => {
    let projects = [
      createFixtureProject("alpha", ["active", "active"]),
      createFixtureProject("beta"),
    ];
    projects = setProjectTaskFavorite(projects, "alpha", "alpha-task-2", 10);
    projects = setProjectFavorite(projects, "beta", 30);
    projects = setProjectTaskFavorite(projects, "alpha", "alpha-task-1", 20);

    expect(favoriteIds(projects)).toEqual([
      "beta",
      "alpha-task-1",
      "alpha-task-2",
    ]);
  });

  it("removes a star and keeps a task's star apart from its project's", () => {
    let projects = [createFixtureProject("alpha")];
    projects = setProjectFavorite(projects, "alpha", 10);
    projects = setProjectTaskFavorite(projects, "alpha", "alpha-task-1", 20);
    projects = setProjectFavorite(projects, "alpha", undefined);

    expect(favoriteIds(projects)).toEqual(["alpha-task-1"]);
    projects = setProjectTaskFavorite(
      projects,
      "alpha",
      "alpha-task-1",
      undefined,
    );
    expect(getFavorites(projects)).toEqual([]);
  });

  it("leaves archived tasks and projects out, and lists them again once restored", () => {
    let projects = [
      createFixtureProject("alpha", ["active", "archived"]),
      { ...createFixtureProject("beta"), status: "archived" as const },
    ];
    projects = setProjectTaskFavorite(projects, "alpha", "alpha-task-1", 10);
    projects = setProjectTaskFavorite(projects, "alpha", "alpha-task-2", 20);
    projects = setProjectFavorite(projects, "beta", 30);
    projects = setProjectTaskFavorite(projects, "beta", "beta-task-1", 40);

    expect(favoriteIds(projects)).toEqual(["alpha-task-1"]);
    expect(
      favoriteIds(
        setProjectTaskStatus(
          projects,
          "alpha",
          "alpha-task-2",
          "active",
          () => 1,
        ),
      ),
    ).toEqual(["alpha-task-2", "alpha-task-1"]);
  });

  it("drops a broken star when hydrating a stored project", () => {
    const project = createFixtureProject("alpha", ["active", "active"]);
    const stored = {
      ...project,
      favoritedAt: "yesterday",
      tasks: [
        { ...project.tasks[0]!, favoritedAt: 50 },
        { ...project.tasks[1]!, favoritedAt: Number.NaN },
      ],
    } as unknown as LocalProject;
    const hydrated = normalizeProject(stored, () => 1);

    expect(hydrated.favoritedAt).toBeUndefined();
    expect(hydrated.tasks.map((task) => task.favoritedAt)).toEqual([
      50,
      undefined,
    ]);
  });
});

describe("creating a task from a picker", () => {
  function acme(): LocalProject {
    const project = createFixtureProject("acme", ["active", "archived"]);
    project.tasks[0]!.name = "05 Build";
    project.tasks[1]!.name = "08 Old";
    return project;
  }

  it("uses the active task of the name, ignoring case, accents and spaces", () => {
    const projects = [acme()];
    const given = createOrRestoreProjectTask(
      projects,
      "acme",
      { name: " 05  BUÏLD " },
      createFactories(),
      undefined,
    );
    expect(given).toEqual({
      projects,
      taskId: "acme-task-1",
      outcome: "existing",
    });
  });

  it("restores an archived task of the name instead of adding a twin", () => {
    const given = createOrRestoreProjectTask(
      [acme()],
      "acme",
      { name: "08 old" },
      createFactories(),
      undefined,
    );
    expect(given).toMatchObject({
      outcome: "restored",
      taskId: "acme-task-2",
    });
    expect(given.projects[0]!.tasks).toHaveLength(2);
    expect(given.projects[0]!.tasks[1]).toMatchObject({
      status: "active",
      archivedAt: undefined,
    });
  });

  it("adds a new task with the name tidied, and what it commits as", () => {
    const given = createOrRestoreProjectTask(
      [acme()],
      "acme",
      { name: "  07   Run ", commitAs: "waiting" },
      createFactories(),
      undefined,
    );
    if (given.outcome !== "created") throw new Error(given.outcome);
    expect(given.projects[0]!.tasks[2]).toMatchObject({
      _id: given.taskId,
      name: "07 Run",
      status: "active",
      billable: true,
      commitAs: "waiting",
    });
  });

  it("refuses a blank name or a missing project", () => {
    expect(() =>
      createOrRestoreProjectTask(
        [acme()],
        "acme",
        { name: "  " },
        createFactories(),
        undefined,
      ),
    ).toThrow("Enter a task name.");
    expect(() =>
      createOrRestoreProjectTask(
        [acme()],
        "gone",
        { name: "x" },
        createFactories(),
        undefined,
      ),
    ).toThrow("No project has the id gone.");
  });
});

describe("a managed project's locked fields", () => {
  function createManagedProject(): LocalProject {
    return {
      ...createFixtureProject("acme"),
      name: "Acme - Support",
      displayName: "Support",
      code: "ACME-SUP",
      client: "Acme inc.",
      source: {
        pluginId: "example-planner",
        connectionId: "planner",
        remoteId: "ACME-SUP",
        syncedAt: 1_000,
      },
    };
  }

  it("keeps the full name, code and client its source gave, and saves the user's own fields", () => {
    const project = createManagedProject();

    const [updated] = updateProject([project], project._id, {
      name: "Renamed",
      code: "OTHER",
      client: "Globex",
      displayName: "My support",
      color: "#abcdef",
    });

    expect(updated).toMatchObject({
      name: "Acme - Support",
      code: "ACME-SUP",
      client: "Acme inc.",
      displayName: "My support",
      color: "#abcdef",
    });
  });

  it("lets a local project change its full name and code", () => {
    const project = createFixtureProject("local");

    const [updated] = updateProject([project], project._id, {
      name: "Renamed",
      code: "NEW",
    });

    expect(updated).toMatchObject({ name: "Renamed", code: "NEW" });
  });

  it("keeps a source task's name, and saves what it commits as", () => {
    const project = createManagedProject();
    project.tasks[0]!.source = { remoteId: "1001", assigned: true };

    const [updated] = updateProjectTask(
      [project],
      project._id,
      project.tasks[0]!._id,
      { name: "Renamed", commitAs: "local" },
    );

    expect(updated?.tasks[0]).toMatchObject({
      name: "Task 1",
      commitAs: "local",
    });
  });

  it("keeps a source task's billable, saves a budget of the user's own over the source's, and saves its adjustment", () => {
    const project = createManagedProject();
    const task = project.tasks[0]!;
    task.source = { remoteId: "1001", assigned: true };
    task.billable = true;
    task.budgetMs = 3_600_000;

    const [updated] = updateProjectTask([project], project._id, task._id, {
      billable: false,
      budgetMs: 7_200_000,
      adjustmentMs: 1_800_000,
    });

    // The source's budget stays where the source writes it (#816).
    expect(updated?.tasks[0]).toMatchObject({
      billable: true,
      budgetMs: 3_600_000,
      budgetOverrideMs: 7_200_000,
      adjustmentMs: 1_800_000,
    });
    expect(getTaskBudgetMs(updated!.tasks[0]!)).toBe(7_200_000);
  });

  it("drops a source task's override when the user types the source's budget back, to the minute", () => {
    const project = createManagedProject();
    const task = project.tasks[0]!;
    task.source = { remoteId: "1001", assigned: true };
    // 8.33 hours from the source, which the editor shows as 8:20.
    task.budgetMs = 8.33 * 3_600_000;
    task.budgetOverrideMs = 10 * 3_600_000;

    const [updated] = updateProjectTask([project], project._id, task._id, {
      budgetMs: (8 * 60 + 20) * 60_000,
    });

    expect(updated?.tasks[0]?.budgetOverrideMs).toBeUndefined();
    expect(getTaskBudgetMs(updated!.tasks[0]!)).toBe(8.33 * 3_600_000);
  });

  it("overrides with no budget when the user clears one the source sets, and keeps the override through other edits", () => {
    const project = createManagedProject();
    const task = project.tasks[0]!;
    task.source = { remoteId: "1001", assigned: true };
    task.budgetMs = 3_600_000;

    const [cleared] = updateProjectTask([project], project._id, task._id, {
      budgetMs: undefined,
    });
    expect(cleared?.tasks[0]?.budgetOverrideMs).toBe(0);
    expect(getTaskBudgetMs(cleared!.tasks[0]!)).toBeUndefined();

    const [renamed] = updateProjectTask([cleared!], project._id, task._id, {
      adjustmentMs: 600_000,
    });
    expect(renamed?.tasks[0]?.budgetOverrideMs).toBe(0);
  });

  it("keeps a budget override only on a task its source knows, and makes it the budget of any other", () => {
    const project = createManagedProject();
    project.tasks[0]!.source = { remoteId: "1001", assigned: true };
    project.tasks[0]!.budgetMs = 3_600_000;
    project.tasks[0]!.budgetOverrideMs = 7_200_000;
    project.tasks.push({
      _id: "local",
      name: "Local",
      status: "active",
      createdAt: 1,
      budgetMs: 3_600_000,
      budgetOverrideMs: 0,
    });

    const normalized = normalizeProject(project, () => 1);

    expect(normalized.tasks[0]).toMatchObject({
      budgetMs: 3_600_000,
      budgetOverrideMs: 7_200_000,
    });
    expect(normalized.tasks[1]?.budgetOverrideMs).toBeUndefined();
    expect(normalized.tasks[1]?.budgetMs).toBeUndefined();
  });

  it("lets a managed project's local task change its billable and budget", () => {
    const project = createManagedProject();

    const [updated] = updateProjectTask(
      [project],
      project._id,
      project.tasks[0]!._id,
      { billable: false, budgetMs: 7_200_000 },
    );

    expect(updated?.tasks[0]).toMatchObject({
      billable: false,
      budgetMs: 7_200_000,
    });
  });

  it("lets a managed project's local task change its name", () => {
    const project = createManagedProject();

    const [updated] = updateProjectTask(
      [project],
      project._id,
      project.tasks[0]!._id,
      { name: "Renamed" },
    );

    expect(updated?.tasks[0]?.name).toBe("Renamed");
  });
});

describe("a project's time sync target", () => {
  const chronops = { pluginId: "chronops", connectionId: "c1" };
  const other = { pluginId: "chronops", connectionId: "c2" };
  const target = { projectRemoteId: "ACME-SUP", taskRemoteId: "1001" };

  it("sets where the project's time goes for a connection, changes it, and clears it back to Don't send", () => {
    const projects = [createFixtureProject("home")];

    const set = setProjectTimeSyncTarget(projects, "home", chronops, target);
    expect(set[0]?.timeSyncTargets).toEqual({ chronops: { c1: target } });
    expect(getTimeSyncTarget(set[0]!, chronops)).toEqual(target);
    expect(getTimeSyncTarget(set[0]!, other)).toBeUndefined();

    // The same target again changes nothing.
    expect(setProjectTimeSyncTarget(set, "home", chronops, { ...target })).toBe(
      set,
    );

    const both = setProjectTimeSyncTarget(set, "home", other, {
      projectRemoteId: "GLOBEX",
      taskRemoteId: "7",
    });
    const cleared = setProjectTimeSyncTarget(both, "home", chronops, undefined);
    expect(cleared[0]?.timeSyncTargets).toEqual({
      chronops: { c2: { projectRemoteId: "GLOBEX", taskRemoteId: "7" } },
    });
    expect(
      setProjectTimeSyncTarget(cleared, "home", other, undefined)[0],
    ).not.toHaveProperty("timeSyncTargets");
  });

  it("gives no target to a project the connection manages", () => {
    const managed: LocalProject = {
      ...createFixtureProject("acme"),
      source: { ...chronops, remoteId: "ACME-SUP", syncedAt: 1 },
    };
    const projects = [managed];

    expect(setProjectTimeSyncTarget(projects, "acme", chronops, target)).toBe(
      projects,
    );
  });

  it("drops a connection's targets from every project, and keeps the others", () => {
    const projects = setProjectTimeSyncTarget(
      setProjectTimeSyncTarget(
        [createFixtureProject("home"), createFixtureProject("garden")],
        "home",
        chronops,
        target,
      ),
      "garden",
      other,
      target,
    );

    const dropped = dropTimeSyncTargets(projects, chronops);
    expect(dropped[0]).not.toHaveProperty("timeSyncTargets");
    expect(dropped[1]?.timeSyncTargets).toEqual({ chronops: { c2: target } });
    expect(dropTimeSyncTargets(dropped, chronops)).toBe(dropped);
  });

  it("keeps well-formed targets on load and drops broken ones", () => {
    const normalized = normalizeProject(
      {
        ...createFixtureProject("home"),
        timeSyncTargets: {
          chronops: {
            c1: target,
            c2: { projectRemoteId: "ACME-SUP" },
            c3: { projectRemoteId: " ", taskRemoteId: "1" },
          },
          broken: "yes",
        } as never,
      },
      () => 1,
    );
    expect(normalized.timeSyncTargets).toEqual({ chronops: { c1: target } });

    expect(
      normalizeProject(
        {
          ...createFixtureProject("home"),
          timeSyncTargets: { chronops: { c2: {} } } as never,
        },
        () => 1,
      ).timeSyncTargets,
    ).toBeUndefined();
  });
});

describe("a task's time sync override", () => {
  const chronops = { pluginId: "chronops", connectionId: "c1" };
  const other = { pluginId: "chronops", connectionId: "c2" };
  const target = { projectRemoteId: "ACME-SUP", taskRemoteId: "1001" };

  it("saves an override with the task, reads it per connection, and Same as project drops it", () => {
    const projects = [createFixtureProject("home")];

    const set = updateProjectTask(projects, "home", "home-task-1", {
      timeSyncTargets: { chronops: { c1: target, c2: "dontSend" } },
    });
    const task = set[0]!.tasks[0]!;
    expect(getTaskTimeSyncOverride(task, chronops)).toEqual(target);
    expect(getTaskTimeSyncOverride(task, other)).toBe("dontSend");
    expect(
      getTaskTimeSyncOverride(task, { pluginId: "jira", connectionId: "c1" }),
    ).toBeUndefined();

    // A patch without the field keeps the override.
    expect(
      updateProjectTask(set, "home", "home-task-1", { name: "Renamed" })[0]!
        .tasks[0]!.timeSyncTargets,
    ).toEqual({ chronops: { c1: target, c2: "dontSend" } });

    const same = updateProjectTask(set, "home", "home-task-1", {
      timeSyncTargets: undefined,
    });
    expect(same[0]!.tasks[0]!.timeSyncTargets).toBeUndefined();
  });

  it("creates a task with its override", () => {
    const projects = addProjectTask(
      [createFixtureProject("home", [])],
      "home",
      { name: "Tinkering", timeSyncTargets: { chronops: { c1: "dontSend" } } },
      createFactories(),
    );

    expect(projects[0]!.tasks[0]!.timeSyncTargets).toEqual({
      chronops: { c1: "dontSend" },
    });
  });

  it("keeps well-formed overrides on load and drops broken ones", () => {
    const project = createFixtureProject("home");
    project.tasks[0]!.timeSyncTargets = {
      chronops: {
        c1: target,
        c2: "dontSend",
        c3: "sameAsProject",
        c4: { projectRemoteId: "ACME-SUP" },
      },
      broken: "yes",
    } as never;

    expect(
      normalizeProject(project, () => 1).tasks[0]!.timeSyncTargets,
    ).toEqual({ chronops: { c1: target, c2: "dontSend" } });
  });

  it("drops a connection's overrides from every task with its targets, and keeps the others", () => {
    const project = createFixtureProject("home");
    project.tasks[0]!.timeSyncTargets = {
      chronops: { c1: target, c2: "dontSend" },
    };
    const projects = [project, createFixtureProject("garden")];

    const dropped = dropTimeSyncTargets(projects, chronops);
    expect(dropped[0]!.tasks[0]!.timeSyncTargets).toEqual({
      chronops: { c2: "dontSend" },
    });
    expect(dropped[1]).toBe(projects[1]);
    expect(dropTimeSyncTargets(dropped, chronops)).toBe(dropped);
    expect(dropTimeSyncTargets(dropped, other)[0]!.tasks[0]).not.toHaveProperty(
      "timeSyncTargets",
    );
  });
});
