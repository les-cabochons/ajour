import { describe, expect, it } from "vitest";
import type { LocalProject, LocalTimesheetEntry } from "@/domain/local-state";
import { DEFAULT_PROJECT_ICON } from "@/domain/projects/project-icon";
import {
  NO_PROPERTY_PLUGINS,
  type ProjectPropertyPlugin,
  type TaskPropertyPlugin,
} from "@/domain/projects/plugin-properties";
import {
  buildCommitLines,
  describeLineNames,
  formatNotSentNames,
  getLineCommitTaskName,
  groupSubmitLines,
  listLineNameSources,
  listSentEntries,
  mergeSubmitComments,
  resolveCommitTaskName,
  resolveLineNameSource,
  summarizeWeek,
  type SubmitLine,
} from "@/domain/time/timesheet-submission";

const HOUR = 60 * 60 * 1000;

const weekDates = [
  "2026-10-05",
  "2026-10-06",
  "2026-10-07",
  "2026-10-08",
  "2026-10-09",
  "2026-10-10",
  "2026-10-11",
];

const capacityTargets = {
  monday: 8 * HOUR,
  tuesday: 8 * HOUR,
  wednesday: 8 * HOUR,
  thursday: 8 * HOUR,
  friday: 8 * HOUR,
  saturday: 0,
  sunday: 0,
};

const projects: LocalProject[] = [
  {
    _id: "atlas",
    name: "Atlas",
    displayName: "Client Atlas",
    color: "#000",
    icon: DEFAULT_PROJECT_ICON,
    status: "active",
    tasks: [
      { _id: "dev", name: "Development", status: "active", createdAt: 1 },
      { _id: "review", name: "Code review", status: "active", createdAt: 1 },
    ],
  },
];

let committedAt = 0;
function entry(
  id: string,
  values: Partial<LocalTimesheetEntry> & { localDate: string },
): LocalTimesheetEntry {
  committedAt += 1;
  return {
    _id: id,
    label: "",
    durationMs: HOUR,
    sourceBlockIds: [],
    committedAt,
    projectId: "atlas",
    taskId: "dev",
    ...values,
  };
}

describe("submit lines", () => {
  const entries = [
    entry("mon-dev-1", { localDate: "2026-10-05", note: "Login form" }),
    entry("mon-review", { localDate: "2026-10-05", taskId: "review" }),
    entry("mon-dev-2", {
      localDate: "2026-10-05",
      durationMs: 2 * HOUR,
      note: "API ",
    }),
    entry("tue-dev", { localDate: "2026-10-06", note: "Login form" }),
    entry("next-week", { localDate: "2026-10-12" }),
  ];

  it("adds up hours and merges comments per task and day by default", () => {
    const sections = groupSubmitLines({
      entries,
      groupBy: "day-task",
      projects,
      weekDates,
    });

    expect(sections.map((section) => section.localDate)).toEqual([
      "2026-10-05",
      "2026-10-06",
    ]);
    expect(sections[0]!.lines).toEqual([
      {
        key: "2026-10-05::atlas::dev",
        entryIds: ["mon-dev-1", "mon-dev-2"],
        projectId: "atlas",
        // The full name, as the external timesheet knows the project.
        projectName: "Atlas",
        taskId: "dev",
        taskName: "Development",
        durationMs: 3 * HOUR,
        comments: "Login form | API",
      },
      expect.objectContaining({
        entryIds: ["mon-review"],
        taskName: "Code review",
        comments: "",
      }),
    ]);
  });

  it("lists one line per entry when grouping by day", () => {
    const sections = groupSubmitLines({
      entries,
      groupBy: "day",
      projects,
      weekDates,
    });

    expect(
      sections.map((section) => section.lines.map((line) => line.entryIds)),
    ).toEqual([[["mon-dev-1"], ["mon-review"], ["mon-dev-2"]], [["tue-dev"]]]);
  });

  it("merges the whole week per task when grouping by task", () => {
    const sections = groupSubmitLines({
      entries,
      groupBy: "task",
      projects,
      weekDates,
    });

    expect(sections).toHaveLength(1);
    expect(sections[0]!.localDate).toBeUndefined();
    expect(sections[0]!.lines).toEqual([
      expect.objectContaining({ taskName: "Code review", durationMs: HOUR }),
      expect.objectContaining({
        taskName: "Development",
        durationMs: 4 * HOUR,
        // The repeated "Login form" note appears once.
        comments: "Login form | API",
        entryIds: ["mon-dev-1", "mon-dev-2", "tue-dev"],
      }),
    ]);
  });

  it("gives no line to a task whose negative entry cancels its time", () => {
    const corrected = [
      entry("mon-dev", { localDate: "2026-10-05", durationMs: 2 * HOUR }),
      entry("mon-fix", { localDate: "2026-10-05", durationMs: -2 * HOUR }),
      entry("mon-review", { localDate: "2026-10-05", taskId: "review" }),
      entry("tue-fix", { localDate: "2026-10-06", durationMs: -HOUR }),
    ];
    const lines = (groupBy: "day-task" | "day" | "task") =>
      groupSubmitLines({ entries: corrected, groupBy, projects, weekDates })
        .flatMap((section) => section.lines)
        .map((line) => [line.entryIds, line.durationMs]);

    expect(lines("day-task")).toEqual([
      [["mon-review"], HOUR],
      // Less than nothing still shows: it is a correction to enter.
      [["tue-fix"], -HOUR],
    ]);
    expect(lines("task")).toEqual([
      [["mon-review"], HOUR],
      [["mon-dev", "mon-fix", "tue-fix"], -HOUR],
    ]);
    // By Day, each entry keeps its own line, the correction too.
    expect(lines("day")).toHaveLength(4);
  });

  it("leaves project and task empty instead of inventing names", () => {
    const sections = groupSubmitLines({
      entries: [
        entry("bare", {
          localDate: "2026-10-05",
          projectId: undefined,
          taskId: undefined,
        }),
      ],
      groupBy: "day",
      projects,
      weekDates,
    });

    expect(sections[0]!.lines[0]).toMatchObject({
      projectName: undefined,
      taskName: undefined,
    });
  });

  it("builds the Commit page's lines from the sent entries only", () => {
    const committing: LocalProject[] = [
      {
        ...projects[0]!,
        tasks: [
          ...projects[0]!.tasks,
          {
            _id: "temp",
            name: "Temp migration",
            status: "active",
            createdAt: 1,
            commitAs: "waiting",
          },
          {
            _id: "lunch",
            name: "Team lunch",
            status: "active",
            createdAt: 1,
            commitAs: "local",
          },
        ],
      },
    ];
    const week = [
      entry("dev", { localDate: "2026-10-05" }),
      entry("temp", { localDate: "2026-10-05", taskId: "temp" }),
      entry("lunch", { localDate: "2026-10-06", taskId: "lunch" }),
    ];

    const sections = buildCommitLines({
      entries: week,
      groupBy: "day",
      projects: committing,
      capacityTargets,
      weekDates,
    });
    expect(sections).toEqual(
      groupSubmitLines({
        entries: listSentEntries(week, committing, capacityTargets),
        groupBy: "day",
        projects: committing,
        weekDates,
      }),
    );
    expect(sections.flatMap((section) => section.lines)).toMatchObject([
      { entryIds: ["dev"] },
    ]);
  });

  it("leaves time on a non-working day out of the lines", () => {
    // 2026-10-10 is a Saturday, which has no capacity here.
    const sections = buildCommitLines({
      entries: [
        entry("fri", { localDate: "2026-10-09" }),
        entry("sat", { localDate: "2026-10-10" }),
      ],
      groupBy: "task",
      projects,
      capacityTargets,
      weekDates,
    });

    expect(sections.flatMap((section) => section.lines)).toMatchObject([
      { entryIds: ["fri"], durationMs: HOUR },
    ]);
  });

  it("joins trimmed, non-blank comments with a pipe", () => {
    expect(mergeSubmitComments([" a ", undefined, "", "b", "a"])).toBe("a | b");
  });
});

describe("line names", () => {
  const workday: ProjectPropertyPlugin = {
    pluginId: "workday-agent",
    capability: {
      section: "Workday",
      fields: [
        { id: "code", label: "Workday code", defaultFrom: "code" },
        { id: "name", label: "Workday name", defaultFrom: "fullName" },
      ],
    },
  };
  const named: LocalProject[] = [
    {
      ...projects[0]!,
      code: "ATL",
      pluginProperties: {
        "workday-agent": { name: "CA004 Tech & Design" },
      },
    },
  ];
  const line: SubmitLine = {
    key: "line",
    entryIds: ["a"],
    projectId: "atlas",
    projectName: "Atlas",
    taskName: "07 Run",
    durationMs: HOUR,
    comments: "",
  };

  it("lists Ajour then each plugin under its section title", () => {
    expect(listLineNameSources({ projects: [workday], tasks: [] })).toEqual([
      { id: "ajour", label: "Ajour" },
      { id: "workday-agent", label: "Workday" },
    ]);
  });

  it.each([
    [undefined, "ajour"],
    ["workday-agent", "workday-agent"],
    ["removed-plugin", "ajour"],
  ])("resolves the saved source %s to %s", (saved, expected) => {
    expect(
      resolveLineNameSource(saved, { projects: [workday], tasks: [] }),
    ).toBe(expected);
  });

  it.each([
    [undefined, "ajour"],
    ["ajour", "ajour"],
    ["workday-agent", undefined],
  ])(
    "resolves the saved source %s to %s while plugins load",
    (saved, expected) => {
      expect(resolveLineNameSource(saved, undefined)).toBe(expected);
    },
  );

  it("copies nothing while a saved plugin choice waits for its plugins", () => {
    const source = resolveLineNameSource("workday-agent", undefined);
    expect(describeLineNames(line, source, named, undefined)).toEqual({
      pending: true,
    });
  });

  it("shows and copies the full name and the task", () => {
    expect(
      describeLineNames(line, "ajour", named, {
        projects: [workday],
        tasks: [],
      }),
    ).toEqual({
      shown: "Atlas · 07 Run",
      copied: "Atlas 07 Run",
    });
  });

  it("uses the plugin's name field, the one that defaults to the full name", () => {
    expect(
      describeLineNames(line, "workday-agent", named, {
        projects: [workday],
        tasks: [],
      }),
    ).toEqual({
      shown: "CA004 Tech & Design · 07 Run",
      copied: "CA004 Tech & Design 07 Run",
    });
  });

  it("uses the plugin field's default when the project has no override", () => {
    expect(
      describeLineNames(line, "workday-agent", projects, {
        projects: [workday],
        tasks: [],
      }),
    ).toMatchObject({ copied: "Atlas 07 Run" });
  });

  it("uses the first field when none defaults to the full name", () => {
    const codeOnly: ProjectPropertyPlugin = {
      pluginId: "codes",
      capability: {
        section: "Codes",
        fields: [{ id: "code", label: "Code", defaultFrom: "code" }],
      },
    };
    expect(
      describeLineNames(line, "codes", named, {
        projects: [codeOnly],
        tasks: [],
      }),
    ).toMatchObject({
      copied: "ATL 07 Run",
    });
  });

  it("falls back to Ajour names for an inactive plugin", () => {
    expect(
      describeLineNames(line, "workday-agent", named, NO_PROPERTY_PLUGINS),
    ).toMatchObject({
      copied: "Atlas 07 Run",
    });
  });

  it("copies the project or the task alone when the other is missing", () => {
    expect(
      describeLineNames(
        { ...line, taskName: undefined },
        "ajour",
        named,
        NO_PROPERTY_PLUGINS,
      ),
    ).toEqual({ shown: "Atlas", copied: "Atlas" });
    expect(
      describeLineNames(
        { ...line, projectId: undefined, projectName: undefined },
        "workday-agent",
        named,
        { projects: [workday], tasks: [] },
      ),
    ).toEqual({ shown: "07 Run", copied: "07 Run" });
    expect(
      describeLineNames(
        {
          ...line,
          projectId: undefined,
          projectName: undefined,
          taskName: undefined,
        },
        "ajour",
        named,
        NO_PROPERTY_PLUGINS,
      ),
    ).toBeUndefined();
  });

  it("offers a plugin that adds only task properties, once even with both", () => {
    const tasksOnly: TaskPropertyPlugin = {
      pluginId: "tasks-only",
      capability: {
        section: "Tasks only",
        fields: [{ id: "task", label: "Task", defaultFrom: "name" }],
      },
    };
    const plugins = {
      projects: [workday],
      tasks: [{ ...tasksOnly, pluginId: "workday-agent" }, tasksOnly],
    };
    expect(listLineNameSources(plugins)).toEqual([
      { id: "ajour", label: "Ajour" },
      { id: "workday-agent", label: "Workday" },
      { id: "tasks-only", label: "Tasks only" },
    ]);
    expect(resolveLineNameSource("tasks-only", plugins)).toBe("tasks-only");
  });

  it("names a mapped task by the plugin's task property", () => {
    const workdayTask: TaskPropertyPlugin = {
      pluginId: "workday-agent",
      capability: {
        section: "Workday",
        fields: [{ id: "task", label: "Workday task", defaultFrom: "name" }],
      },
    };
    const mapped: LocalProject[] = [
      {
        ...named[0]!,
        tasks: [
          {
            _id: "kt",
            name: "Knowledge transfer",
            status: "active",
            createdAt: 1,
            pluginProperties: { "workday-agent": { task: "07 Run" } },
          },
        ],
      },
    ];
    const ktLine = { ...line, taskId: "kt", taskName: "Knowledge transfer" };
    const plugins = { projects: [workday], tasks: [workdayTask] };

    expect(
      describeLineNames(ktLine, "workday-agent", mapped, plugins),
    ).toMatchObject({ copied: "CA004 Tech & Design 07 Run" });
    expect(describeLineNames(ktLine, "ajour", mapped, plugins)).toMatchObject({
      copied: "Atlas Knowledge transfer",
    });
  });

  describe("the name a line's task commits as", () => {
    const task = (pluginId: string, section: string): TaskPropertyPlugin => ({
      pluginId,
      capability: {
        section,
        fields: [{ id: "task", label: "Task", defaultFrom: "name" }],
      },
    });
    const workdayTask = task("workday-agent", "Workday");
    const otherTask = task("other", "Other");
    const mapped: LocalProject[] = [
      {
        ...named[0]!,
        tasks: [
          {
            _id: "kt",
            name: "Knowledge transfer",
            status: "active",
            createdAt: 1,
            pluginProperties: {
              "workday-agent": { task: "07 Run" },
              other: { task: "KT" },
            },
          },
          { _id: "dev", name: "Development", status: "active", createdAt: 1 },
        ],
      },
    ];
    const ktLine = { ...line, taskId: "kt", taskName: "Knowledge transfer" };

    it("is the name the Names choice's plugin maps the task to", () => {
      expect(
        getLineCommitTaskName(ktLine, "other", mapped, {
          projects: [],
          tasks: [workdayTask, otherTask],
        }),
      ).toBe("KT");
    });

    it("is the task's own name when the Names choice's plugin keeps it, whatever another plugin maps", () => {
      const ownInWorkday: LocalProject[] = [
        {
          ...named[0]!,
          tasks: [
            {
              _id: "kt",
              name: "Knowledge transfer",
              status: "active",
              createdAt: 1,
              pluginProperties: { other: { task: "KT" } },
            },
          ],
        },
      ];
      const plugins = { projects: [], tasks: [workdayTask, otherTask] };

      expect(
        getLineCommitTaskName(ktLine, "workday-agent", ownInWorkday, plugins),
      ).toBe("Knowledge transfer");
      expect(
        describeLineNames(ktLine, "workday-agent", ownInWorkday, plugins),
      ).toMatchObject({ copied: "Atlas Knowledge transfer" });
    });

    it("is the first plugin's mapped name when the Names choice is Ajour", () => {
      expect(
        getLineCommitTaskName(ktLine, "ajour", mapped, {
          projects: [],
          tasks: [workdayTask, otherTask],
        }),
      ).toBe("07 Run");
    });

    it("is the task's own name when the Names choice maps no tasks, whatever a task plugin maps", () => {
      const projectOnly: ProjectPropertyPlugin = {
        pluginId: "project-only",
        capability: {
          section: "Projects",
          fields: [{ id: "name", label: "Name", defaultFrom: "fullName" }],
        },
      };
      const plugins = { projects: [projectOnly], tasks: [workdayTask] };

      expect(
        getLineCommitTaskName(ktLine, "project-only", mapped, plugins),
      ).toBe("Knowledge transfer");
      expect(
        describeLineNames(ktLine, "project-only", mapped, plugins),
      ).toMatchObject({
        copied: expect.stringContaining("Knowledge transfer"),
      });
    });

    it("is the task's own name when no plugin maps it", () => {
      const devLine = { ...line, taskId: "dev", taskName: "Development" };
      expect(
        getLineCommitTaskName(devLine, "ajour", mapped, {
          projects: [],
          tasks: [workdayTask],
        }),
      ).toBe("Development");
      expect(
        getLineCommitTaskName(ktLine, "ajour", mapped, NO_PROPERTY_PLUGINS),
      ).toBe("Knowledge transfer");
    });
  });
});

describe("the name a task commits as", () => {
  const taskPlugin = (pluginId: string): TaskPropertyPlugin => ({
    pluginId,
    capability: {
      section: pluginId,
      fields: [{ id: "task", label: "Task", defaultFrom: "name" }],
    },
  });
  const projectOnly: ProjectPropertyPlugin = {
    pluginId: "project-only",
    capability: {
      section: "Projects",
      fields: [{ id: "name", label: "Name", defaultFrom: "fullName" }],
    },
  };
  const first = taskPlugin("first");
  const second = taskPlugin("second");
  const task = {
    _id: "kt",
    name: "Knowledge transfer",
    status: "active" as const,
    createdAt: 1,
    pluginProperties: { first: { task: "07 Run" }, second: { task: "KT" } },
  };
  const plugins = { projects: [projectOnly], tasks: [first, second] };

  it("is the selected plugin's mapped name, the second plugin's when it is selected", () => {
    expect(
      resolveCommitTaskName({ task, plugins, namesPluginId: "first" }),
    ).toBe("07 Run");
    expect(
      resolveCommitTaskName({ task, plugins, namesPluginId: "second" }),
    ).toBe("KT");
  });

  it("is the first plugin's mapped name when Names is on Ajour or still loading", () => {
    expect(
      resolveCommitTaskName({ task, plugins, namesPluginId: "ajour" }),
    ).toBe("07 Run");
    expect(
      resolveCommitTaskName({ task, plugins, namesPluginId: undefined }),
    ).toBe("07 Run");
  });

  it("is the task's own name when the selected plugin keeps it or maps no tasks", () => {
    const own = { ...task, pluginProperties: { second: { task: "KT" } } };
    expect(
      resolveCommitTaskName({ task: own, plugins, namesPluginId: "first" }),
    ).toBe("Knowledge transfer");
    expect(
      resolveCommitTaskName({ task, plugins, namesPluginId: "project-only" }),
    ).toBe("Knowledge transfer");
  });

  it("is the task's own name when no plugin maps it", () => {
    expect(
      resolveCommitTaskName({
        task: { ...task, pluginProperties: undefined },
        plugins,
        namesPluginId: "ajour",
      }),
    ).toBe("Knowledge transfer");
  });
});

describe("week summary", () => {
  const weekEntries = [
    entry("mon", { localDate: "2026-10-05", durationMs: 8 * HOUR }),
    entry("wed", {
      localDate: "2026-10-07",
      durationMs: 6 * HOUR,
      taskId: undefined,
    }),
    entry("thu", { localDate: "2026-10-08", durationMs: 8 * HOUR }),
  ];

  it("warns once per non-working day that holds time, empty entries too", () => {
    const local: LocalProject = {
      ...projects[0]!,
      _id: "home",
      localOnly: true,
    };
    const summary = summarizeWeek({
      capacityTargets,
      weekDates,
      weekEntries: [
        entry("sat", { localDate: "2026-10-10", durationMs: 4 * 60_000 }),
        entry("empty", { localDate: "2026-10-10", durationMs: 0 }),
        entry("sun", { localDate: "2026-10-11", durationMs: 0 }),
        entry("local", { localDate: "2026-10-11", projectId: "home" }),
      ],
      projects: [...projects, local],
    });

    expect(
      summary.warnings.filter((warning) => warning.kind === "non-working-day"),
    ).toEqual([
      {
        kind: "non-working-day",
        localDate: "2026-10-10",
        durationMs: 4 * 60_000,
      },
      { kind: "non-working-day", localDate: "2026-10-11", durationMs: 0 },
    ]);
  });

  it("sums every entry of the week and warns about days and tasks", () => {
    const summary = summarizeWeek({
      capacityTargets,
      weekDates,
      weekEntries,
      projects: [],
    });

    expect(summary).toMatchObject({
      totalMs: 22 * HOUR,
      targetMs: 40 * HOUR,
      isUnderTarget: true,
    });
    expect(summary.warnings).toEqual([
      {
        kind: "day-under-target",
        localDate: "2026-10-06",
        loggedMs: 0,
        targetMs: 8 * HOUR,
      },
      {
        kind: "day-under-target",
        localDate: "2026-10-07",
        loggedMs: 6 * HOUR,
        targetMs: 8 * HOUR,
      },
      {
        kind: "day-under-target",
        localDate: "2026-10-09",
        loggedMs: 0,
        targetMs: 8 * HOUR,
      },
      { kind: "missing-task", entryCount: 1 },
    ]);
  });

  it("is not under target once the target is met", () => {
    const summary = summarizeWeek({
      capacityTargets,
      weekDates,
      weekEntries: [
        ...weekEntries,
        entry("tue", { localDate: "2026-10-06", durationMs: 8 * HOUR }),
        entry("fri", { localDate: "2026-10-09", durationMs: 10 * HOUR }),
      ],
      projects: [],
    });

    expect(summary.isUnderTarget).toBe(false);
  });

  it("keeps days up to today as warnings and folds later days into one", () => {
    const summary = summarizeWeek({
      capacityTargets,
      weekDates,
      weekEntries,
      projects: [],
      today: "2026-10-07",
    });

    expect(summary.warnings).toEqual([
      {
        kind: "day-under-target",
        localDate: "2026-10-06",
        loggedMs: 0,
        targetMs: 8 * HOUR,
      },
      {
        kind: "day-under-target",
        localDate: "2026-10-07",
        loggedMs: 6 * HOUR,
        targetMs: 8 * HOUR,
      },
      {
        kind: "days-ahead",
        fromDate: "2026-10-09",
        toDate: "2026-10-09",
        remainingMs: 8 * HOUR,
      },
      { kind: "missing-task", entryCount: 1 },
    ]);
    // The week's own verdict still counts every day.
    expect(summary.isUnderTarget).toBe(true);
  });

  it("sums the target left on every later day under its target", () => {
    const summary = summarizeWeek({
      capacityTargets,
      weekDates,
      weekEntries,
      projects: [],
      today: "2026-10-05",
    });

    expect(
      summary.warnings.filter((warning) => warning.kind !== "missing-task"),
    ).toEqual([
      {
        kind: "days-ahead",
        fromDate: "2026-10-06",
        toDate: "2026-10-09",
        remainingMs: 18 * HOUR,
      },
    ]);
  });

  it("warns about every day of a week already past", () => {
    const summary = summarizeWeek({
      capacityTargets,
      weekDates,
      weekEntries,
      projects: [],
      today: "2026-10-12",
    });

    expect(
      summary.warnings.filter((warning) => warning.kind === "day-under-target"),
    ).toHaveLength(3);
    expect(
      summary.warnings.some((warning) => warning.kind === "days-ahead"),
    ).toBe(false);
  });

  it("warns about each Not known yet task and totals local time", () => {
    const committing: LocalProject[] = [
      {
        ...projects[0]!,
        tasks: [
          ...projects[0]!.tasks,
          {
            _id: "temp",
            name: "Temp migration",
            status: "active",
            createdAt: 1,
            commitAs: "waiting",
          },
          {
            _id: "lunch",
            name: "Team lunch",
            status: "active",
            createdAt: 1,
            commitAs: "local",
          },
        ],
      },
      {
        _id: "home",
        name: "Home",
        displayName: "Home",
        color: "#000",
        icon: DEFAULT_PROJECT_ICON,
        status: "active",
        localOnly: true,
        tasks: [],
      },
    ];
    const week = [
      entry("temp-1", { localDate: "2026-10-05", taskId: "temp" }),
      entry("temp-2", { localDate: "2026-10-06", taskId: "temp" }),
      entry("lunch", { localDate: "2026-10-06", taskId: "lunch" }),
      // No task, but local: no missing task warning.
      entry("home", {
        localDate: "2026-10-07",
        projectId: "home",
        taskId: undefined,
      }),
      entry("dev", { localDate: "2026-10-07" }),
    ];
    const summary = summarizeWeek({
      capacityTargets: {
        ...capacityTargets,
        monday: 0,
        tuesday: 0,
        wednesday: 0,
        thursday: 0,
        friday: 0,
      },
      weekDates,
      weekEntries: week,
      projects: committing,
    });

    expect(summary.totalMs).toBe(5 * HOUR);
    expect(summary.warnings).toEqual([
      {
        kind: "waiting-task",
        projectId: "atlas",
        taskId: "temp",
        taskName: "Temp migration",
        durationMs: 2 * HOUR,
      },
    ]);
    expect(summary.local).toEqual({
      durationMs: 2 * HOUR,
      names: ["Team lunch", "Home"],
      items: [
        {
          projectId: "atlas",
          projectName: "Atlas",
          taskId: "lunch",
          taskName: "Team lunch",
          durationMs: HOUR,
        },
        { projectId: "home", projectName: "Home", durationMs: HOUR },
      ],
    });
    expect(
      listSentEntries(week, committing, capacityTargets).map(
        (item) => item._id,
      ),
    ).toEqual(["dev"]);
  });

  it("keeps local time apart per task and per Local only project, and names it once on the page", () => {
    const lunch = (projectId: string, name: string): LocalProject => ({
      _id: projectId,
      name,
      color: "#000",
      icon: DEFAULT_PROJECT_ICON,
      status: "active",
      tasks: [
        {
          _id: "lunch",
          name: "Lunch",
          status: "active",
          createdAt: 1,
          commitAs: "local",
        },
      ],
    });
    const lunchProjects: LocalProject[] = [
      lunch("desktop", "Ajour Desktop"),
      { ...lunch("web", "Ajour Web"), code: "AJW" },
      {
        _id: "lunch-project",
        name: "Lunch",
        color: "#000",
        icon: DEFAULT_PROJECT_ICON,
        status: "active",
        localOnly: true,
        tasks: [
          { _id: "out", name: "Out", status: "active", createdAt: 1 },
          { _id: "in", name: "In", status: "active", createdAt: 1 },
        ],
      },
    ];
    const week = [
      entry("desktop-lunch", {
        localDate: "2026-10-05",
        projectId: "desktop",
        taskId: "lunch",
        durationMs: HOUR / 2,
      }),
      entry("web-lunch", {
        localDate: "2026-10-06",
        projectId: "web",
        taskId: "lunch",
      }),
      entry("lunch-out", {
        localDate: "2026-10-06",
        projectId: "lunch-project",
        taskId: "out",
        durationMs: HOUR / 4,
      }),
      entry("lunch-in", {
        localDate: "2026-10-07",
        projectId: "lunch-project",
        taskId: "in",
        durationMs: HOUR / 4,
      }),
      entry("desktop-lunch-2", {
        localDate: "2026-10-07",
        projectId: "desktop",
        taskId: "lunch",
        durationMs: HOUR / 2,
      }),
    ];

    const { local } = summarizeWeek({
      capacityTargets,
      weekDates,
      weekEntries: week,
      projects: lunchProjects,
    });

    expect(local).toEqual({
      durationMs: 2.5 * HOUR,
      names: ["Lunch"],
      items: [
        {
          projectId: "desktop",
          projectName: "Ajour Desktop",
          taskId: "lunch",
          taskName: "Lunch",
          durationMs: HOUR,
        },
        {
          projectId: "web",
          projectName: "Ajour Web",
          projectCode: "AJW",
          taskId: "lunch",
          taskName: "Lunch",
          durationMs: HOUR,
        },
        {
          projectId: "lunch-project",
          projectName: "Lunch",
          durationMs: HOUR / 2,
        },
      ],
    });
    expect(formatNotSentNames(local)).toBe("Lunch");
  });

  it("calls unnamed local time local time on the page", () => {
    expect(formatNotSentNames({ durationMs: HOUR, names: [], items: [] })).toBe(
      "local time",
    );
    expect(
      formatNotSentNames({
        durationMs: 2 * HOUR,
        names: ["Team lunch", "Home"],
        items: [],
      }),
    ).toBe("Team lunch, Home");
  });
});
