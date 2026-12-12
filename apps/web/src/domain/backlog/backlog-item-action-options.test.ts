import { describe, expect, it } from "vitest";
import { getBacklogItemActions } from "@/domain/actions/object-actions";
import type { LocalTimer, LocalWorkItem } from "@/domain/local-state";
import { getBacklogItemActionOptions } from "./backlog-item-action-options";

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

const timer = (workItemId: string): LocalTimer => ({
  _id: `timer-${workItemId}`,
  startedAt: 0,
  localDate: "2026-12-12",
  workItemId,
  accumulatedDurationMs: 0,
});

const facts = (
  workItems: LocalWorkItem[],
  patch: Partial<Parameters<typeof getBacklogItemActionOptions>[1]> = {},
) => ({ workItems, timers: [], now: 1_000, ...patch });

const labelOf = (
  workItem: LocalWorkItem,
  options: ReturnType<typeof getBacklogItemActionOptions>,
  id: string,
) =>
  getBacklogItemActions(workItem, options).find((action) => action.id === id)
    ?.label;

describe("backlog item action options", () => {
  it("counts the item's subitems at every depth in its Delete label", () => {
    const parent = item("parent");
    const workItems = [
      parent,
      item("a", { parentWorkItemId: "parent" }),
      item("b", { parentWorkItemId: "parent" }),
      item("a-1", { parentWorkItemId: "a" }),
      item("other"),
    ];

    const options = getBacklogItemActionOptions(parent, facts(workItems));

    expect(labelOf(parent, options, "delete")).toBe("Delete (and 3 subitems)");
  });

  it("counts a synced item's subitems by source id within its connection", () => {
    const synced = (
      _id: string,
      connection: string,
      patch: Partial<LocalWorkItem>,
    ) =>
      item(_id, {
        source: "azure_devops",
        sourceConnectionId: connection,
        ...patch,
      });
    const parent = synced("parent", "work", { sourceId: "7" });
    const workItems = [
      parent,
      synced("mine", "work", { sourceId: "8", parentSourceId: "7" }),
      synced("client", "client", { sourceId: "8", parentSourceId: "7" }),
    ];

    expect(
      getBacklogItemActionOptions(parent, facts(workItems)).subitemCount,
    ).toBe(1);
  });

  it("offers Add subitem on a subitem, at any depth", () => {
    const top = item("top");
    const child = item("child", { parentWorkItemId: "top" });
    const grandchild = item("grandchild", { parentWorkItemId: "child" });
    const workItems = [top, child, grandchild];

    for (const workItem of [child, grandchild]) {
      const addSubitem = getBacklogItemActions(
        workItem,
        getBacklogItemActionOptions(workItem, facts(workItems)),
      ).find((action) => action.id === "add-subitem");
      expect(addSubitem?.disabledReason).toBeUndefined();
    }
  });

  it("offers Stop on the item whose entry runs, and Unsnooze while a snooze hides it", () => {
    const running = item("running");
    const snoozed = item("snoozed", { snoozedUntil: 2_000 });
    const state = facts([running, snoozed], { timers: [timer("running")] });

    const runningActions = getBacklogItemActions(
      running,
      getBacklogItemActionOptions(running, state),
    ).map((action) => action.id);
    const snoozedActions = getBacklogItemActions(
      snoozed,
      getBacklogItemActionOptions(snoozed, state),
    ).map((action) => action.id);

    expect(runningActions).toContain("stop-entry");
    expect(snoozedActions).toContain("unsnooze");
    expect(snoozedActions).toContain("start-entry");
  });

  it("names the item's tool in Open in, GitHub included", () => {
    const plugins = [
      { id: "github", displayName: "GitHub" },
      { id: "azure_devops", displayName: "Azure DevOps" },
    ];
    const issue = item("issue", {
      source: "github",
      sourceId: "12",
      sourceUrl: "https://github.com/acme/api/issues/12",
    });
    const workItem = item("work-item", {
      source: "azure_devops",
      sourceId: "7",
      sourceUrl: "https://dev.azure.com/acme/api/_workitems/edit/7",
    });

    expect(
      labelOf(
        issue,
        getBacklogItemActionOptions(issue, facts([issue], { plugins })),
        "open-in-source",
      ),
    ).toBe("Open in GitHub");
    expect(
      labelOf(
        workItem,
        getBacklogItemActionOptions(workItem, facts([workItem], { plugins })),
        "open-in-source",
      ),
    ).toBe("Open in Azure DevOps");
  });

  it("keeps what the surface adds, such as the editor's Edit mode", () => {
    const edited = item("edited");

    const options = getBacklogItemActionOptions(edited, facts([edited]), {
      isEditing: true,
    });

    expect(
      getBacklogItemActions(edited, options).find(
        (action) => action.id === "edit",
      )?.disabledReason,
    ).toBe("Already editing");
  });
});
