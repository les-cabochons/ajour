import { describe, expect, it } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import {
  readProcess,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * Which synced items are specs, backlog items and subitems, and each item's
 * spec at any depth (#1075), read from stored items and turned-on profiles.
 */

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [],
};
const wayfinder: ProcessProfile = {
  id: "wayfinder",
  name: "Wayfinder",
  spec: { labels: ["wayfinder:map"], showAs: "Map" },
  with: [],
};
const featurePbiTask: ProcessProfile = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"] },
  levels: { subitemTypes: ["Task"] },
  with: [],
};

function synced(
  connectionId: string,
  sourceId: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `${connectionId}-${sourceId}`,
    title: `Item ${sourceId}`,
    status: "active",
    source: connectionId.startsWith("ado") ? "azure_devops" : "github",
    sourceConnectionId: connectionId,
    sourceId,
    sourceProjectName: "acme/site",
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

function connection(
  connectionId: string,
  available: ProcessProfile[],
  profileIds?: string[],
): ProcessConnection {
  return {
    connectionId,
    available,
    ...(profileIds ? { settings: { profileIds } } : {}),
  };
}

describe("specs, backlog items and subitems", () => {
  it("makes an item of the spec's type a spec, its children items and theirs subitems", () => {
    const feature = synced("ado-1", "100", { sourceWorkItemType: "Feature" });
    const pbi = synced("ado-1", "101", {
      sourceWorkItemType: "Product Backlog Item",
      parentSourceId: "100",
    });
    const task = synced("ado-1", "102", {
      sourceWorkItemType: "Task",
      parentSourceId: "101",
    });
    const deeper = synced("ado-1", "103", {
      sourceWorkItemType: "Task",
      parentSourceId: "102",
    });
    const items = [feature, pbi, task, deeper];
    const process = readProcess({
      connections: [
        connection("ado-1", [featurePbiTask], ["feature-pbi-task"]),
      ],
      items,
    });

    expect(items.map((item) => process.levelOf(item))).toEqual([
      "spec",
      "item",
      "subitem",
      "subitem",
    ]);
    for (const item of items) {
      expect(process.specOf(item)?.spec).toBe(feature);
    }
    expect(process.specOf(pbi)?.profile).toBe(featurePbiTask);
  });

  it("lets a level's types name a child that sits at the other depth", () => {
    const feature = synced("ado-1", "100", { sourceWorkItemType: "Feature" });
    const pbi = synced("ado-1", "101", {
      sourceWorkItemType: "Product Backlog Item",
      parentSourceId: "100",
    });
    const nested = synced("ado-1", "102", {
      sourceWorkItemType: "Product Backlog Item",
      parentSourceId: "101",
    });
    const process = readProcess({
      connections: [
        connection(
          "ado-1",
          [
            {
              ...featurePbiTask,
              levels: {
                itemTypes: ["Product Backlog Item"],
                subitemTypes: ["Task"],
              },
            },
          ],
          ["feature-pbi-task"],
        ),
      ],
      items: [feature, pbi, nested],
    });
    expect(process.levelOf(nested)).toBe("item");
  });

  it("makes an item with the spec's label a spec, named by the profile's label", () => {
    const map = synced("github-1", "1", {
      labels: [{ name: "wayfinder:map" }],
    });
    const ticket = synced("github-1", "2", { parentSourceId: "1" });
    const process = readProcess({
      connections: [connection("github-1", [wayfinder], ["wayfinder"])],
      items: [map, ticket],
    });
    expect(process.levelOf(map)).toBe("spec");
    expect(process.specOf(ticket)).toEqual({
      spec: map,
      profile: wayfinder,
      label: "Map",
    });
  });

  it("makes the top of a tree with children a spec, and a lone item none", () => {
    const top = synced("github-1", "1");
    const child = synced("github-1", "2", { parentSourceId: "1" });
    const lone = synced("github-1", "3");
    const process = readProcess({
      connections: [connection("github-1", [skills], ["matt-pocock-skills"])],
      items: [top, child, lone],
    });
    expect(process.levelOf(top)).toBe("spec");
    expect(process.levelOf(child)).toBe("item");
    expect(process.levelOf(lone)).toBeUndefined();
    expect(process.specOf(lone)).toBeUndefined();
    expect(process.specOf(child)?.label).toBeUndefined();
  });

  it("gives each spec to the first profile on the list whose rule matches it", () => {
    const map = synced("github-1", "1", {
      labels: [{ name: "wayfinder:map" }],
    });
    const ticket = synced("github-1", "2", { parentSourceId: "1" });
    const items = [map, ticket];
    const wayfinderFirst = readProcess({
      connections: [
        connection(
          "github-1",
          [skills, wayfinder],
          ["wayfinder", "matt-pocock-skills"],
        ),
      ],
      items,
    });
    const skillsFirst = readProcess({
      connections: [
        connection(
          "github-1",
          [skills, wayfinder],
          ["matt-pocock-skills", "wayfinder"],
        ),
      ],
      items,
    });
    expect(wayfinderFirst.specOf(ticket)?.profile).toBe(wayfinder);
    expect(wayfinderFirst.specOf(ticket)?.label).toBe("Map");
    expect(skillsFirst.specOf(ticket)?.profile).toBe(skills);
    expect(skillsFirst.specOf(ticket)?.label).toBeUndefined();
  });

  it("puts an item under its nearest spec", () => {
    const top = synced("github-1", "1");
    const map = synced("github-1", "2", {
      parentSourceId: "1",
      labels: [{ name: "wayfinder:map" }],
    });
    const ticket = synced("github-1", "3", { parentSourceId: "2" });
    const process = readProcess({
      connections: [
        connection(
          "github-1",
          [skills, wayfinder],
          ["wayfinder", "matt-pocock-skills"],
        ),
      ],
      items: [top, map, ticket],
    });
    expect(process.specOf(map)?.spec).toBe(map);
    expect(process.levelOf(map)).toBe("spec");
    expect(process.specOf(ticket)?.spec).toBe(map);
    expect(process.levelOf(ticket)).toBe("item");
  });

  it("follows a source project's own list", () => {
    const top = synced("github-1", "1", { sourceProjectName: "acme/legacy" });
    const child = synced("github-1", "2", {
      sourceProjectName: "acme/legacy",
      parentSourceId: "1",
    });
    const process = readProcess({
      connections: [
        {
          connectionId: "github-1",
          available: [skills],
          settings: {
            profileIds: ["matt-pocock-skills"],
            projects: { "acme/legacy": [] },
          },
        },
      ],
      items: [top, child],
    });
    expect(process.specOf(child)).toBeUndefined();
  });

  it("puts a manual subitem under its synced parent's spec", () => {
    const feature = synced("ado-1", "100", { sourceWorkItemType: "Feature" });
    const pbi = synced("ado-1", "101", {
      sourceWorkItemType: "Product Backlog Item",
      parentSourceId: "100",
    });
    const manual = {
      _id: "manual-child",
      title: "Manual child",
      status: "active",
      source: "manual",
      parentWorkItemId: pbi._id,
      createdAt: 0,
    } as LocalWorkItem;
    const manualUnderSpec = {
      ...manual,
      _id: "manual-item",
      parentWorkItemId: feature._id,
    } as LocalWorkItem;
    const process = readProcess({
      connections: [
        connection("ado-1", [featurePbiTask], ["feature-pbi-task"]),
      ],
      items: [feature, pbi, manual, manualUnderSpec],
    });
    expect(process.specOf(manual)?.spec).toBe(feature);
    expect(process.levelOf(manual)).toBe("subitem");
    expect(process.depthOf(manual)).toBe(2);
    expect(process.specOf(manualUnderSpec)?.spec).toBe(feature);
    expect(process.levelOf(manualUnderSpec)).toBe("item");
  });

  it("doesn't make an item with a parent the top of a tree when its parent isn't in Backlog", () => {
    const issue = synced("github-1", "2", { parentSourceId: "1" });
    const child = synced("github-1", "3", { parentSourceId: "2" });
    const process = readProcess({
      connections: [connection("github-1", [skills], ["matt-pocock-skills"])],
      items: [issue, child],
    });
    expect(process.levelOf(issue)).toBeUndefined();
    expect(process.specOf(child)).toBeUndefined();
  });

  it("reads a deep tree in linear time", () => {
    const count = 20_000;
    const chain = Array.from({ length: count }, (_, index) =>
      synced("ado-1", String(index), {
        sourceWorkItemType: index === 0 ? "Feature" : "Task",
        ...(index > 0 ? { parentSourceId: String(index - 1) } : {}),
      }),
    );
    const startedAt = performance.now();
    const process = readProcess({
      connections: [
        connection("ado-1", [featurePbiTask], ["feature-pbi-task"]),
      ],
      items: chain,
    });
    // From the bottom up, the worst order for a walk without memo.
    for (let index = count - 1; index >= 0; index -= 1) {
      process.specOf(chain[index]!);
    }
    const elapsed = performance.now() - startedAt;
    expect(process.specOf(chain[count - 1]!)?.spec).toBe(chain[0]);
    expect(process.depthOf(chain[count - 1]!)).toBe(count - 1);
    expect(process.depthOf(chain[0]!)).toBe(0);
    // A walk to the top per item takes 200M steps here, minutes, not this.
    expect(elapsed).toBeLessThan(5000);
  });

  it("changes nothing while no profile is on", () => {
    const feature = synced("ado-1", "100", { sourceWorkItemType: "Feature" });
    const pbi = synced("ado-1", "101", { parentSourceId: "100" });
    const manual = {
      _id: "local",
      title: "Local",
      status: "active",
      source: "manual",
      createdAt: 0,
    } as LocalWorkItem;
    const process = readProcess({
      connections: [connection("ado-1", [featurePbiTask])],
      items: [feature, pbi, manual],
    });
    for (const item of [feature, pbi, manual]) {
      expect(process.levelOf(item)).toBeUndefined();
      expect(process.specOf(item)).toBeUndefined();
    }
  });
});
