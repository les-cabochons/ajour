import { describe, expect, it } from "vitest";
import type {
  LocalProject,
  LocalProjectSourceBudget,
  LocalProjectTask,
  LocalTimesheetEntry,
  LocalTimesheetEntryCommit,
} from "@/domain/local-state";
import {
  budgetEntries,
  notCountedMs,
  projectBudgetFigures,
  projectBudgetPatch,
  reconciliation,
  remainingEstimate,
  sourceRemainingMs,
  sourceTaskUsage,
  withProjectBudgetFolded,
} from "@/domain/projects/project-budget";

/*
 * A project's budget figures' computed lines (#509, ADR 0016): Not counted yet, the
 * estimated Remaining and the reconciliation, from the entries, their
 * committed copies and the time the source's figures are from.
 */

const HOUR = 3_600_000;
const AS_OF = "2026-10-31T23:59:59.000Z";
const BEFORE = Date.parse("2026-10-30T12:00:00.000Z");
const AFTER = Date.parse("2026-11-01T09:00:00.000Z");

const project: Pick<LocalProject, "_id"> = { _id: "acme" };

let nextId = 1;
function entry(
  overrides: Partial<LocalTimesheetEntry> & {
    commit?: LocalTimesheetEntryCommit;
  },
): LocalTimesheetEntry {
  return {
    _id: `e${nextId++}`,
    localDate: "2026-10-28",
    projectId: "acme",
    taskId: "login",
    label: "",
    durationMs: 2 * HOUR,
    sourceBlockIds: [],
    committedAt: 1,
    ...overrides,
  };
}

/** The entry's committed copy, as the timesheet tool got it. */
function committed(
  at: number,
  overrides: Partial<LocalTimesheetEntryCommit> = {},
): LocalTimesheetEntryCommit {
  return {
    at,
    localDate: "2026-10-28",
    projectId: "acme",
    taskId: "login",
    durationMs: 2 * HOUR,
    ...overrides,
  };
}

describe("notCountedMs", () => {
  it("counts an entry that was never committed", () => {
    expect(notCountedMs(project, [entry({})], AS_OF)).toBe(2 * HOUR);
  });

  it("leaves out an entry committed before the source's time, unchanged", () => {
    expect(
      notCountedMs(project, [entry({ commit: committed(BEFORE) })], AS_OF),
    ).toBe(0);
  });

  it("counts an entry committed after the source's time", () => {
    expect(
      notCountedMs(project, [entry({ commit: committed(AFTER) })], AS_OF),
    ).toBe(2 * HOUR);
  });

  it("counts a commit of local time, which never reached the timesheet tool", () => {
    expect(
      notCountedMs(
        project,
        [entry({ commit: committed(BEFORE, { local: true }) })],
        AS_OF,
      ),
    ).toBe(2 * HOUR);
  });

  it("counts only the difference a stale entry makes: reported at 8 hours, now 9, adds 1", () => {
    const stale = entry({
      durationMs: 9 * HOUR,
      commit: committed(BEFORE, { durationMs: 8 * HOUR, stale: true }),
    });

    expect(notCountedMs(project, [stale], AS_OF)).toBe(1 * HOUR);
  });

  it("adds nothing for an entry moved to another task of the project", () => {
    const moved = entry({
      taskId: "export",
      commit: committed(BEFORE, { stale: true }),
    });

    expect(notCountedMs(project, [moved], AS_OF)).toBe(0);
  });

  it("subtracts the committed hours of an entry moved off the project", () => {
    const moved = entry({
      projectId: "globex",
      taskId: "follow-up",
      commit: committed(BEFORE, { durationMs: 3 * HOUR, stale: true }),
    });

    expect(notCountedMs(project, [moved, entry({})], AS_OF)).toBe(-1 * HOUR);
  });

  it("counts an entry moved onto the project in full", () => {
    const moved = entry({
      commit: committed(BEFORE, {
        projectId: "globex",
        taskId: "follow-up",
        stale: true,
      }),
    });

    expect(notCountedMs(project, [moved], AS_OF)).toBe(2 * HOUR);
  });

  it("ignores another project's entries", () => {
    expect(notCountedMs(project, [entry({ projectId: "globex" })], AS_OF)).toBe(
      0,
    );
  });

  it("counts from the first day of the budget's period, when it has one", () => {
    const entries = [
      entry({ localDate: "2025-12-31" }),
      entry({ localDate: "2026-01-01" }),
    ];

    expect(notCountedMs(project, entries, AS_OF, "2026-01-01")).toBe(2 * HOUR);
    expect(notCountedMs(project, entries, AS_OF)).toBe(4 * HOUR);
  });
});

describe("budgetEntries with deleted entries", () => {
  const tombstone = (at: number, overrides = {}) => ({
    entryId: "gone",
    commit: committed(at, { durationMs: 3 * HOUR, ...overrides }),
  });

  it("subtracts the committed hours of a deleted entry the source could have", () => {
    const entries = budgetEntries("acme", [entry({})], [tombstone(BEFORE)]);

    expect(notCountedMs(project, entries, AS_OF)).toBe(-1 * HOUR);
  });

  it("leaves out a deleted entry committed after the source's time", () => {
    const entries = budgetEntries("acme", [], [tombstone(AFTER)]);

    expect(notCountedMs(project, entries, AS_OF)).toBe(0);
  });

  it("keeps only the tombstones whose copy was on the project", () => {
    const entries = budgetEntries(
      "acme",
      [],
      [tombstone(BEFORE, { projectId: "globex" })],
    );

    expect(entries).toEqual([]);
  });

  it("counts a deleted entry on the committed side of the reconciliation, and lists it", () => {
    const entries = budgetEntries("acme", [], [tombstone(BEFORE)]);
    const result = reconciliation(
      { _id: "acme", tasks: [] },
      entries,
      { hoursAvailable: true },
      AS_OF,
    );

    expect(result!.committedMs).toBe(3 * HOUR);
    expect(result!.tasks[0]!.entries.map((e) => e._id)).toEqual(["gone"]);
  });
});

describe("remainingEstimate", () => {
  function budget(
    overrides: Partial<LocalProjectSourceBudget>,
  ): LocalProjectSourceBudget {
    return { unit: "hours", consumed: 31.5, asOf: AS_OF, ...overrides };
  }

  it("is the source's remaining hours less Not counted yet", () => {
    expect(
      remainingEstimate(budget({ total: 40, remaining: 8.5 }), 2 * HOUR),
    ).toBe(6.5 * HOUR);
  });

  it("goes below zero once the hours not counted pass what remains", () => {
    expect(remainingEstimate(budget({ remaining: 1 }), 3 * HOUR)).toBe(
      -2 * HOUR,
    );
  });

  it("takes the total less the consumed hours when the source gives no remaining", () => {
    expect(remainingEstimate(budget({ total: 40 }), 0)).toBe(8.5 * HOUR);
  });

  it("has nothing to estimate without a total or a remaining", () => {
    expect(remainingEstimate(budget({}), 0)).toBeUndefined();
  });

  it("estimates nothing for a money budget, until money converts to hours", () => {
    expect(
      remainingEstimate(
        budget({ unit: "money", total: 20000, remaining: 800 }),
        2 * HOUR,
      ),
    ).toBeUndefined();
  });
});

describe("reconciliation", () => {
  /** Login has 5:15 for the user at the source, Export none, Notes is local. */
  const managed: Pick<LocalProject, "_id" | "tasks"> = {
    _id: "acme",
    tasks: [
      {
        _id: "login",
        name: "Ticket #101 - Login",
        status: "active",
        createdAt: 1,
        source: { remoteId: "1001", assigned: true, myHours: 5.25 },
      },
      {
        _id: "export",
        name: "Ticket #102 - Export",
        status: "active",
        createdAt: 1,
        source: { remoteId: "1002", assigned: false, myHours: 0 },
      },
      { _id: "notes", name: "Notes", status: "active", createdAt: 1 },
    ],
  };
  const me = { hoursAvailable: true };

  it("finds nothing to show when what the user committed matches the source", () => {
    const entries = [
      entry({ commit: committed(BEFORE, { durationMs: 3 * HOUR }) }),
      entry({ commit: committed(BEFORE, { durationMs: 2.25 * HOUR }) }),
    ];

    expect(reconciliation(managed, entries, me, AS_OF)).toEqual({
      sourceMs: 5.25 * HOUR,
      committedMs: 5.25 * HOUR,
      differenceMs: 0,
      tasks: [],
    });
  });

  it("lists the task the source has less of, with the entries committed before its time", () => {
    const counted = entry({
      commit: committed(BEFORE, { durationMs: 3 * HOUR }),
    });
    const later = entry({ commit: committed(AFTER) });

    const result = reconciliation(managed, [counted, later], me, AS_OF);

    expect(result).toMatchObject({
      sourceMs: 5.25 * HOUR,
      committedMs: 3 * HOUR,
      differenceMs: 2.25 * HOUR,
    });
    expect(result!.tasks).toEqual([
      {
        taskId: "login",
        name: "Ticket #101 - Login",
        sourceMs: 5.25 * HOUR,
        committedMs: 3 * HOUR,
        entries: [counted],
      },
    ]);
  });

  it("compares each task on its committed copy, and leaves local commits out", () => {
    const entries = [
      entry({ commit: committed(BEFORE, { durationMs: 5.25 * HOUR }) }),
      // Now on Login, but the timesheet tool has it on Export.
      entry({ commit: committed(BEFORE, { taskId: "export", stale: true }) }),
      entry({
        taskId: "notes",
        commit: committed(BEFORE, { taskId: "notes", local: true }),
      }),
    ];

    expect(
      reconciliation(managed, entries, me, AS_OF)!.tasks.map((task) => [
        task.taskId,
        task.sourceMs,
        task.committedMs,
      ]),
    ).toEqual([["export", 0, 2 * HOUR]]);
  });

  it("counts from the first day the source's hours cover, when it says", () => {
    const entries = [
      entry({
        commit: committed(BEFORE, {
          localDate: "2026-09-30",
          durationMs: HOUR,
        }),
      }),
      entry({ commit: committed(BEFORE, { durationMs: 5.25 * HOUR }) }),
    ];

    expect(
      reconciliation(
        managed,
        entries,
        { hoursAvailable: true, hoursSince: "2026-10-01" },
        AS_OF,
      )!.tasks,
    ).toEqual([]);
    expect(reconciliation(managed, entries, me, AS_OF)!.differenceMs).toBe(
      HOUR,
    );
  });

  it("reads Z as the source's hours less what the user committed, not the tasks' differences added up", () => {
    // Login is 2:15 short, Export 2:15 over: the totals match.
    const entries = [
      entry({ commit: committed(BEFORE, { durationMs: 3 * HOUR }) }),
      entry({
        commit: committed(BEFORE, {
          taskId: "export",
          durationMs: 2.25 * HOUR,
        }),
      }),
    ];
    const result = reconciliation(managed, entries, me, AS_OF)!;

    expect(result.tasks).toHaveLength(2);
    expect(result.differenceMs).toBe(0);

    const short = reconciliation(
      managed,
      [entry({ commit: committed(BEFORE, { durationMs: 3 * HOUR }) })],
      me,
      AS_OF,
    )!;
    expect(short.differenceMs).toBe(2.25 * HOUR);
  });

  it("leaves a task with no hours from the source out of the comparison and both totals", () => {
    const entries = [
      entry({ commit: committed(BEFORE, { durationMs: 5.25 * HOUR }) }),
      entry({ commit: committed(BEFORE, { taskId: "export" }) }),
    ];
    const unknown = {
      ...managed,
      tasks: managed.tasks.map((task) =>
        task._id === "export"
          ? { ...task, source: { remoteId: "1002", assigned: false } }
          : task,
      ),
    };

    expect(reconciliation(unknown, entries, me, AS_OF)).toEqual({
      sourceMs: 5.25 * HOUR,
      committedMs: 5.25 * HOUR,
      differenceMs: 0,
      tasks: [],
    });
  });

  it("treats the hours a task kept from an earlier snapshot, once it left the source, as unknown", () => {
    const entries = [
      entry({ commit: committed(BEFORE, { durationMs: 5.25 * HOUR }) }),
    ];
    // Export left the source; its myHours are from the report before.
    const gone = {
      ...managed,
      tasks: managed.tasks.map((task) =>
        task._id === "export"
          ? {
              ...task,
              status: "archived" as const,
              archivedByMissingSync: true as const,
              source: { remoteId: "1002", assigned: false, myHours: 5 },
            }
          : task,
      ),
    };

    expect(reconciliation(gone, entries, me, AS_OF)).toMatchObject({
      sourceMs: 5.25 * HOUR,
      differenceMs: 0,
      tasks: [],
    });
  });

  it("shows time committed on tasks the project no longer has as one row", () => {
    const entries = [
      entry({ commit: committed(BEFORE, { durationMs: 5.25 * HOUR }) }),
      entry({ commit: committed(BEFORE, { taskId: "gone-1" }) }),
      entry({ commit: committed(BEFORE, { taskId: "gone-2" }) }),
      entry({ commit: committed(BEFORE, { taskId: undefined }) }),
    ];

    const rows = reconciliation(managed, entries, me, AS_OF)!.tasks;

    expect(rows.map((row) => [row.name, row.committedMs])).toEqual([
      ["No task", 2 * HOUR],
      ["A removed task", 4 * HOUR],
    ]);
  });

  it("ignores a difference under a minute, which is the source's rounding", () => {
    const entries = [
      entry({
        commit: committed(BEFORE, { durationMs: 5.25 * HOUR + 20_000 }),
      }),
    ];

    expect(reconciliation(managed, entries, me, AS_OF)!.tasks).toEqual([]);
  });

  it("is unavailable when the source can't give the user's hours", () => {
    const entries = [entry({ commit: committed(BEFORE) })];

    expect(
      reconciliation(managed, entries, { hoursAvailable: false }, AS_OF),
    ).toBeNull();
    expect(reconciliation(managed, entries, undefined, AS_OF)).toBeNull();
  });
});

describe("sourceRemainingMs", () => {
  it("is the source's remaining hours in milliseconds", () => {
    expect(
      sourceRemainingMs({
        unit: "hours",
        consumed: 31.5,
        remaining: 8.5,
        asOf: AS_OF,
      }),
    ).toBe(8.5 * HOUR);
  });
});

describe("re-committing after the source's time (known limitation)", () => {
  it("counts the whole entry again until a snapshot passes the re-commit, because commit keeps only the latest copy", () => {
    // Committed 2:00 before asOf, edited to 3:00 and committed again after.
    const recommitted = entry({
      durationMs: 3 * HOUR,
      commit: committed(AFTER, { durationMs: 3 * HOUR }),
    });

    expect(notCountedMs(project, [recommitted], AS_OF)).toBe(3 * HOUR);
  });
});

describe("sourceTaskUsage", () => {
  /** A source task of the project, with the source's worked hours. */
  function sourceTask(
    _id: string,
    workedHours: number | undefined,
    overrides: Partial<LocalProjectTask> = {},
  ): LocalProjectTask {
    return {
      _id,
      name: _id,
      status: "active",
      createdAt: 1,
      source: {
        remoteId: `remote-${_id}`,
        assigned: true,
        ...(workedHours === undefined ? {} : { workedHours }),
      },
      ...overrides,
    };
  }

  it("adds the user's time the source can't have yet to the source's hours for everyone", () => {
    // The source has 3.5 hours on Login, one of the user's committed 2-hour
    // entries among them. The other was never committed.
    const usage = sourceTaskUsage(
      { _id: "acme", tasks: [sourceTask("login", 3.5)] },
      [entry({ commit: committed(BEFORE) }), entry({})],
      AS_OF,
    );

    expect(usage.get("login")).toEqual({
      sourceMs: 3.5 * HOUR,
      notCountedMs: 2 * HOUR,
    });
  });

  it("counts the task's whole life, not only the budget's period", () => {
    const usage = sourceTaskUsage(
      { _id: "acme", tasks: [sourceTask("login", 0)] },
      [entry({ localDate: "2025-03-04" })],
      AS_OF,
    );

    expect(usage.get("login")?.notCountedMs).toBe(2 * HOUR);
  });

  it("takes the committed hours off the task an entry left, and counts them on the task it went to", () => {
    // Committed on Login before asOf, then moved to Export.
    const moved = entry({ taskId: "export", commit: committed(BEFORE) });
    const usage = sourceTaskUsage(
      {
        _id: "acme",
        tasks: [sourceTask("login", 5), sourceTask("export", 1)],
      },
      [moved],
      AS_OF,
    );

    expect(usage.get("login")?.notCountedMs).toBe(-2 * HOUR);
    expect(usage.get("export")?.notCountedMs).toBe(2 * HOUR);
  });

  it("leaves out a task the source gives no worked hours for, and one that left the source", () => {
    const usage = sourceTaskUsage(
      {
        _id: "acme",
        tasks: [
          sourceTask("export", undefined),
          sourceTask("design", 4, {
            status: "archived",
            archivedByMissingSync: true,
          }),
          { _id: "local", name: "Local", status: "active", createdAt: 1 },
        ],
      },
      [entry({ taskId: "local" })],
      AS_OF,
    );

    expect([...usage.keys()]).toEqual([]);
  });
});

/*
 * A project's own budget in its three formats: per task, monthly and fixed.
 * The user may type their own over a managed project's, and add an
 * adjustment that a monthly budget counts in its month only.
 */
describe("projectBudgetFigures", () => {
  const TODAY = "2026-12-10";
  const SOURCE = {
    pluginId: "example",
    connectionId: "conn",
    remoteId: "R-1",
    syncedAt: 1,
  };

  function own(overrides: Partial<LocalProject>): LocalProject {
    return {
      _id: "acme",
      name: "Acme",
      color: "#000000",
      icon: "folder",
      status: "active",
      tasks: [],
      ...overrides,
    } as LocalProject;
  }

  const thisMonth = entry({ localDate: "2026-12-03", durationMs: 5 * HOUR });
  const lastMonth = entry({ localDate: "2026-11-28", durationMs: 3 * HOUR });

  it("has no figures without a format", () => {
    expect(projectBudgetFigures(own({}), [thisMonth], TODAY)).toBeUndefined();
  });

  it("counts this month's time against a monthly budget of the user's", () => {
    const figures = projectBudgetFigures(
      own({ budgetFormat: "monthly", budgetMs: 40 * HOUR }),
      [thisMonth, lastMonth],
      TODAY,
    );
    expect(figures).toMatchObject({
      format: "monthly",
      month: "2026-12",
      budgetMs: 40 * HOUR,
      consumedMs: 5 * HOUR,
      usedMs: 5 * HOUR,
      remainingMs: 35 * HOUR,
    });
  });

  it("counts all the time against a fixed budget", () => {
    const figures = projectBudgetFigures(
      own({ budgetFormat: "fixed", budgetMs: 100 * HOUR }),
      [thisMonth, lastMonth],
      TODAY,
    );
    expect(figures).toMatchObject({
      consumedMs: 8 * HOUR,
      remainingMs: 92 * HOUR,
    });
    expect(figures!.month).toBeUndefined();
  });

  it("reads a per task budget without hours as figures with no remaining", () => {
    const figures = projectBudgetFigures(
      own({ budgetFormat: "perTask" }),
      [thisMonth],
      TODAY,
    );
    expect(figures).toMatchObject({ format: "perTask", consumedMs: 5 * HOUR });
    expect(figures!.remainingMs).toBeUndefined();
  });

  it("counts a monthly adjustment in its month only", () => {
    const project = own({
      budgetFormat: "monthly",
      budgetMs: 40 * HOUR,
      budgetAdjustment: { ms: 2 * HOUR, month: "2026-11" },
    });
    expect(
      projectBudgetFigures(project, [thisMonth], TODAY)!.adjustmentMs,
    ).toBe(0);
    expect(
      projectBudgetFigures(project, [lastMonth], "2026-11-20"),
    ).toMatchObject({
      adjustmentMs: 2 * HOUR,
      usedMs: 5 * HOUR,
      remainingMs: 35 * HOUR,
    });
  });

  it("keeps a fixed budget's adjustment whatever the month", () => {
    const figures = projectBudgetFigures(
      own({
        budgetFormat: "fixed",
        budgetMs: 100 * HOUR,
        budgetAdjustment: { ms: -1 * HOUR, month: "2026-01" },
      }),
      [thisMonth],
      TODAY,
    );
    expect(figures).toMatchObject({
      adjustmentMs: -1 * HOUR,
      usedMs: 4 * HOUR,
    });
  });

  describe("on a managed project", () => {
    const budget: LocalProjectSourceBudget = {
      format: "monthly",
      unit: "hours",
      total: 40,
      consumed: 31.5,
      remaining: 8.5,
      since: "2026-11-01",
      asOf: AS_OF,
    };
    // Not committed: the source can't have it yet.
    const notCounted = entry({ localDate: "2026-11-30", durationMs: 2 * HOUR });

    it("reads the source's figures, its period and the user's adjustment for that month", () => {
      const figures = projectBudgetFigures(
        own({
          source: SOURCE,
          budget,
          budgetAdjustment: { ms: 1 * HOUR, month: "2026-11" },
        }),
        [notCounted],
        TODAY,
      );
      expect(figures).toMatchObject({
        format: "monthly",
        month: "2026-11",
        budgetMs: 40 * HOUR,
        overridden: false,
        consumedMs: 31.5 * HOUR,
        notCountedMs: 2 * HOUR,
        adjustmentMs: 1 * HOUR,
        usedMs: 34.5 * HOUR,
        baseRemainingMs: 8.5 * HOUR,
        remainingMs: 5.5 * HOUR,
      });
    });

    it("reads the user's budget over the source's, and keeps the source's format", () => {
      const figures = projectBudgetFigures(
        own({
          source: SOURCE,
          budget,
          budgetFormat: "fixed",
          budgetMs: 50 * HOUR,
        }),
        [],
        TODAY,
      );
      expect(figures).toMatchObject({
        format: "monthly",
        budgetMs: 50 * HOUR,
        sourceBudgetMs: 40 * HOUR,
        overridden: true,
        remainingMs: 18.5 * HOUR,
      });
    });

    it("has no budget when the user cleared the source's", () => {
      const figures = projectBudgetFigures(
        own({ source: SOURCE, budget, budgetMs: 0 }),
        [],
        TODAY,
      );
      expect(figures!.budgetMs).toBeUndefined();
      expect(figures!.remainingMs).toBeUndefined();
    });

    it("reads a source budget from before formats as fixed", () => {
      const { format: _format, ...older } = budget;
      expect(
        projectBudgetFigures(own({ source: SOURCE, budget: older }), [], TODAY)!
          .format,
      ).toBe("fixed");
    });

    it("leaves a money budget to the card's status", () => {
      expect(
        projectBudgetFigures(
          own({ source: SOURCE, budget: { ...budget, unit: "money" } }),
          [],
          TODAY,
        ),
      ).toBeUndefined();
    });
  });
});

describe("projectBudgetPatch", () => {
  const budget: LocalProjectSourceBudget = {
    format: "perTask",
    unit: "hours",
    total: 12,
    consumed: 3,
    since: "2026-12-01",
    asOf: "2026-12-09T20:00:00.000Z",
  };
  const managed = {
    _id: "acme",
    source: {
      pluginId: "example",
      connectionId: "conn",
      remoteId: "R-1",
      syncedAt: 1,
    },
    budget,
  };

  it("saves no budget of the user's when the typed one reads as the source's", () => {
    expect(
      projectBudgetPatch(
        managed,
        { budget: { budgetMs: 12 * HOUR } },
        "2026-12-10",
      ),
    ).toEqual({ budgetMs: undefined });
  });

  it("saves 0 when the user clears the source's budget", () => {
    expect(
      projectBudgetPatch(
        managed,
        { budget: { budgetMs: undefined } },
        "2026-12-10",
      ),
    ).toEqual({ budgetMs: 0 });
  });

  it("stores an adjustment with the month of the budget it was typed for", () => {
    expect(
      projectBudgetPatch(
        managed,
        { adjustment: { adjustmentMs: 90 * 60_000 } },
        "2026-12-10",
      ),
    ).toEqual({ budgetAdjustment: { ms: 90 * 60_000, month: "2026-12" } });
  });

  it("takes the whole budget off a project of the user's own", () => {
    expect(
      projectBudgetPatch({ _id: "acme" }, { format: null }, "2026-12-10"),
    ).toEqual({
      budgetFormat: undefined,
      budgetMs: undefined,
      budgetAdjustment: undefined,
    });
  });
});

describe("withProjectBudgetFolded", () => {
  it("makes the source's budget and format the project's own when its connection goes", () => {
    const folded = withProjectBudgetFolded({
      _id: "acme",
      source: {
        pluginId: "example",
        connectionId: "conn",
        remoteId: "R-1",
        syncedAt: 1,
      },
      budget: {
        format: "monthly",
        unit: "hours",
        total: 40,
        consumed: 1,
        asOf: AS_OF,
      },
    });
    expect(folded).toMatchObject({
      budgetFormat: "monthly",
      budgetMs: 40 * HOUR,
    });
  });

  it("keeps the user's budget over the source's", () => {
    const folded = withProjectBudgetFolded({
      _id: "acme",
      source: {
        pluginId: "example",
        connectionId: "conn",
        remoteId: "R-1",
        syncedAt: 1,
      },
      budget: {
        format: "fixed",
        unit: "hours",
        total: 40,
        consumed: 1,
        asOf: AS_OF,
      },
      budgetMs: 0,
    });
    expect(folded).toMatchObject({
      budgetFormat: "fixed",
      budgetMs: undefined,
    });
  });
});
