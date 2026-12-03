// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  LocalProject,
  LocalProjectSource,
  LocalTimesheetEntry,
} from "@/domain/local-state";
import { projectBudgetFigures } from "@/domain/projects/project-budget";
import {
  ProjectBudgetGroup,
  ProjectHoursNote,
  SourceBudgetStatus,
} from "@/features/projects/project-budget-figures";
import { installDomShims } from "@/test-support/dom";

/*
 * A project's budget in the figures under its title (#509, #1007): Budget
 * used, Budget left and the budget, with what Budget used adds up in its
 * label's tooltip; and the note on the user's own hours under them.
 */

const HOUR = 3_600_000;
// Midday, so the day reads Oct 31 in any test machine's time zone.
const AS_OF = "2026-10-31T16:00:00.000Z";
const BEFORE = Date.parse("2026-10-30T12:00:00.000Z");

function managedProject(budget: LocalProject["budget"]): LocalProject {
  return {
    _id: "acme",
    name: "Acme - Support",
    color: "#123456",
    icon: { kind: "preset", name: "dot" },
    status: "active",
    source: {
      pluginId: "example-project-source",
      connectionId: "c1",
      remoteId: "ACME-SUP",
      syncedAt: 1,
    },
    budget,
    tasks: [
      {
        _id: "login",
        name: "Ticket #101 - Login",
        status: "active",
        createdAt: 1,
        budgetMs: 8 * HOUR,
        source: { remoteId: "1001", assigned: true, myHours: 5.25 },
      },
    ],
  };
}

function ownProject(fields: Partial<LocalProject>): LocalProject {
  const {
    source: _source,
    budget: _budget,
    ...own
  } = managedProject(undefined);
  return { ...own, ...fields };
}

const hoursBudget = {
  unit: "hours" as const,
  total: 40,
  consumed: 31.5,
  remaining: 8.5,
  asOf: AS_OF,
};

function source(me: LocalProjectSource["me"]): LocalProjectSource {
  return {
    pluginId: "example-project-source",
    label: "Example planner",
    asOf: AS_OF,
    ...(me ? { me } : {}),
    syncedAt: 1,
    held: [],
  };
}

function entry(
  id: string,
  overrides: Partial<LocalTimesheetEntry>,
): LocalTimesheetEntry {
  return {
    _id: id,
    localDate: "2026-10-28",
    projectId: "acme",
    taskId: "login",
    label: "",
    durationMs: 3 * HOUR,
    sourceBlockIds: [],
    committedAt: 1,
    ...overrides,
  };
}

/** 3:00 committed before the source's time, and 2:00 not committed yet. */
const entries = [
  entry("committed", {
    commit: {
      at: BEFORE,
      localDate: "2026-10-28",
      projectId: "acme",
      taskId: "login",
      durationMs: 3 * HOUR,
    },
  }),
  entry("new", { localDate: "2026-11-02", durationMs: 2 * HOUR }),
];

function renderWithTooltips(element: ReactElement) {
  return render(<TooltipProvider>{element}</TooltipProvider>);
}

/** The project's budget figures, as the page reads them. */
function renderBudget(
  project: LocalProject,
  projectEntries: readonly LocalTimesheetEntry[],
  today = "2026-11-02",
) {
  const figures = projectBudgetFigures(project, projectEntries, today);
  if (!figures) throw new Error("The project has no budget figures.");
  return renderWithTooltips(
    <ProjectBudgetGroup
      figures={figures}
      sourceLabel={project.source ? "Example planner" : undefined}
      startsOn={project.startsOn}
    />,
  );
}

/** A figure's value, by its label. */
function figure(label: string) {
  return (
    screen
      .getByText(label, { exact: true })
      .closest("div")
      ?.querySelector('[data-slot="value"]')?.textContent ?? ""
  );
}

/** What Budget used adds up, from its label's tooltip. */
async function usedBreakdown() {
  fireEvent.focus(screen.getByText("Budget used", { exact: true }));
  const tooltip = await screen.findByText((_, element) =>
    Boolean(element?.matches('[data-slot="tooltip-content"]')),
  );
  return tooltip.textContent ?? "";
}

describe("ProjectBudgetGroup", () => {
  beforeAll(() => installDomShims());
  afterEach(cleanup);

  it("adds Not counted yet to the source's consumed hours, and lists both in Budget used's tooltip", async () => {
    renderBudget(managedProject(hoursBudget), entries);

    expect(figure("Budget used")).toBe("33:30");
    expect(figure("Budget left")).toBe("6:30");
    expect(figure("Fixed cost")).toBe("40:00");
    const breakdown = await usedBreakdown();
    expect(breakdown).toMatch(/^Example planner as of Oct 31, .*31:30/);
    expect(breakdown).toContain("Not counted yet2:00");
    expect(breakdown).not.toContain("Adjustment");
  });

  it("shows the year of the source's time when it is not this year", async () => {
    renderBudget(
      managedProject({ ...hoursBudget, asOf: "2025-10-31T16:00:00.000Z" }),
      [],
    );

    expect(await usedBreakdown()).toMatch(/as of Oct 31, 2025, /);
  });

  it("writes a negative figure with one minus sign, and never a minus before 0:00", async () => {
    const moved = [
      entry("moved", {
        projectId: "globex",
        commit: {
          at: BEFORE,
          localDate: "2026-10-28",
          projectId: "acme",
          taskId: "login",
          durationMs: 3 * HOUR,
          stale: true,
        },
      }),
    ];
    const { unmount } = renderBudget(managedProject(hoursBudget), moved);
    expect(figure("Budget used")).toBe("28:30");
    expect(figure("Budget left")).toBe("11:30");
    expect(await usedBreakdown()).toContain("Not counted yet−3:00");
    unmount();

    const seconds = [
      entry("tiny", {
        durationMs: 3 * HOUR - 20_000,
        commit: {
          at: BEFORE,
          localDate: "2026-10-28",
          projectId: "acme",
          taskId: "login",
          durationMs: 3 * HOUR,
        },
      }),
    ];
    renderBudget(managedProject(hoursBudget), seconds);
    expect(await usedBreakdown()).toContain("Not counted yet0:00");
  });

  it("reads a monthly budget for its month, with the user's adjustment in Budget used", async () => {
    renderBudget(
      {
        ...managedProject({
          ...hoursBudget,
          format: "monthly",
          since: "2026-10-01",
        }),
        budgetAdjustment: { ms: 1 * HOUR, month: "2026-10" },
      },
      entries,
    );

    expect(figure("October retainer")).toBe("40:00");
    expect(figure("Budget used")).toBe("34:30");
    expect(figure("Budget left")).toBe("5:30");
    expect(await usedBreakdown()).toContain("Adjustment+1:00");
  });

  it("counts the month's time logged in Ajour on a project of the user's own", async () => {
    renderBudget(
      ownProject({ budgetFormat: "monthly", budgetMs: 10 * HOUR }),
      entries,
      "2026-11-20",
    );

    expect(figure("November retainer")).toBe("10:00");
    expect(figure("Budget used")).toBe("2:00");
    expect(figure("Budget left")).toBe("8:00");
    const breakdown = await usedBreakdown();
    expect(breakdown).toBe("Logged in November2:00");
  });

  it("counts a fixed budget from the project's first day, and goes below zero in red once spent", async () => {
    renderBudget(
      ownProject({
        budgetFormat: "fixed",
        budgetMs: 1 * HOUR,
        startsOn: "2026-11-01",
      }),
      entries,
    );

    expect(figure("Fixed cost")).toBe("1:00");
    expect(figure("Budget used")).toBe("2:00");
    expect(figure("Budget left")).toBe("−1:00");
    expect(
      screen.getByText("−1:00").classList.contains("text-destructive"),
    ).toBe(true);
    expect(await usedBreakdown()).toBe("Logged since Nov 12:00");
  });

  it("says a budget has no hours yet, with Budget used and no Budget left", () => {
    renderBudget(ownProject({ budgetFormat: "perTask" }), entries);

    expect(figure("November forecast")).toBe("No hours");
    expect(figure("Budget used")).toBe("2:00");
    expect(screen.queryByText("Budget left")).toBeNull();
  });
});

describe("SourceBudgetStatus", () => {
  beforeAll(() => installDomShims());
  afterEach(cleanup);

  it("shows only the source's status for a money budget", async () => {
    renderWithTooltips(
      <SourceBudgetStatus
        sourceLabel="Example planner"
        budget={{
          unit: "money",
          total: 20000,
          consumed: 21200,
          remaining: -1200,
          status: "over",
          asOf: AS_OF,
        }}
      />,
    );

    expect(figure("Budget")).toBe("Over budget");
    expect(screen.queryByText(/20000|21200|1200/)).toBeNull();
    fireEvent.focus(screen.getByText("Budget", { exact: true }));
    expect(
      await screen.findByText(/^Example planner's reading, as of Oct 31, /),
    ).toBeTruthy();
  });
});

describe("ProjectHoursNote", () => {
  beforeAll(() => installDomShims());
  afterEach(cleanup);

  it("says what the source has for the user, and lists the committed entries when they differ", () => {
    render(
      <ProjectHoursNote
        project={managedProject(hoursBudget)}
        entries={entries}
        source={source({ hoursAvailable: true })}
      />,
    );

    expect(
      screen.getByText(
        /^Example planner has 5h15 for you\. You committed 3h before Oct 31/,
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("list", { name: "Tasks that differ" }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "See the 2h15" }));

    const list = screen.getByRole("list", { name: "Tasks that differ" });
    expect(list.textContent).toContain("Ticket #101 - Login");
    expect(list.textContent).toContain("Example planner 5:15");
    expect(list.textContent).toContain("You 3:00");
  });

  it("keeps the list mounted for the button it controls, hidden until opened, with labels", () => {
    render(
      <ProjectHoursNote
        project={managedProject(hoursBudget)}
        entries={entries}
        source={source({ hoursAvailable: true })}
      />,
    );

    const button = screen.getByRole("button", { name: "See the 2h15" });
    const list = document.getElementById(
      button.getAttribute("aria-controls")!,
    )!;
    expect(list.hidden).toBe(true);

    fireEvent.click(button);

    expect(list.hidden).toBe(false);
    expect(list.getAttribute("aria-label")).toBe("Tasks that differ");
    expect(
      screen.getByRole("list", { name: "Entries on Ticket #101 - Login" }),
    ).toBeTruthy();
  });

  it("says the totals match and offers the tasks when only some tasks differ", () => {
    const project = managedProject(hoursBudget);
    project.tasks[0]!.source!.myHours = 3;
    project.tasks.push({
      _id: "export",
      name: "Ticket #102 - Export",
      status: "active",
      createdAt: 1,
      source: { remoteId: "1002", assigned: true, myHours: 2 },
    });
    const other = [
      entry("a", {
        taskId: "export",
        commit: {
          at: BEFORE,
          localDate: "2026-10-28",
          projectId: "acme",
          taskId: "export",
          durationMs: 3 * HOUR,
        },
      }),
      entry("b", {
        commit: {
          at: BEFORE,
          localDate: "2026-10-28",
          projectId: "acme",
          taskId: "login",
          durationMs: 2 * HOUR,
        },
      }),
    ];

    render(
      <ProjectHoursNote
        project={project}
        entries={other}
        source={source({ hoursAvailable: true })}
      />,
    );

    expect(
      screen.getByText(
        /^Example planner has 5h for you, as you committed before Oct 31, .*, but 2 tasks differ\./,
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "See them" })).toBeTruthy();
  });

  it("offers no list when what the user committed matches", () => {
    const matching = managedProject(hoursBudget);
    matching.tasks[0]!.source!.myHours = 3;

    render(
      <ProjectHoursNote
        project={matching}
        entries={entries}
        source={source({ hoursAvailable: true })}
      />,
    );

    expect(screen.getByText(/has 3h for you\. You committed 3h/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^See the/ })).toBeNull();
  });

  it("shows the plugin's note when the source can't give the user's hours, and nothing without one", () => {
    const { rerender, container } = render(
      <ProjectHoursNote
        project={managedProject(hoursBudget)}
        entries={entries}
        source={source({
          hoursAvailable: false,
          hoursNote:
            "Link your account in Example planner to compare your hours.",
        })}
      />,
    );

    expect(
      screen.getByText(
        "Link your account in Example planner to compare your hours.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/for you\./)).toBeNull();

    rerender(
      <ProjectHoursNote
        project={managedProject(hoursBudget)}
        entries={entries}
        source={source({ hoursAvailable: false })}
      />,
    );

    expect(container.textContent).toBe("");
  });

  it("still says what the source has for the user on a money budget", () => {
    render(
      <ProjectHoursNote
        project={managedProject({
          unit: "money",
          total: 20000,
          consumed: 21200,
          status: "over",
          asOf: AS_OF,
        })}
        entries={entries}
        source={source({ hoursAvailable: true })}
      />,
    );

    expect(screen.getByText(/has 5h15 for you/)).toBeTruthy();
  });
});
