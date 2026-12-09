import { describe, expect, it } from "vitest";
import type { AgentTaskStatus } from "@ajour/shared/agent-runs";
import {
  CHAT_STARTERS,
  describeTaskEstimate,
  slashMenuItems,
  slashQuery,
} from "./chat-slash-menu";

const task = (label: string, taskId = label): AgentTaskStatus => ({
  pluginId: "workday",
  pluginName: "Workday",
  taskId,
  label,
  placement: "submit-week",
  estimateMinutes: 4,
  settings: [],
  values: {},
  blockers: [],
});

describe("slashQuery", () => {
  it("reads the slash and its word while the composer holds only them", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/Ren")).toBe("ren");
    expect(slashQuery("/rename these")).toBeUndefined();
    expect(slashQuery("Hi /rename")).toBeUndefined();
    expect(slashQuery("")).toBeUndefined();
  });
});

describe("slashMenuItems", () => {
  it("lists every starter, then every plugin task, for a bare slash", () => {
    const menu = slashMenuItems("", [task("Enter in Workday")]);
    expect(menu.starters.map((item) => item.command)).toEqual(
      CHAT_STARTERS.map((item) => item.command),
    );
    expect(menu.tasks.map((item) => item.command)).toEqual([
      "/enter-in-workday",
    ]);
  });

  it("narrows by the command or a word of the name", () => {
    const menu = slashMenuItems("wo", [task("Enter in Workday")]);
    expect(menu.starters).toEqual([]);
    expect(menu.tasks.map((item) => item.label)).toEqual(["Enter in Workday"]);
    expect(
      slashMenuItems("note", []).starters.map((item) => item.command),
    ).toEqual(["/notes"]);
    expect(slashMenuItems("missing", []).starters[0]!.command).toBe("/notes");
  });

  it("offers /schedule, which starts a schedule for the user to finish (#1023)", () => {
    const [schedule] = slashMenuItems("sched", []).starters;
    expect(schedule).toMatchObject({
      command: "/schedule",
      prompt: "Every weekday at 18:00, ",
    });
  });

  it("gives tasks that share a name their own commands", () => {
    const menu = slashMenuItems("", [
      task("Rename", "a"),
      task("Enter", "b"),
      task("Enter", "c"),
    ]);
    expect(menu.tasks.map((item) => item.command)).toEqual([
      "/rename-2",
      "/enter",
      "/enter-2",
    ]);
  });
});

describe("describeTaskEstimate", () => {
  it("says about how long, in minutes or hours", () => {
    expect(describeTaskEstimate(4)).toBe("about 4 min");
    expect(describeTaskEstimate(60)).toBe("about 1 h");
    expect(describeTaskEstimate(90)).toBe("about 1 h 30 min");
    expect(describeTaskEstimate(0)).toBe("");
  });
});
