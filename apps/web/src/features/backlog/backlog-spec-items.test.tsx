// @vitest-environment jsdom
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import { readProcess } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { BacklogSpecItems } from "@/features/backlog/backlog-spec-items";
import { installDomShims, renderRoutes } from "@/test-support/dom";

/*
 * A spec page's Items tab (#1080): the spec's backlog items as Start / Then
 * / Last, then the done ones, each with its subitems, and what each row says.
 */

beforeAll(installDomShims);
afterEach(cleanup);

const profile: ProcessProfile = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"] },
  levels: { subitemTypes: ["Task"] },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
  ],
  stateBuckets: { New: "notStarted", Active: "inProgress", Done: "done" },
};

function synced(
  sourceId: string,
  title: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `ado-${sourceId}`,
    title,
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId,
    sourceProjectName: "Billing",
    sourceWorkItemType: "Product Backlog Item",
    sourceStatusLabel: "New",
    parentSourceId: "100",
    labels: [],
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

const spec = synced("100", "Invoice export", {
  sourceWorkItemType: "Feature",
  parentSourceId: undefined,
});
const items = [
  spec,
  synced("1", "Read the ledger", {
    sourceStatusLabel: "Active",
    labels: [{ name: "ready-for-agent" }],
  }),
  synced("2", "Write the CSV", { blockedBy: ["1"] }),
  synced("3", "Send the file", { blockedBy: ["2", "404"] }),
  synced("21", "Pick the columns", {
    parentSourceId: "2",
    sourceWorkItemType: "Task",
    labels: [{ name: "ready-for-human" }],
  }),
  synced("4", "Draft the format", {
    sourceStatusLabel: "Done",
    status: "archived",
  }),
];

async function renderTab() {
  const process = readProcess({
    connections: [
      {
        connectionId: "ado-1",
        available: [profile],
        settings: { profileIds: [profile.id] },
      },
    ],
    items,
  });
  await renderRoutes({
    routes: {
      "/": () => (
        <BacklogSpecItems spec={spec} process={process} workflowStates={[]} />
      ),
      "/backlog/$itemId": () => <p>Item page</p>,
    },
  });
}

const rowTitles = (section: HTMLElement) =>
  within(section)
    .getAllByRole("link")
    .map((link) => link.querySelector(".backlog-item-row-title")?.textContent);

describe("a spec's Items tab", () => {
  it("lists Start, Then, Last and Done, each item with its subitems below it", async () => {
    await renderTab();
    const sections = screen.getAllByRole("region");
    expect(
      sections.map((section) => section.getAttribute("aria-label")),
    ).toEqual(["Start", "Then", "Last", "Done"]);
    expect(sections.map(rowTitles)).toEqual([
      ["Read the ledger"],
      ["Write the CSV", "Pick the columns"],
      ["Send the file"],
      ["Draft the format"],
    ]);
  });

  it("says each item's source state, With, what it waits on and how many need you", async () => {
    await renderTab();
    const row = (title: string) =>
      screen.getByText(title).closest("a") as HTMLElement;
    expect(row("Read the ledger").textContent).toContain("Active");
    expect(row("Read the ledger").textContent).toContain("With an agent");
    expect(row("Write the CSV").textContent).toContain(
      "Waits on Read the ledger",
    );
    expect(row("Write the CSV").textContent).toContain("1");
    expect(within(row("Write the CSV")).getByTitle("1 needs you")).toBeTruthy();
    expect(row("Send the file").textContent).toContain(
      "Waits on Write the CSV and 1 more",
    );
    expect(
      within(row("Send the file")).getByTitle(
        "Write the CSV, an item not synced",
      ),
    ).toBeTruthy();
    expect(row("Pick the columns").textContent).toContain("With you");
    // A done blocker goes unsaid: nothing waits on it.
    expect(row("Draft the format").textContent).not.toContain("Waits on");
  });

  it("names the item it waits on in a loop, whichever blocker comes first", async () => {
    const looped = [
      spec,
      synced("1", "Read the ledger"),
      synced("2", "Write the CSV", { blockedBy: ["1", "3"] }),
      synced("3", "Send the file", { blockedBy: ["2"] }),
    ];
    const process = readProcess({
      connections: [
        {
          connectionId: "ado-1",
          available: [profile],
          settings: { profileIds: [profile.id] },
        },
      ],
      items: looped,
    });
    await renderRoutes({
      routes: {
        "/": () => (
          <BacklogSpecItems spec={spec} process={process} workflowStates={[]} />
        ),
      },
    });
    const row = (title: string) =>
      screen.getByText(title).closest("a") as HTMLElement;
    expect(row("Write the CSV").textContent).toContain(
      "Waits on Send the file, which waits on it in turn, and 1 more",
    );
    expect(row("Send the file").textContent).toContain(
      "Waits on Write the CSV, which waits on it in turn",
    );
  });

  it("says so when the spec has no backlog items", async () => {
    const process = readProcess({
      connections: [
        {
          connectionId: "ado-1",
          available: [profile],
          settings: { profileIds: [profile.id] },
        },
      ],
      items: [spec],
    });
    await renderRoutes({
      routes: {
        "/": () => (
          <BacklogSpecItems spec={spec} process={process} workflowStates={[]} />
        ),
      },
    });
    expect(
      screen.getByText("No backlog items under this spec yet."),
    ).toBeTruthy();
  });
});
