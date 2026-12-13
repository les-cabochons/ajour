import { describe, expect, it } from "vitest";
import {
  buildSettleChange,
  findSettleState,
  groupSettleStates,
  settleToastTitle,
  describeAssigneeChange,
  describeHandBack,
} from "@/features/backlog/settle-draft";

const states = [
  { name: "New", category: "Proposed", done: false },
  { name: "Active", category: "In Progress", done: false },
  { name: "Waiting", category: "In Progress", done: false },
  { name: "Closed", category: "Completed", done: true },
];

describe("settle dialog fields", () => {
  it("groups states by category in the plugin's order", () => {
    expect(
      groupSettleStates(states).map((group) => [
        group.category,
        group.states.map((state) => state.name),
      ]),
    ).toEqual([
      ["Proposed", ["New"]],
      ["In Progress", ["Active", "Waiting"]],
      ["Completed", ["Closed"]],
    ]);
  });

  it("finds a state whatever its case", () => {
    expect(findSettleState(states, "waiting")?.name).toBe("Waiting");
    expect(findSettleState(states, undefined)).toBeUndefined();
  });

  it.each([
    { draft: "Unlisted", sourceStatusLabel: "Unlisted", valid: true },
    { draft: "Unlisted", sourceStatusLabel: "Active", valid: false },
    { draft: "", sourceStatusLabel: "Active", valid: false },
    { draft: "Unlisted", sourceStatusLabel: undefined, valid: false },
    { draft: "", sourceStatusLabel: undefined, valid: true },
    { draft: " unlisted ", sourceStatusLabel: "UNLISTED", valid: true },
  ])(
    "validates unlisted draft $draft against $sourceStatusLabel",
    ({ draft, sourceStatusLabel, valid }) => {
      const change = buildSettleChange(states, draft, "", {
        sourceStatusLabel,
      });
      if (valid)
        expect(change).toEqual({ state: undefined, priority: undefined });
      else expect(change).toBeNull();
    },
  );

  it("builds a change from the chosen state and priority", () => {
    const current = { importedPriority: 3 as const };
    expect(buildSettleChange(states, "Closed", "2", current)).toEqual({
      state: { name: "Closed", done: true },
      priority: 2,
    });
    expect(buildSettleChange(states, "Active", "3", current)).toEqual({
      state: { name: "Active", done: false },
      priority: undefined,
    });
    expect(buildSettleChange(states, "Unknown", "", current)).toBeNull();
  });

  it("refuses a priority that is not a level", () => {
    const current = {};
    expect(buildSettleChange(states, "Active", "1.5", current)).toBeNull();
    expect(buildSettleChange(states, "Active", "0", current)).toBeNull();
    expect(buildSettleChange(states, "Active", "5", current)).toBeNull();
  });

  it("rejects clearing a source priority while retaining an unchanged level", () => {
    const current = { importedPriority: 2 as const };
    expect(buildSettleChange(states, "Active", "", current)).toBeNull();
    expect(buildSettleChange(states, "Active", "2", current)).toEqual({
      state: { name: "Active", done: false },
      priority: undefined,
    });
  });

  it("keeps No priority when the source has none", () => {
    expect(buildSettleChange(states, "Active", "", {})).toEqual({
      state: { name: "Active", done: false },
      priority: undefined,
    });
  });

  it.each([
    [false, false, undefined, "Backlog item settled"],
    [true, false, undefined, "Backlog item archived"],
    [false, true, undefined, "Commented and settled"],
    [true, true, undefined, "Commented and archived"],
    [false, false, "Ana Silva", "Assigned to Ana Silva and settled"],
    [true, false, "Ana Silva", "Assigned to Ana Silva and archived"],
    [false, true, "Ana Silva", "Commented, assigned to Ana Silva and settled"],
    [false, false, null, "Unassigned and settled"],
    [false, true, null, "Commented, unassigned and settled"],
  ] as const)(
    "names what the settle did: archived %s, commented %s, assigned to %s",
    (archived, commented, assignee, title) => {
      expect(
        settleToastTitle({
          archived,
          commented,
          assignee:
            typeof assignee === "string"
              ? { id: "ana", displayName: assignee }
              : assignee,
        }),
      ).toBe(title);
    },
  );

  it("adds a picked assignee only when it isn't the item's", () => {
    const alex = { id: "alex@contoso.com", displayName: "Alex Trépanier" };
    const ana = { id: "ana@contoso.com", displayName: "Ana Silva" };
    const assigneeOf = (
      current: { assignee?: typeof alex | null },
      picked: typeof alex | null | undefined,
    ) => buildSettleChange(states, "Active", "", current, picked)?.assignee;

    expect(assigneeOf({ assignee: alex }, ana)).toEqual(ana);
    expect(assigneeOf({ assignee: alex }, null)).toBeNull();
    expect(assigneeOf({ assignee: alex }, { ...alex })).toBeUndefined();
    expect(assigneeOf({ assignee: null }, null)).toBeUndefined();
    // Kept as it is, whoever has it.
    expect(assigneeOf({ assignee: alex }, undefined)).toBeUndefined();
    // Not known yet: whoever the user picks is written.
    expect(assigneeOf({}, ana)).toEqual(ana);
    expect(assigneeOf({}, null)).toBeNull();
  });
});

describe("a settle that hands the item back (#1082)", () => {
  it("says it handed the item back, with what else it did", () => {
    expect(
      settleToastTitle({ archived: false, commented: false, handedBack: true }),
    ).toBe("Handed back and settled");
    expect(
      settleToastTitle({
        archived: false,
        commented: true,
        handedBack: true,
        assignee: { id: "bot", displayName: "Build bot" },
      }),
    ).toBe("Commented, handed back, assigned to Build bot and settled");
  });

  it("lists what the hand-back writes, in the dialog's words", () => {
    expect(
      describeHandBack({
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human", "needs-info"],
        state: { name: "In progress", done: false },
        assignee: { id: "bot", displayName: "Build bot" },
      }),
    ).toBe(
      "Adds ready-for-agent, removes ready-for-human and needs-info, moves to In progress and assigns Build bot",
    );
    expect(describeHandBack({ assignee: null })).toBe("Unassigns it");
    expect(describeHandBack({})).toBe("Nothing to change in the source");
  });

  it("says whom a new assignee replaces, and who stays, on an item assigned to several people", () => {
    const alex = { id: "alex", displayName: "Alex" };
    const sam = { id: "sam", displayName: "Sam" };
    const kim = { id: "kim", displayName: "Kim" };
    const bot = { id: "bot", displayName: "Build bot" };
    const shared = { assignee: alex, otherAssignees: [sam] };
    expect(
      describeHandBack(
        { addLabels: ["ready-for-agent"], assignee: bot },
        shared,
      ),
    ).toBe(
      "Adds ready-for-agent and assigns Build bot in place of Alex. Sam stays assigned",
    );
    expect(
      describeAssigneeChange(
        { assignee: alex, otherAssignees: [sam, kim] },
        null,
      ),
    ).toBe("Unassigns Alex. Sam and Kim stay assigned.");
    expect(describeAssigneeChange(shared, bot)).toBe(
      "Assigns Build bot in place of Alex. Sam stays assigned.",
    );
    // Choosing one of the others moves them, and lists them once.
    expect(describeAssigneeChange(shared, sam)).toBe(
      "Assigns Sam in place of Alex.",
    );
    expect(
      describeAssigneeChange(
        { assignee: alex, otherAssignees: [sam, kim] },
        sam,
      ),
    ).toBe("Assigns Sam in place of Alex. Kim stays assigned.");
    expect(describeHandBack({ assignee: sam }, shared)).toBe(
      "Assigns Sam in place of Alex",
    );
    // Nothing to say with no other assignee, or no change.
    expect(describeAssigneeChange({ assignee: alex }, bot)).toBeUndefined();
    expect(describeAssigneeChange(shared, alex)).toBeUndefined();
    expect(describeAssigneeChange(shared, undefined)).toBeUndefined();
  });
});
