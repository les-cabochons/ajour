import { describe, expect, it } from "vitest";
import {
  backlogCreateItemRequestSchema,
  backlogCreateItemResultSchema,
} from "../backlog-create";
import {
  backlogSyncRequestSchema,
  pluginCapabilitiesObjectSchema,
  pluginOffersAgentAccess,
} from "../plugins";
import { backlogSpecTreesSchema } from "../process-profiles";

/*
 * Creating an item in the tracker (#1091): an agent's create, through
 * Ajour's MCP server. The plugin answers the new item's source id, and
 * names what a later step missed rather than undo the create.
 */

describe("the create item contract", () => {
  it("is declared as an empty object under the connector, and gives the connection Agent access", () => {
    const capabilities = pluginCapabilitiesObjectSchema.parse({
      connector: { createItem: {} },
    });
    expect(capabilities.connector?.createItem).toEqual({});
    expect(pluginOffersAgentAccess({ capabilities })).toBe(true);
  });

  it("takes the source project, type, title, Markdown description, parent, labels, assignee and state", () => {
    expect(
      backlogCreateItemRequestSchema.parse({
        sourceProject: " acme/api ",
        itemType: "Feature",
        title: " Export as PDF ",
        description: "## Why\n\n- paper",
        parentSourceId: "https://github.com/acme/api/issues/1",
        labels: ["ready-for-agent"],
        assignee: "octocat",
        state: "Open",
      }),
    ).toEqual({
      sourceProject: "acme/api",
      itemType: "Feature",
      title: "Export as PDF",
      description: "## Why\n\n- paper",
      parentSourceId: "https://github.com/acme/api/issues/1",
      labels: ["ready-for-agent"],
      assignee: "octocat",
      state: "Open",
    });
  });

  it("takes an area and an iteration from a plugin that places items by them (#1092)", () => {
    const capabilities = pluginCapabilitiesObjectSchema.parse({
      connector: { createItem: { areaAndIteration: true } },
    });
    expect(capabilities.connector?.createItem).toEqual({
      areaAndIteration: true,
    });
    expect(
      backlogCreateItemRequestSchema.parse({
        sourceProject: "Mercury",
        title: "Checkout v2",
        area: " Mercury\\Payments ",
        iteration: "Sprint 13",
      }),
    ).toMatchObject({ area: "Mercury\\Payments", iteration: "Sprint 13" });
    for (const placed of [
      { area: " " },
      { iteration: "" },
      { area: "x".repeat(4_001) },
    ]) {
      expect(() =>
        backlogCreateItemRequestSchema.parse({
          sourceProject: "Mercury",
          title: "Checkout v2",
          ...placed,
        }),
      ).toThrow();
    }
  });

  it("refuses an item without a title or project, a description past 10,000 characters, and more than 100 labels", () => {
    const base = { sourceProject: "acme/api", title: "Export" };
    expect(() =>
      backlogCreateItemRequestSchema.parse({ ...base, title: " " }),
    ).toThrow();
    expect(() =>
      backlogCreateItemRequestSchema.parse({ ...base, sourceProject: "" }),
    ).toThrow();
    expect(() =>
      backlogCreateItemRequestSchema.parse({
        ...base,
        description: "x".repeat(10_001),
      }),
    ).toThrow();
    expect(() =>
      backlogCreateItemRequestSchema.parse({
        ...base,
        labels: Array.from({ length: 101 }, (_, index) => `l${index}`),
      }),
    ).toThrow();
  });

  it("answers the new item's source id, and what a step after the create missed", () => {
    const answer = {
      sourceId: "https://github.com/acme/api/issues/12",
      externalId: "acme/api#12",
      url: "https://github.com/acme/api/issues/12",
      missing: [
        "The sub-issue link to acme/api#1: GitHub refused it: too many sub-issues.",
      ],
      // Whether it is under its parent, apart from other steps such as blocking links (#1093).
      parentLinked: false,
    };
    expect(backlogCreateItemResultSchema.parse(answer)).toEqual(answer);
    expect(() =>
      backlogCreateItemResultSchema.parse({ externalId: "acme/api#12" }),
    ).toThrow();
  });

  it("takes the whole reference and URL of an issue in a long repository, as a sync's request does", () => {
    // GitHub owners run to 39 characters and repository names to 100.
    const repository = `${"o".repeat(39)}/${"r".repeat(80)}`;
    expect(repository).toHaveLength(120);
    const answer = {
      sourceId: `https://github.com/${repository}/issues/12345`,
      externalId: `${repository}#12345`,
      url: `https://github.com/${repository}/issues/12345`,
    };
    expect(backlogCreateItemResultSchema.parse(answer)).toEqual(answer);
    // The refresh after the create names the item by both.
    expect(
      backlogSyncRequestSchema.parse({
        trigger: "manual",
        refresh: true,
        sourceId: answer.sourceId,
        externalId: answer.externalId,
        workItems: [],
      }),
    ).toMatchObject({ externalId: answer.externalId });
  });
});

describe("the items Ajour created, in a full sync's spec trees", () => {
  it("are sent with the rules, by source id, up to 500", () => {
    const created = [
      "https://github.com/acme/api/issues/12",
      "https://github.com/acme/api/issues/13",
    ];
    expect(
      backlogSpecTreesSchema.parse({ rules: [{ treeTop: true }], created }),
    ).toEqual({ rules: [{ treeTop: true }], created });
    expect(() =>
      backlogSpecTreesSchema.parse({
        rules: [],
        created: Array.from({ length: 501 }, (_, n) => `acme/api#${n}`),
      }),
    ).toThrow();
  });
});
