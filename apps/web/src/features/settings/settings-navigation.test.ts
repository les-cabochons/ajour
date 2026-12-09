import { describe, expect, it } from "vitest";
import {
  getSettingsGroups,
  getSettingsPages,
  settingsPageAt,
} from "./settings-navigation";

describe("getSettingsPages", () => {
  it("keeps the project import and export page in wide windows", () => {
    const routes = getSettingsPages("wide").map((page) => page.to);
    expect(routes).toContain("/settings/projects");
    expect(routes).not.toContain("/projects");
  });

  it("opens the full Projects section from the narrow Settings list", () => {
    const routes = getSettingsPages("narrow").map((page) => page.to);
    expect(routes).toContain("/projects");
    expect(routes).not.toContain("/settings/projects");
  });

  it("shows the same labels in the same order in both views", () => {
    expect(getSettingsPages("narrow").map((page) => page.label)).toEqual(
      getSettingsPages("wide").map((page) => page.label),
    );
  });
});

describe("getSettingsGroups", () => {
  it("groups every page under the same headings in both views", () => {
    const labels = (view: "wide" | "narrow") =>
      getSettingsGroups(view).map((group) => group.label);
    expect(labels("narrow")).toEqual(labels("wide"));
    for (const group of getSettingsGroups("narrow")) {
      expect(group.pages.length).toBeGreaterThan(0);
    }
  });

  it("lists no Deck entry, which the narrow bottom switcher holds", () => {
    for (const view of ["wide", "narrow"] as const) {
      const routes = getSettingsPages(view).map((page) => page.to);
      expect(routes).not.toContain("/deck");
      expect(routes).not.toContain("/pull-requests");
    }
  });

  it("lists Calendar under Work only while a calendar plugin is on", () => {
    const work = (hasCalendar: boolean) =>
      getSettingsGroups("wide", hasCalendar)
        .find((group) => group.label === "Work")!
        .pages.map((page) => page.to);
    expect(work(true)).toContain("/settings/calendar");
    expect(work(false)).not.toContain("/settings/calendar");
  });

  it("lists Scheduled tasks under Agents, after Agents, only where the desktop app runs them", () => {
    const agents = (hasScheduledTasks: boolean) =>
      getSettingsGroups("wide", false, false, false, hasScheduledTasks)
        .find((group) => group.label === "Agents")!
        .pages.map((page) => page.label);
    expect(agents(true).slice(0, 3)).toEqual([
      "Agents",
      "Scheduled tasks",
      "MCP",
    ]);
    expect(agents(false)).not.toContain("Scheduled tasks");
  });

  it("lists the groups App, Agents, Work and Data, in that order", () => {
    expect(getSettingsGroups("wide").map((group) => group.label)).toEqual([
      "App",
      "Agents",
      "Work",
      "Data",
    ]);
  });

  it("opens the App group with General, Appearance, Plugins and Vault", () => {
    const labels = getSettingsGroups("wide")[0]!.pages.map(
      (page) => page.label,
    );
    expect(labels.slice(0, 4)).toEqual([
      "General",
      "Appearance",
      "Plugins",
      "Vault",
    ]);
  });

  it("opens the Work group with Time", () => {
    const work = getSettingsGroups("wide").find(
      (group) => group.label === "Work",
    )!;
    expect(work.pages[0]).toMatchObject({
      to: "/settings/time",
      label: "Time",
    });
  });

  it("lists Storage last in the Data group, in both views", () => {
    for (const view of ["wide", "narrow"] as const) {
      const data = getSettingsGroups(view).find(
        (group) => group.label === "Data",
      )!;
      expect(data.pages.at(-1)).toMatchObject({
        to: "/settings/storage",
        label: "Storage",
      });
    }
  });

  it("lists Agents, then MCP, in the Agents group", () => {
    const agents = getSettingsGroups("wide").find(
      (group) => group.label === "Agents",
    )!;
    expect(agents.pages.map((page) => page.label)).toEqual(["Agents", "MCP"]);
  });
});

describe("Diagnostics", () => {
  const app = (hasDiagnostics: boolean, view: "wide" | "narrow" = "wide") =>
    getSettingsGroups(view, false, hasDiagnostics)[0]!.pages.map(
      (page) => page.to,
    );

  it("is listed under App after Vault when the desktop bridge exists", () => {
    for (const view of ["wide", "narrow"] as const) {
      const routes = app(true, view);
      expect(routes.indexOf("/settings/diagnostics")).toBe(
        routes.indexOf("/settings/vault") + 1,
      );
    }
  });

  it("is left out of the web build", () => {
    expect(app(false)).not.toContain("/settings/diagnostics");
    expect(getSettingsPages("wide").map((page) => page.to)).not.toContain(
      "/settings/diagnostics",
    );
  });
});

describe("Worktrees", () => {
  const agents = (hasWorktrees: boolean, view: "wide" | "narrow" = "wide") =>
    getSettingsGroups(view, false, false, hasWorktrees)
      .find((group) => group.label === "Agents")!
      .pages.map((page) => page.to as string);

  it("is listed last under Agents in the desktop app", () => {
    expect(agents(true).at(-1)).toBe("/settings/worktrees");
    expect(agents(true, "narrow")).toContain("/settings/worktrees");
  });

  it("is left out of the web build, which hands nothing off", () => {
    expect(agents(false)).not.toContain("/settings/worktrees");
    expect(agents(false, "narrow")).not.toContain("/settings/worktrees");
  });
});

describe("settingsPageAt", () => {
  it("names Time entries, not Time, at /settings/time-entries", () => {
    expect(settingsPageAt("/settings/time-entries")?.label).toBe(
      "Time entries",
    );
    expect(settingsPageAt("/settings/time")?.label).toBe("Time");
  });

  it("names the page above a page under it", () => {
    expect(settingsPageAt("/settings/plugins/jira")?.label).toBe("Plugins");
  });
});
