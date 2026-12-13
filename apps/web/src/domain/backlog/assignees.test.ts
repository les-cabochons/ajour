import { describe, expect, it } from "vitest";
import type { PluginsOverview } from "@ajour/shared";
import {
  assignedAfterWrite,
  assigneeSourceOf,
  connectionPeopleSource,
} from "@/domain/backlog/assignees";

function overview(
  connector: object,
  options: {
    enabled?: boolean;
    inactive?: boolean;
    access?: string[];
  } = {},
): PluginsOverview {
  const plugin = {
    id: "azure_devops",
    displayName: "Azure DevOps",
    apiVersion: 3,
    capabilities: { connector },
  } as PluginsOverview["plugins"][number];
  return {
    pluginsEnabled: true,
    plugins: [plugin],
    connectionGroups: [
      {
        plugin,
        enabled: options.enabled ?? true,
        inactiveCapabilities: options.inactive ? ["connector"] : undefined,
        connectionAccess: [
          {
            id: "peopleSearch",
            label: "Search people across the organisation",
            always: false,
            operations: ["searchItemPeople", "searchAssignees"],
          },
        ],
        connections: [{ id: "conn-1", access: options.access ?? [] } as never],
      },
    ],
  } as unknown as PluginsOverview;
}

const synced = {
  source: "azure_devops",
  sourceId: "4821",
  sourceConnectionId: "conn-1",
};

describe("assignees", () => {
  it("finds the connection that assigns a synced item, and whether it may search the organisation", () => {
    const assigns = { settle: true, assign: true };

    expect(
      assigneeSourceOf(synced, overview(assigns, { access: ["peopleSearch"] })),
    ).toEqual({
      pluginId: "azure_devops",
      connectionId: "conn-1",
      sourceId: "4821",
    });
    expect(assigneeSourceOf(synced, overview(assigns))).toEqual({
      pluginId: "azure_devops",
      connectionId: "conn-1",
      sourceId: "4821",
      peopleSearchOff: true,
    });
  });

  it.each([
    ["a manual item", { source: "manual" }, overview({ assign: true })],
    ["a plugin that doesn't assign", synced, overview({ settle: true })],
    [
      "a turned-off plugin",
      synced,
      overview({ assign: true }, { enabled: false }),
    ],
    [
      "backlog items turned off",
      synced,
      overview({ assign: true }, { inactive: true }),
    ],
    [
      "a removed connection",
      { ...synced, sourceConnectionId: "conn-2" },
      overview({ assign: true }),
    ],
    ["no plugin overview yet", synced, null],
  ])("has no assignees for %s", (_label, item, current) => {
    expect(assigneeSourceOf(item, current)).toBeUndefined();
  });
});

describe("a connection's people, for its agent accounts", () => {
  const assigns = { settle: true, assign: true };
  const connection = { pluginId: "azure_devops", connectionId: "conn-1" };

  it("searches from one of the connection's synced items", () => {
    const items = [
      { source: "manual" },
      { ...synced, sourceConnectionId: "conn-2", sourceId: "1" },
      synced,
    ];
    expect(
      connectionPeopleSource(items, connection, overview(assigns)),
    ).toEqual({
      assigns: true,
      source: {
        pluginId: "azure_devops",
        connectionId: "conn-1",
        sourceId: "4821",
        peopleSearchOff: true,
      },
    });
  });

  it("has nothing to search from before the connection syncs an item", () => {
    expect(connectionPeopleSource([], connection, overview(assigns))).toEqual({
      assigns: true,
    });
  });

  it("offers nothing when the plugin doesn't assign", () => {
    expect(
      connectionPeopleSource([synced], connection, overview({ settle: true })),
    ).toEqual({ assigns: false });
  });

  it("offers nothing while the connector is off", () => {
    expect(
      connectionPeopleSource(
        [synced],
        connection,
        overview(assigns, { inactive: true }),
      ),
    ).toEqual({ assigns: false });
    expect(
      connectionPeopleSource(
        [synced],
        connection,
        overview(assigns, { enabled: false }),
      ),
    ).toEqual({ assigns: false });
  });
});

describe("who has an item once a write assigns it (#1082)", () => {
  const alex = { id: "alex", displayName: "Alex" };
  const sam = { id: "sam", displayName: "Sam" };
  const kim = { id: "kim", displayName: "Kim" };
  const shared = { assignee: alex, otherAssignees: [sam, kim] };

  it("replaces the assignee Ajour shows, and the other assignees stay", () => {
    expect(assignedAfterWrite(shared, { id: "bo", displayName: "Bo" })).toEqual(
      {
        assignee: { id: "bo", displayName: "Bo" },
        otherAssignees: [sam, kim],
      },
    );
  });

  it("shows the first other assignee after an unassign, as the next sync sends it", () => {
    expect(assignedAfterWrite(shared, null)).toEqual({
      assignee: sam,
      otherAssignees: [kim],
    });
    expect(
      assignedAfterWrite({ assignee: alex, otherAssignees: [sam] }, null),
    ).toEqual({ assignee: sam, otherAssignees: undefined });
  });

  it("lists a chosen other assignee once", () => {
    expect(assignedAfterWrite(shared, sam)).toEqual({
      assignee: sam,
      otherAssignees: [kim],
    });
  });

  it("leaves an item with one assignee as before", () => {
    expect(assignedAfterWrite({ assignee: alex }, null)).toEqual({
      assignee: null,
    });
    expect(assignedAfterWrite({ assignee: alex }, sam)).toEqual({
      assignee: sam,
    });
  });
});
