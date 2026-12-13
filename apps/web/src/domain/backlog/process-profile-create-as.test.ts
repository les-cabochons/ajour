import { describe, expect, it } from "vitest";
import {
  processProfilesCapabilitySchema,
  type BacklogPerson,
} from "@ajour/shared";
import azureDevOpsPlugin from "../../../../desktop/fixtures/ajour-plugins-azure-devops-process-profiles-plugin.json";
import gitHubPlugin from "../../../../desktop/fixtures/ajour-plugins-github-label-writes-plugin.json";
import {
  readProcess,
  type ProcessConnection,
} from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";

/**
 * What an agent's create writes (#1091): the type and labels the profile's
 * "create as" gives the level, with the With change laid over them, read
 * from the profiles the plugins ship. A child's level is its parent's plus
 * one, in its parent's spec.
 */

const [featurePbiTask] = processProfilesCapabilitySchema.parse(
  azureDevOpsPlugin.capabilities.connector.processProfiles,
);
const [mattPocock, wayfinder] = processProfilesCapabilitySchema.parse(
  gitHubPlugin.capabilities.connector.processProfiles,
);

const me: BacklogPerson = { id: "robin", displayName: "Robin" };
const runner: BacklogPerson = { id: "runner", displayName: "Runner" };

function azureDevOps(
  extra: Partial<ProcessConnection> = {},
): ProcessConnection {
  return {
    connectionId: "ado-1",
    available: [featurePbiTask!],
    settings: { profileIds: [featurePbiTask!.id], agentAccounts: [runner] },
    me: me.id,
    viewer: me,
    toolName: "Azure DevOps",
    writes: { state: true, labels: true, assignee: true },
    ...extra,
  };
}

function gitHub(extra: Partial<ProcessConnection> = {}): ProcessConnection {
  return {
    connectionId: "gh-1",
    available: [mattPocock!, wayfinder!],
    settings: { profileIds: [mattPocock!.id, wayfinder!.id] },
    me: me.id,
    viewer: me,
    toolName: "GitHub",
    writes: { state: true, labels: true, assignee: true },
    ...extra,
  };
}

function adoItem(
  sourceId: string,
  sourceWorkItemType: string,
  extra: Partial<LocalWorkItem> = {},
): LocalWorkItem {
  return {
    _id: `ado-${sourceId}`,
    title: `${sourceWorkItemType} ${sourceId}`,
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId,
    sourceProjectName: "Garden",
    sourceWorkItemType,
    sourceStatusLabel: "New",
    assignee: null,
    labels: [],
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

function issue(number: number, extra: Partial<LocalWorkItem> = {}) {
  const url = `https://github.com/acme/api/issues/${number}`;
  return {
    _id: `gh-${number}`,
    title: `Issue ${number}`,
    status: "active",
    source: "github",
    sourceConnectionId: "gh-1",
    sourceId: url,
    sourceProjectName: "acme/api",
    sourceWorkItemType: "Issue",
    sourceStatusLabel: "Open",
    assignee: null,
    labels: [],
    createdAt: 0,
    ...extra,
  } as LocalWorkItem;
}

const garden = { sourceConnectionId: "ado-1", sourceProjectName: "Garden" };
const api = { sourceConnectionId: "gh-1", sourceProjectName: "acme/api" };

/** A Feature with one PBI and one Task under it. */
function featureTree() {
  const feature = adoItem("100", "Feature");
  const pbi = adoItem("101", "Product Backlog Item", { parentSourceId: "100" });
  const task = adoItem("201", "Task", { parentSourceId: "101" });
  return { feature, pbi, task, items: [feature, pbi, task] };
}

describe("creating in Azure DevOps under Feature → PBI → Task", () => {
  it("creates a spec as a Feature, and each child one level down: a PBI under it, Tasks deeper", () => {
    const { feature, pbi, task, items } = featureTree();
    const process = readProcess({ connections: [azureDevOps()], items });
    expect(process.createPlanOf({ as: "spec", where: garden })).toEqual({
      kind: "create",
      profile: featurePbiTask,
      level: "spec",
      itemType: "Feature",
      labels: [],
    });
    const child = (parent: LocalWorkItem) =>
      process.createPlanOf({ as: "item", where: garden, parent });
    expect(child(feature)).toMatchObject({
      level: "item",
      itemType: "Product Backlog Item",
    });
    expect(child(pbi)).toMatchObject({ level: "subitem", itemType: "Task" });
    expect(child(task)).toMatchObject({ level: "subitem", itemType: "Task" });
  });

  it("lays the With change over the new item: tags, and the user as assignee for you", () => {
    const { pbi, items } = featureTree();
    const process = readProcess({ connections: [azureDevOps()], items });
    expect(
      process.createPlanOf({
        as: "item",
        where: garden,
        parent: pbi,
        with: "agent",
      }),
    ).toEqual({
      kind: "create",
      profile: featurePbiTask,
      level: "subitem",
      itemType: "Task",
      labels: ["ready-for-agent"],
    });
    expect(
      process.createPlanOf({
        as: "item",
        where: garden,
        parent: pbi,
        with: "you",
      }),
    ).toMatchObject({ labels: ["ready-for-human"], assignee: me });
  });

  it("takes another type, and refuses a spec its profile wouldn't read as one", () => {
    const { feature, items } = featureTree();
    const process = readProcess({ connections: [azureDevOps()], items });
    expect(
      process.createPlanOf({
        as: "item",
        where: garden,
        parent: feature,
        type: "Bug",
      }),
    ).toMatchObject({ level: "item", itemType: "Bug" });
    expect(
      process.createPlanOf({ as: "spec", where: garden, type: "Epic" }),
    ).toEqual({
      kind: "refused",
      reason:
        "Feature → PBI → Task reads a spec from its type (Feature), so an Epic wouldn't be a spec. Leave out type, or name another process.",
    });
  });

  it("refuses with when the user's account isn't known yet", () => {
    const { feature, items } = featureTree();
    const process = readProcess({
      connections: [azureDevOps({ viewer: undefined, me: undefined })],
      items,
    });
    expect(
      process.createPlanOf({
        as: "item",
        where: garden,
        parent: feature,
        with: "you",
      }),
    ).toEqual({
      kind: "refused",
      reason:
        "Ajour doesn't know your Azure DevOps account yet. It learns it on the next full sync.",
    });
  });
});

describe("creating in GitHub under the shipped profiles", () => {
  it("creates a spec as an issue with the first profile's labels, and an item under a top issue that becomes its spec", () => {
    const top = issue(1);
    const process = readProcess({ connections: [gitHub()], items: [top] });
    expect(process.createPlanOf({ as: "spec", where: api })).toEqual({
      kind: "create",
      profile: mattPocock,
      level: "spec",
      labels: ["ready-for-agent"],
    });
    // An issue with no parent is the top of a tree once it has a child.
    expect(
      process.createPlanOf({ as: "item", where: api, parent: top }),
    ).toEqual({
      kind: "create",
      profile: mattPocock,
      level: "item",
      labels: ["ready-for-agent"],
    });
  });

  it("gives a subitem only what the profile creates subitems as", () => {
    const spec = issue(1);
    const item = issue(2, { parentSourceId: spec.sourceId });
    const process = readProcess({
      connections: [gitHub()],
      items: [spec, item],
    });
    expect(
      process.createPlanOf({ as: "item", where: api, parent: item }),
    ).toEqual({
      kind: "create",
      profile: mattPocock,
      level: "subitem",
      labels: [],
    });
  });

  it("removes the profile's labels for nobody", () => {
    const process = readProcess({ connections: [gitHub()], items: [] });
    expect(
      process.createPlanOf({ as: "spec", where: api, with: "nobody" }),
    ).toMatchObject({ labels: [] });
  });

  it("follows the process the agent names, and refuses one that isn't on", () => {
    const process = readProcess({ connections: [gitHub()], items: [] });
    expect(
      process.createPlanOf({ as: "spec", where: api, process: "wayfinder" }),
    ).toMatchObject({ profile: wayfinder, labels: ["wayfinder:map"] });
    expect(
      process.createPlanOf({ as: "spec", where: api, process: "Spec Kit" }),
    ).toEqual({
      kind: "refused",
      reason:
        'No process named "Spec Kit" is on for acme/api. Name one of: Matt Pocock skills, Wayfinder.',
    });
  });

  it("refuses a With the profile's rules wouldn't give the new item", () => {
    const map = issue(1, { labels: [{ name: "wayfinder:map" }] });
    const process = readProcess({
      connections: [gitHub({ settings: { profileIds: [wayfinder!.id] } })],
      items: [map],
    });
    // A claimed wayfinder:task is the user's, whoever claims it.
    expect(
      process.createPlanOf({
        as: "item",
        where: api,
        parent: map,
        with: "agent",
      }),
    ).toEqual({
      kind: "refused",
      reason:
        "Wayfinder can't put this item with an agent: its rules would leave it with you.",
    });
  });

  it("creates a top-level item as an item of the first profile on", () => {
    const process = readProcess({ connections: [gitHub()], items: [] });
    expect(process.createPlanOf({ as: "item", where: api })).toEqual({
      kind: "create",
      profile: mattPocock,
      labels: ["ready-for-agent"],
    });
  });
});

describe("creating with no process on", () => {
  const off = () =>
    readProcess({ connections: [gitHub({ settings: undefined })], items: [] });

  it("refuses a spec", () => {
    expect(off().createPlanOf({ as: "spec", where: api })).toMatchObject({
      kind: "refused",
    });
  });

  it("needs a type for an item, and creates it as that type alone", () => {
    expect(off().createPlanOf({ as: "item", where: api })).toEqual({
      kind: "refused",
      reason:
        "No process is on for acme/api, so Ajour can't tell what to create it as. Give a type, such as Issue on GitHub or Task on Azure DevOps.",
    });
    expect(
      off().createPlanOf({ as: "item", where: api, type: "Issue" }),
    ).toEqual({ kind: "create", itemType: "Issue", labels: [] });
  });

  it("refuses with, which only a process can write", () => {
    expect(
      off().createPlanOf({
        as: "item",
        where: api,
        type: "Issue",
        with: "agent",
      }),
    ).toEqual({
      kind: "refused",
      reason:
        "No process is on for acme/api, so no process profile says how to put the item with an agent.",
    });
  });
});
