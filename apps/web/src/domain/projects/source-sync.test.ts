import { describe, expect, it } from "vitest";
import type { ProjectSourceSnapshot } from "@ajour/shared";
import { fixtureSnapshot } from "../../../../../packages/example/index.ts";
import type { LocalProject, LocalProjectTask } from "@/domain/local-state";
import {
  createOrRestoreProjectTask,
  restoreProject,
  restoreProjectTask,
  setProjectTaskStatus,
  updateProject,
  type ProjectFactories,
} from "@/domain/projects/project-transitions";
import {
  answerSourceWaitingTasks,
  confirmProjectSourceUnchanged,
  disconnectProjectSource,
  findHeldSourceMatch,
  resolveHeldSourceProject,
  syncProjectSource,
  type ProjectSourceSyncState,
} from "@/domain/projects/source-sync";

/*
 * The project source sync rules (#505, ADR 0016), on the example plugin's
 * fixture: two projects, Acme - Support (code ACME-SUP, open, three tasks,
 * one closed) and Globex - Internal (code GLOBEX-INT, complete).
 */

const CONNECTION = { pluginId: "example-project-source", connectionId: "c1" };

function createFactories(): ProjectFactories {
  let nextId = 1;
  return {
    createId: (prefix) => `${prefix}-new-${nextId++}`,
    now: () => 5_000,
  };
}

function localTask(
  id: string,
  overrides: Partial<LocalProjectTask> = {},
): LocalProjectTask {
  return {
    _id: id,
    name: `Task ${id}`,
    status: "active",
    createdAt: 10,
    billable: true,
    ...overrides,
  };
}

function localProject(
  id: string,
  overrides: Partial<LocalProject> = {},
): LocalProject {
  return {
    _id: id,
    name: `Project ${id}`,
    displayName: `Project ${id}`,
    color: "#123456",
    icon: { kind: "preset", name: "dot" },
    status: "active",
    tasks: [],
    ...overrides,
  };
}

function stateWith(projects: LocalProject[]): ProjectSourceSyncState {
  return { projects, projectSources: {} };
}

/** A copy of the fixture to change, so no test changes another's. */
function snapshot(
  change: (copy: ProjectSourceSnapshot) => void = () => undefined,
): ProjectSourceSnapshot {
  const copy = structuredClone(fixtureSnapshot);
  change(copy);
  return copy;
}

function sync(
  state: ProjectSourceSyncState,
  from: ProjectSourceSnapshot = snapshot(),
  factories = createFactories(),
) {
  return syncProjectSource(state, CONNECTION, from, factories);
}

function projectNamed(state: ProjectSourceSyncState, name: string) {
  const project = state.projects.find((entry) => entry.name === name);
  if (!project) throw new Error(`No project named ${name}.`);
  return project;
}

describe("syncProjectSource", () => {
  it("links a local project with the same code without asking, and keeps its ID", () => {
    const local = localProject("acme", {
      name: "Acme support",
      displayName: "Support (mine)",
      code: " acme-sup ",
      color: "#abcdef",
      favoritedAt: 42,
    });

    const next = sync(stateWith([local]));

    const linked = next.projects.find((project) => project._id === "acme")!;
    expect(linked).toMatchObject({
      name: "Acme - Support",
      displayName: "Support (mine)",
      code: "ACME-SUP",
      client: "Acme inc.",
      startsOn: "2026-01-01",
      endsOn: "2026-12-31",
      color: "#abcdef",
      favoritedAt: 42,
      status: "active",
      budget: {
        unit: "hours",
        total: 40,
        consumed: 31.5,
        remaining: 8.5,
        status: "warning",
        asOf: "2026-10-31T23:59:59.000Z",
      },
      source: {
        pluginId: "example-project-source",
        connectionId: "c1",
        remoteId: "ACME-SUP",
        url: "https://planner.example/projects/ACME-SUP",
        syncedAt: 5_000,
      },
    });
    expect(next.result.linked).toBe(1);
  });

  it("creates a project it can't link, with its tasks, and archives what the source closed", () => {
    const next = sync(stateWith([]));

    const acme = projectNamed(next, "Acme - Support");
    expect(acme).toMatchObject({
      _id: expect.stringMatching(/^project-new-/),
      displayName: "Acme - Support",
      code: "ACME-SUP",
      status: "active",
    });
    expect(
      acme.tasks.map((task) => ({
        name: task.name,
        status: task.status,
        billable: task.billable,
        budgetMs: task.budgetMs,
        source: task.source,
        archivedBySource: task.archivedBySource,
      })),
    ).toEqual([
      {
        name: "Ticket #101 - Login",
        status: "active",
        billable: true,
        budgetMs: 8 * 3_600_000,
        source: {
          remoteId: "1001",
          group: "Support",
          assigned: true,
          myHours: 5.25,
          workedHours: 5.75,
        },
        archivedBySource: undefined,
      },
      {
        name: "Ticket #102 - Export",
        status: "active",
        billable: true,
        budgetMs: 4 * 3_600_000,
        source: {
          remoteId: "1002",
          group: "Support",
          assigned: false,
          workedHours: 1.5,
        },
        archivedBySource: undefined,
      },
      {
        name: "Ticket #099 - Time zone",
        status: "archived",
        billable: true,
        budgetMs: 2 * 3_600_000,
        source: {
          remoteId: "1003",
          group: "Support",
          assigned: true,
          myHours: 2,
          workedHours: 2,
        },
        archivedBySource: true,
      },
    ]);
    // Complete at the source: archived, and the sync remembers why.
    expect(projectNamed(next, "Globex - Internal")).toMatchObject({
      status: "archived",
      archivedBySource: true,
      budget: { unit: "money", consumed: 21200 },
    });
    expect(next.projectSources.c1).toEqual({
      pluginId: "example-project-source",
      label: "Example planner",
      url: "https://planner.example",
      asOf: "2026-10-31T23:59:59.000Z",
      me: { hoursAvailable: true, hoursSince: "2026-10-01" },
      syncedAt: 5_000,
      held: [],
    });
    expect(next.result).toMatchObject({ created: 2, archived: 1, linked: 0 });
  });

  it("keeps the budget's period and the period of the user's hours", () => {
    const next = sync(
      stateWith([]),
      snapshot((copy) => {
        copy.me = { hoursAvailable: true, hoursSince: "2026-10-01" };
        copy.projects[0]!.budget!.since = "2026-01-01";
      }),
    );

    expect(projectNamed(next, "Acme - Support").budget?.since).toBe(
      "2026-01-01",
    );
    expect(next.projectSources.c1!.me).toEqual({
      hoursAvailable: true,
      hoursSince: "2026-10-01",
    });
  });

  it("holds a project that only matches by name for review, and keeps it current", () => {
    const local = localProject("mine", { name: " acme -  SUPPORT " });

    const first = sync(stateWith([local]));

    expect(first.projects).toEqual([
      local,
      expect.objectContaining({ name: "Globex - Internal" }),
    ]);
    expect(first.projectSources.c1!.held).toEqual([
      expect.objectContaining({ remoteId: "ACME-SUP", name: "Acme - Support" }),
    ]);
    expect(first.result).toMatchObject({ held: 1, linked: 0, created: 1 });

    const second = sync(
      first,
      snapshot((copy) => {
        copy.projects[0]!.client = "Acme Holdings";
      }),
    );
    expect(second.projects).toHaveLength(2);
    expect(second.projectSources.c1!.held).toEqual([
      expect.objectContaining({
        remoteId: "ACME-SUP",
        client: "Acme Holdings",
      }),
    ]);
    expect(second.result.held).toBe(1);
  });

  it("follows a linked project by its remote ID through a rename, with a display name that was the full name", () => {
    const first = sync(stateWith([]));
    const id = projectNamed(first, "Acme - Support")._id;

    const renamed = sync(
      first,
      snapshot((copy) => {
        copy.projects[0]!.name = "Acme - Support 2027";
        copy.projects[0]!.code = "ACME-SUP-27";
      }),
    );

    expect(
      renamed.projects.find((project) => project._id === id),
    ).toMatchObject({
      name: "Acme - Support 2027",
      displayName: "Acme - Support 2027",
      code: "ACME-SUP-27",
    });
    expect(renamed.projects).toHaveLength(2);
    expect(renamed.result).toMatchObject({ updated: 1, unchanged: 1 });
  });

  it("keeps a linked local project's name as its display name, then follows renames like any managed project", () => {
    const local = localProject("acme", {
      name: "Support",
      displayName: "Support",
      code: "ACME-SUP",
    });
    const unnamed = localProject("globex", {
      name: "Globex",
      displayName: undefined,
      code: "GLOBEX-INT",
    });

    const linked = sync(stateWith([local, unnamed]));

    expect(
      linked.projects.map(({ _id, name, displayName }) => ({
        _id,
        name,
        displayName,
      })),
    ).toEqual([
      { _id: "acme", name: "Acme - Support", displayName: "Support" },
      { _id: "globex", name: "Globex - Internal", displayName: "Globex" },
    ]);
    expect(linked.result.linked).toBe(2);

    const named = {
      ...linked,
      projects: linked.projects.map((project) =>
        project._id === "acme"
          ? { ...project, displayName: project.name }
          : project,
      ),
    };
    const renamed = sync(
      named,
      snapshot((copy) => {
        copy.projects[0]!.name = "Acme - Support 2027";
      }),
    );
    expect(
      renamed.projects.find((project) => project._id === "acme")?.displayName,
    ).toBe("Acme - Support 2027");
  });

  it("counts a project stored with its fields in another order as unchanged", () => {
    const first = sync(stateWith([]));
    const reordered = {
      ...first,
      projects: first.projects.map((project) => {
        const { source, tasks, ...rest } = project;
        return {
          tasks: tasks.map(
            (task) =>
              Object.fromEntries(
                Object.entries(task).reverse(),
              ) as unknown as LocalProjectTask,
          ),
          source: Object.fromEntries(
            Object.entries(source!).reverse(),
          ) as unknown as LocalProject["source"],
          ...Object.fromEntries(Object.entries(rest).reverse()),
        } as LocalProject;
      }),
    };

    expect(sync(reordered).result).toMatchObject({ unchanged: 2, updated: 0 });
  });

  it("keeps a display name the user chose through a rename", () => {
    const first = sync(stateWith([]));
    const id = projectNamed(first, "Acme - Support")._id;
    const named = {
      ...first,
      projects: first.projects.map((project) =>
        project._id === id ? { ...project, displayName: "Acme" } : project,
      ),
    };

    const renamed = sync(
      named,
      snapshot((copy) => {
        copy.projects[0]!.name = "Acme - Support 2027";
      }),
    );

    expect(
      renamed.projects.find((project) => project._id === id)?.displayName,
    ).toBe("Acme");
  });

  it("keeps the project's own rounding through a sync", () => {
    const first = sync(stateWith([]));
    const id = projectNamed(first, "Acme - Support")._id;
    const timeRounding = {
      mode: "up" as const,
      stepMinutes: 15,
      minimumMinutes: 30,
    };
    const rounded = {
      ...first,
      projects: first.projects.map((project) =>
        project._id === id ? { ...project, timeRounding } : project,
      ),
    };

    const again = sync(
      rounded,
      snapshot((copy) => {
        copy.projects[0]!.name = "Acme - Support 2027";
      }),
    );

    expect(
      again.projects.find((project) => project._id === id)?.timeRounding,
    ).toEqual(timeRounding);
  });

  it("archives a project and a task the snapshot lacks, and restores them when they return", () => {
    const first = sync(stateWith([]));
    const acmeId = projectNamed(first, "Acme - Support")._id;

    const gone = sync(
      first,
      snapshot((copy) => {
        copy.projects[0]!.tasks = copy.projects[0]!.tasks.filter(
          (task) => task.remoteId !== "1002",
        );
        copy.projects = copy.projects.filter(
          (project) => project.remoteId !== "GLOBEX-INT",
        );
        copy.projects.push({
          ...structuredClone(fixtureSnapshot.projects[0]!),
          remoteId: "ACME-OPS",
          code: "ACME-OPS",
          name: "Acme - Ops",
          complete: false,
          tasks: [],
        });
      }),
    );
    const acme = gone.projects.find((project) => project._id === acmeId)!;
    expect(
      acme.tasks.find((task) => task.source?.remoteId === "1002"),
    ).toMatchObject({
      status: "archived",
      archivedAt: 5_000,
      archivedByMissingSync: true,
    });
    // Already archived as complete: missing changes nothing.
    expect(projectNamed(gone, "Globex - Internal")).toMatchObject({
      status: "archived",
      archivedBySource: true,
    });

    const opsGone = sync(gone);
    expect(projectNamed(opsGone, "Acme - Ops")).toMatchObject({
      status: "archived",
      archivedByMissingSync: true,
    });
    expect(opsGone.result.archived).toBe(1);
    expect(
      opsGone.projects
        .find((project) => project._id === acmeId)!
        .tasks.find((task) => task.source?.remoteId === "1002"),
    ).toMatchObject({
      status: "active",
      archivedAt: undefined,
      archivedByMissingSync: undefined,
    });

    const opsBack = sync(
      opsGone,
      snapshot((copy) => {
        copy.projects.push({
          ...structuredClone(fixtureSnapshot.projects[0]!),
          remoteId: "ACME-OPS",
          code: "ACME-OPS",
          name: "Acme - Ops",
          complete: false,
          tasks: [],
        });
      }),
    );
    expect(projectNamed(opsBack, "Acme - Ops")).toMatchObject({
      status: "active",
      archivedByMissingSync: undefined,
    });
    expect(opsBack.result.restored).toBe(1);
  });

  it("archives a project the source completes and restores it when the source reopens it", () => {
    const first = sync(stateWith([]));
    expect(projectNamed(first, "Globex - Internal").status).toBe("archived");

    const reopened = sync(
      first,
      snapshot((copy) => {
        copy.projects[1]!.complete = false;
      }),
    );

    expect(projectNamed(reopened, "Globex - Internal")).toMatchObject({
      status: "active",
      archivedBySource: undefined,
    });
    expect(reopened.result.restored).toBe(1);

    const completed = sync(reopened);
    expect(projectNamed(completed, "Globex - Internal").status).toBe(
      "archived",
    );
    expect(completed.result.archived).toBe(1);
  });

  it("leaves a project the user archived by hand archived when the source reopens it", () => {
    const local = localProject("globex", {
      name: "Globex",
      code: "GLOBEX-INT",
      status: "archived",
    });

    const next = sync(
      stateWith([local]),
      snapshot((copy) => {
        copy.projects[1]!.complete = false;
      }),
    );

    const globex = next.projects.find((project) => project._id === "globex")!;
    expect(globex.status).toBe("archived");
    expect(globex.archivedBySource).toBeUndefined();
  });

  it("keeps a hand archive of an active managed project through a sync, and lets the user restore it", () => {
    const first = sync(stateWith([]));
    const acmeId = projectNamed(first, "Acme - Support")._id;
    const archived = {
      ...first,
      projects: updateProject(first.projects, acmeId, { status: "archived" }),
    };

    const next = sync(archived);

    const acme = next.projects.find((project) => project._id === acmeId)!;
    expect(acme.status).toBe("archived");
    expect(acme.archivedBySource).toBeUndefined();
    const restored = restoreProject(next.projects, acmeId, next.projectSources);
    expect(restored.refusal).toBeUndefined();
    expect(
      restored.projects.find((project) => project._id === acmeId)?.status,
    ).toBe("active");
  });

  it("links a task without a source by name, so its time stays, and confirms a Not known yet task", () => {
    const local = localProject("acme", {
      code: "ACME-SUP",
      tasks: [
        localTask("login", {
          name: "ticket #101 -  login",
          commitAs: "waiting",
          favoritedAt: 9,
          pinnedSlot: "3",
          budgetMs: 1,
        }),
        localTask("mine", { name: "Internal notes" }),
      ],
    });

    const next = sync(stateWith([local]));

    const tasks = next.projects.find(
      (project) => project._id === "acme",
    )!.tasks;
    expect(tasks.find((task) => task._id === "login")).toMatchObject({
      name: "Ticket #101 - Login",
      commitAs: undefined,
      favoritedAt: 9,
      pinnedSlot: "3",
      budgetMs: 8 * 3_600_000,
      source: { remoteId: "1001" },
    });
    // A task the source doesn't know stays as it was.
    expect(tasks.find((task) => task._id === "mine")).toEqual(
      localTask("mine", { name: "Internal notes" }),
    );
    expect(tasks).toHaveLength(4);
  });

  it("never links a shared project with the same code or name: it adds the source project as a new one", () => {
    const team = { connectionId: "team-1" };
    const byCode = localProject("shared-code", {
      name: "Acme",
      code: "ACME-SUP",
      team,
    });
    const byName = localProject("shared-name", {
      name: "Globex - Internal",
      team,
    });

    const next = sync(stateWith([byCode, byName]));

    expect(next.projects.slice(0, 2)).toEqual([byCode, byName]);
    expect(next.projects.slice(2)).toEqual([
      expect.objectContaining({
        _id: expect.stringMatching(/^project-new-/),
        name: "Acme - Support",
        source: expect.objectContaining({ remoteId: "ACME-SUP" }),
      }),
      expect.objectContaining({
        _id: expect.stringMatching(/^project-new-/),
        name: "Globex - Internal",
        source: expect.objectContaining({ remoteId: "GLOBEX-INT" }),
      }),
    ]);
    expect(next.projects.slice(2).every((project) => !project.team)).toBe(true);
    expect(next.projectSources.c1!.held).toEqual([]);
    expect(next.result).toMatchObject({
      linked: 0,
      created: 2,
      held: 0,
    });
    // The next sync follows them by their remote IDs.
    expect(sync(next).result).toMatchObject({ created: 0, unchanged: 2 });
  });
});

describe("a hand restore of what the source archived", () => {
  it("is refused for a project the source marks complete, and names the source", () => {
    const first = sync(stateWith([]));
    const globex = projectNamed(first, "Globex - Internal");

    const restored = restoreProject(
      first.projects,
      globex._id,
      first.projectSources,
    );

    expect(restored).toEqual({
      projects: first.projects,
      refusal: "Example planner marks this project complete.",
    });
  });

  it("is refused through a plain status change too, so no path brings it back", () => {
    const first = sync(stateWith([]));
    const globex = projectNamed(first, "Globex - Internal");

    const updated = updateProject(first.projects, globex._id, {
      status: "active",
    });

    expect(updated.find((project) => project._id === globex._id)).toEqual(
      globex,
    );
  });

  it("is refused for a project the source no longer has", () => {
    const first = sync(stateWith([]));
    const acmeId = projectNamed(first, "Acme - Support")._id;
    const gone = sync(
      first,
      snapshot((copy) => {
        copy.projects = copy.projects.slice(1);
      }),
    );

    expect(restoreProject(gone.projects, acmeId, gone.projectSources)).toEqual({
      projects: gone.projects,
      refusal: "This project is no longer in Example planner.",
    });
  });

  it("is refused for a task the source closed, or no longer has", () => {
    const first = sync(stateWith([]));
    const acmeId = projectNamed(first, "Acme - Support")._id;
    const gone = sync(
      first,
      snapshot((copy) => {
        copy.projects[0]!.tasks = copy.projects[0]!.tasks.filter(
          (task) => task.remoteId !== "1002",
        );
      }),
    );
    const taskOf = (remoteId: string) =>
      projectNamed(gone, "Acme - Support").tasks.find(
        (task) => task.source?.remoteId === remoteId,
      )!;

    expect(
      restoreProjectTask(
        gone.projects,
        acmeId,
        taskOf("1003")._id,
        gone.projectSources,
        () => 1,
      ),
    ).toEqual({
      projects: gone.projects,
      refusal: "Example planner closed this task.",
    });
    expect(
      restoreProjectTask(
        gone.projects,
        acmeId,
        taskOf("1002")._id,
        gone.projectSources,
        () => 1,
      ),
    ).toEqual({
      projects: gone.projects,
      refusal: "This task is no longer in Example planner.",
    });
  });

  it("is refused when a picker names a task the source closed, with the reason", () => {
    const first = sync(stateWith([]));
    const acme = projectNamed(first, "Acme - Support");

    const given = createOrRestoreProjectTask(
      first.projects,
      acme._id,
      { name: "ticket #099 - time zone" },
      createFactories(),
      first.projectSources,
    );

    expect(given).toEqual({
      projects: first.projects,
      outcome: "refused",
      refusal: "Example planner closed this task.",
    });
  });

  it("restores a task the user archived by hand", () => {
    const first = sync(stateWith([]));
    const acmeId = projectNamed(first, "Acme - Support")._id;
    const login = projectNamed(first, "Acme - Support").tasks[0]!;
    const archived = setProjectTaskStatus(
      first.projects,
      acmeId,
      login._id,
      "archived",
      () => 1,
    );

    const restored = restoreProjectTask(
      archived,
      acmeId,
      login._id,
      first.projectSources,
      () => 1,
    );

    expect(restored.refusal).toBeUndefined();
    expect(
      restored.projects
        .find((project) => project._id === acmeId)!
        .tasks.find((task) => task._id === login._id)?.status,
    ).toBe("active");
  });
});

describe("resolveHeldSourceProject", () => {
  function held() {
    const local = localProject("mine", {
      name: "Acme - Support",
      displayName: "Support",
      tasks: [localTask("login", { name: "Ticket #101 - Login" })],
    });
    return sync(stateWith([local]));
  }

  it("links the held project to the local project the user picks", () => {
    const next = resolveHeldSourceProject(
      held(),
      CONNECTION,
      "ACME-SUP",
      { kind: "link", projectId: "mine" },
      createFactories(),
    );

    expect(next.result).toEqual({ kind: "linked", projectId: "mine" });
    const mine = next.projects.find((project) => project._id === "mine")!;
    expect(mine).toMatchObject({
      displayName: "Support",
      code: "ACME-SUP",
      source: { remoteId: "ACME-SUP", connectionId: "c1" },
      budget: { asOf: "2026-10-31T23:59:59.000Z" },
    });
    expect(mine.tasks[0]).toMatchObject({
      _id: "login",
      source: { remoteId: "1001" },
    });
    expect(next.projectSources.c1!.held).toEqual([]);
    // The next sync follows it by its remote ID: nothing is held again.
    const after = sync(next);
    expect(after.result).toMatchObject({ held: 0, unchanged: 2 });
  });

  it("keeps the picked project's display name, and asks about its Not known yet tasks", () => {
    const local = localProject("mine", {
      name: "acme - support",
      displayName: undefined,
      tasks: [localTask("wait", { name: "Login bug", commitAs: "waiting" })],
    });
    const state = sync(stateWith([local]));

    const next = resolveHeldSourceProject(
      state,
      CONNECTION,
      "ACME-SUP",
      { kind: "link", projectId: "mine" },
      createFactories(),
    );

    expect(next.result).toEqual({
      kind: "linked",
      projectId: "mine",
      waitingQuestion: {
        projectId: "mine",
        choices: [
          {
            taskId: "wait",
            name: "Login bug",
            newNames: ["Ticket #101 - Login", "Ticket #102 - Export"],
          },
        ],
      },
    });
    expect(
      next.projects.find((project) => project._id === "mine"),
    ).toMatchObject({ name: "Acme - Support", displayName: "acme - support" });
  });

  it("adds the held project as a new one, and leaves the local one alone", () => {
    const before = held();
    const next = resolveHeldSourceProject(
      before,
      CONNECTION,
      "ACME-SUP",
      { kind: "addAsNew" },
      createFactories(),
    );

    expect(next.result).toEqual({
      kind: "added",
      projectId: expect.stringMatching(/^project-new-/),
    });
    expect(next.projects.find((project) => project._id === "mine")).toEqual(
      before.projects.find((project) => project._id === "mine"),
    );
    expect(next.projects).toHaveLength(3);
    expect(next.projectSources.c1!.held).toEqual([]);
    expect(sync(next).result.held).toBe(0);
  });

  it("names the local project a held one would link to", () => {
    const state = held();
    const [waiting] = state.projectSources.c1!.held;

    expect(findHeldSourceMatch(state.projects, waiting!)?._id).toBe("mine");
    expect(findHeldSourceMatch([], waiting!)).toBeUndefined();
  });

  it("refuses to link a shared or managed project", () => {
    const state = held();
    const shared = {
      ...state,
      projects: state.projects.map((project) =>
        project._id === "mine"
          ? { ...project, team: { connectionId: "team-1" } }
          : project,
      ),
    };

    const next = resolveHeldSourceProject(
      shared,
      CONNECTION,
      "ACME-SUP",
      { kind: "link", projectId: "mine" },
      createFactories(),
    );

    expect(next.result).toEqual({ kind: "notLinkable" });
    expect(next.projects).toBe(shared.projects);
  });
});

describe("the Not known yet question", () => {
  it("asks about the waiting tasks of a project the sync added tasks to", () => {
    const local = localProject("acme", {
      code: "ACME-SUP",
      tasks: [
        localTask("wait", { name: "Login bug", commitAs: "waiting" }),
        localTask("other", { name: "Notes" }),
      ],
    });

    const next = sync(stateWith([local]));

    expect(next.result.waitingQuestions).toEqual([
      {
        projectId: "acme",
        choices: [
          {
            taskId: "wait",
            name: "Login bug",
            // Closed at the source, so archived: not a task to pick.
            newNames: ["Ticket #101 - Login", "Ticket #102 - Export"],
          },
        ],
      },
    ]);
    // A sync that adds nothing asks nothing.
    expect(sync(next).result.waitingQuestions).toEqual([]);
  });

  it("makes a waiting task the source task the user picks, so its time commits as that task", () => {
    const local = localProject("acme", {
      code: "ACME-SUP",
      tasks: [
        localTask("wait", {
          name: "Login bug",
          commitAs: "waiting",
          favoritedAt: 3,
        }),
        localTask("later", { name: "Export later", commitAs: "waiting" }),
        localTask("off", { name: "Off the books", commitAs: "waiting" }),
      ],
    });
    const synced = sync(stateWith([local]));

    const answered = answerSourceWaitingTasks(
      synced.projects,
      "acme",
      {
        wait: {
          expectedName: "Login bug",
          kind: "rename",
          name: "Ticket #101 - Login",
        },
        later: { expectedName: "Export later", kind: "wait" },
        off: { expectedName: "Off the books", kind: "local" },
      },
      () => false,
    );

    expect(answered.matchedCount).toBe(1);
    const tasks = answered.projects[0]!.tasks;
    expect(tasks.filter((task) => task.name === "Ticket #101 - Login")).toEqual(
      [
        expect.objectContaining({
          _id: "wait",
          commitAs: undefined,
          favoritedAt: 3,
          budgetMs: 8 * 3_600_000,
          source: expect.objectContaining({ remoteId: "1001" }),
        }),
      ],
    );
    expect(tasks.find((task) => task._id === "later")?.commitAs).toBe(
      "waiting",
    );
    expect(tasks.find((task) => task._id === "off")?.commitAs).toBe("local");
    // The next sync follows the waiting task as the source's.
    const after = sync({ ...synced, projects: answered.projects });
    expect(
      after.projects[0]!.tasks.filter(
        (task) => task.source?.remoteId === "1001",
      ),
    ).toHaveLength(1);
  });

  it("leaves a waiting task waiting when the source task it picks is in use", () => {
    const local = localProject("acme", {
      code: "ACME-SUP",
      tasks: [localTask("wait", { name: "Login bug", commitAs: "waiting" })],
    });
    const synced = sync(stateWith([local]));
    const login = synced.projects[0]!.tasks.find(
      (task) => task.name === "Ticket #101 - Login",
    )!;

    const answered = answerSourceWaitingTasks(
      synced.projects,
      "acme",
      {
        wait: {
          expectedName: "Login bug",
          kind: "rename",
          name: "Ticket #101 - Login",
        },
      },
      (taskId) => taskId === login._id,
    );

    expect(answered.matchedCount).toBe(0);
    expect(answered.projects).toBe(synced.projects);
  });
});

describe("the connection's sync time", () => {
  it("is the time the local API answered, after a snapshot or a no-change answer", () => {
    const synced = syncProjectSource(
      stateWith([]),
      CONNECTION,
      snapshot(),
      createFactories(),
      { syncedAt: 7_000 },
    );
    expect(synced.projectSources.c1!.syncedAt).toBe(7_000);

    const confirmed = confirmProjectSourceUnchanged(synced, "c1", 9_000);
    expect(confirmed.projectSources.c1).toEqual({
      ...synced.projectSources.c1,
      syncedAt: 9_000,
    });
    expect(confirmed.projects).toBe(synced.projects);
    // Nothing to confirm for a connection the web holds nothing from.
    expect(confirmProjectSourceUnchanged(synced, "c2", 9_000)).toBe(synced);
  });
});

describe("a budget the user overrode", () => {
  /** Acme after a first sync, its Login task overridden with `overrideMs`. */
  function overridden(overrideMs: number) {
    const synced = sync(stateWith([]));
    const acme = projectNamed(synced, "Acme - Support");
    const login = acme.tasks.find(
      (task) => task.name === "Ticket #101 - Login",
    )!;
    login.budgetOverrideMs = overrideMs;
    return { synced, loginId: login._id };
  }

  function login(state: ProjectSourceSyncState, loginId: string) {
    return projectNamed(state, "Acme - Support").tasks.find(
      (task) => task._id === loginId,
    )!;
  }

  it("keeps the override through a sync, while the source's budget moves under it", () => {
    const { synced, loginId } = overridden(12 * 3_600_000);

    const next = sync(
      synced,
      snapshot((copy) => {
        copy.projects[0]!.tasks[0]!.estimateHours = 9;
      }),
    );

    expect(login(next, loginId)).toMatchObject({
      budgetMs: 9 * 3_600_000,
      budgetOverrideMs: 12 * 3_600_000,
    });
  });

  it("drops the override once the source's budget reads the same", () => {
    const { synced, loginId } = overridden(12 * 3_600_000);

    const next = sync(
      synced,
      snapshot((copy) => {
        copy.projects[0]!.tasks[0]!.estimateHours = 12;
      }),
    );

    expect(login(next, loginId).budgetOverrideMs).toBeUndefined();
    expect(login(next, loginId).budgetMs).toBe(12 * 3_600_000);
  });

  it("makes the overridden budget the task's own when the source goes", () => {
    const { synced, loginId } = overridden(12 * 3_600_000);

    const next = disconnectProjectSource(synced, "c1");

    expect(login(next, loginId).budgetMs).toBe(12 * 3_600_000);
    expect(login(next, loginId)).not.toHaveProperty("budgetOverrideMs");
  });
});

describe("disconnectProjectSource", () => {
  it("turns the connection's managed projects into local ones and forgets the connection", () => {
    const local = localProject("other", { name: "Mine" });
    const synced = sync(stateWith([local]));

    const next = disconnectProjectSource(synced, "c1");

    expect(next.projectSources).toEqual({});
    const acme = projectNamed(next, "Acme - Support");
    expect(acme.source).toBeUndefined();
    expect(acme.tasks.every((task) => task.source === undefined)).toBe(true);
    // Everything else stays: the name, code, budget, and the archive.
    expect(acme).toMatchObject({ code: "ACME-SUP", client: "Acme inc." });
    expect(projectNamed(next, "Globex - Internal").status).toBe("archived");
    expect(next.projects.find((project) => project._id === "other")).toBe(
      local,
    );
  });

  it("drops the connection's time sync targets, since its projects are no longer managed, and keeps the others", () => {
    const target = { projectRemoteId: "ACME-SUP", taskRemoteId: "1001" };
    const local = localProject("other", {
      name: "Mine",
      timeSyncTargets: {
        [CONNECTION.pluginId]: { c1: target, c2: target },
      },
    });
    const synced = sync(stateWith([local]));

    const next = disconnectProjectSource(synced, "c1");

    expect(
      next.projects.find((project) => project._id === "other")?.timeSyncTargets,
    ).toEqual({ [CONNECTION.pluginId]: { c2: target } });
  });

  it("keeps the targets through a sync of the project's own source", () => {
    const target = { projectRemoteId: "GLOBEX-INT", taskRemoteId: "7" };
    const synced = sync(stateWith([]));
    const acme = projectNamed(synced, "Acme - Support");
    const targeted = {
      ...synced,
      projects: synced.projects.map((project) =>
        project === acme
          ? {
              ...project,
              timeSyncTargets: { chronops: { t1: target } },
            }
          : project,
      ),
    };

    const next = sync(targeted);

    expect(projectNamed(next, "Acme - Support").timeSyncTargets).toEqual({
      chronops: { t1: target },
    });
  });

  it("drops the connection's task overrides with its targets, and keeps a task's override through a sync of its own source (#1100)", () => {
    const target = { projectRemoteId: "ACME-SUP", taskRemoteId: "1001" };
    const local = localProject("other", {
      name: "Mine",
      tasks: [
        {
          _id: "writing",
          name: "Writing",
          status: "active",
          createdAt: 1,
          timeSyncTargets: {
            [CONNECTION.pluginId]: { c1: target, c2: "dontSend" },
          },
        },
      ],
    });
    const synced = sync(stateWith([local]));
    const acme = projectNamed(synced, "Acme - Support");
    const overridden = {
      ...synced,
      projects: synced.projects.map((project) =>
        project === acme
          ? {
              ...project,
              tasks: project.tasks.map((task) => ({
                ...task,
                timeSyncTargets: { chronops: { t1: "dontSend" as const } },
              })),
            }
          : project,
      ),
    };

    const resynced = sync(overridden);
    expect(
      projectNamed(resynced, "Acme - Support").tasks.map(
        (task) => task.timeSyncTargets,
      ),
    ).toEqual(acme.tasks.map(() => ({ chronops: { t1: "dontSend" } })));

    const next = disconnectProjectSource(resynced, "c1");
    expect(
      next.projects.find((project) => project._id === "other")?.tasks[0]
        ?.timeSyncTargets,
    ).toEqual({ [CONNECTION.pluginId]: { c2: "dontSend" } });
  });
});
