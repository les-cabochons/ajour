import { describe, expect, it } from "vitest";
import type { LocalAppState } from "@/domain/local-state";
import { describeToolApproval, type ApprovalNames } from "./tool-approval";

const MINUTE = 60_000;

const names: ApprovalNames = {
  projects: [
    {
      _id: "acme",
      name: "Acme",
      tasks: [{ _id: "design", name: "Design" }],
    },
    { _id: "internal", name: "Internal", tasks: [] },
  ] as unknown as LocalAppState["projects"],
  timesheetEntries: [
    {
      _id: "e1",
      localDate: "2026-11-24",
      projectId: "acme",
      taskId: "design",
      durationMs: 30 * MINUTE,
    },
  ] as unknown as LocalAppState["timesheetEntries"],
  workItems: [
    { _id: "w1", title: "Fix the login page" },
  ] as unknown as LocalAppState["workItems"],
  agentTasks: [
    { pluginId: "workday", taskId: "enter-week", label: "Enter in Workday" },
  ],
  year: 2026,
};

const ask = (tool: string, input: Record<string, unknown> = {}) =>
  describeToolApproval({ tool, input }, names);

describe("describeToolApproval (#1040)", () => {
  it("names entries by their project, time and day", () => {
    expect(
      ask("create_entry", {
        date: "2026-11-24",
        projectId: "acme",
        taskId: "design",
        minutes: 90,
      }),
    ).toBe("Add 1h30 to Acme / Design on Nov 24?");
    expect(
      ask("create_entries", {
        entries: [
          { date: "2026-11-23", projectId: "acme", minutes: 60 },
          { date: "2026-11-24", projectId: "acme", minutes: 120 },
          { date: "2026-11-25", projectId: "acme", minutes: 45 },
        ],
      }),
    ).toBe("Add 3 entries, 3h45, to Acme?");
    expect(
      ask("create_entries", {
        entries: [
          { date: "2026-11-23", projectId: "acme", minutes: 60 },
          { date: "2026-11-24", projectId: "internal", minutes: 60 },
        ],
      }),
    ).toBe("Add 2 entries, 2h, to 2 projects?");
    expect(ask("edit_entry", { entryId: "e1", minutes: 60 })).toBe(
      "Change the Acme / Design entry of Nov 24?",
    );
    expect(ask("move_entry", { entryId: "e1", date: "2026-11-26" })).toBe(
      "Move the Acme / Design entry of Nov 24 to Nov 26?",
    );
    expect(ask("delete_entries", { entryIds: ["e1"] })).toBe(
      "Delete the Acme / Design entry of Nov 24?",
    );
    expect(ask("delete_entries", { entryIds: ["e1", "gone"] })).toBe(
      "Delete 2 entries?",
    );
    expect(ask("edit_entry", { entryId: "gone" })).toBe("Change an entry?");
  });

  it("names the timer, the week and work items", () => {
    expect(ask("stop_timer")).toBe("Stop the running timer?");
    expect(ask("discard_timer")).toBe(
      "Discard the running timer and its time?",
    );
    expect(ask("start_timer", { projectId: "acme", taskId: "design" })).toBe(
      "Start a timer on Acme / Design?",
    );
    expect(ask("start_timer", { workItemId: "w1" })).toBe(
      "Start a timer on “Fix the login page”?",
    );
    expect(ask("start_timer")).toBe("Start an empty timer?");
    expect(ask("submit_week", { weekOf: "2026-11-23", version: "v" })).toBe(
      "Submit the week of Nov 23?",
    );
    expect(ask("create_work_item", { title: "Write the spec" })).toBe(
      "Create the item “Write the spec”?",
    );
    expect(
      ask("post_work_item_comment", { workItemId: "w1", body: "Done" }),
    ).toBe("Comment on “Fix the login page”?");
    expect(ask("undo", { undoToken: "u" })).toBe("Undo the agent's change?");
  });

  it("names the agent task and its week", () => {
    expect(
      ask("start_agent_task", {
        pluginId: "workday",
        taskId: "enter-week",
        weekOf: "2026-11-23",
      }),
    ).toBe("Start Enter in Workday for the week of Nov 23?");
    expect(
      ask("start_agent_task", { pluginId: "workday", taskId: "enter-week" }),
    ).toBe("Start Enter in Workday for this week?");
    expect(ask("start_agent_task", { pluginId: "x", taskId: "y" })).toBe(
      "Start the agent task y?",
    );
  });

  it("names a scheduled task, and any other tool by its name", () => {
    expect(ask("create_scheduled_task", { name: "Fill my week" })).toBe(
      "Schedule “Fill my week”?",
    );
    expect(ask("delete_scheduled_task", { id: "s1" })).toBe(
      "Delete a scheduled task?",
    );
    expect(ask("some_plugin_tool", { a: 1 })).toBe("Run some_plugin_tool?");
  });
});
