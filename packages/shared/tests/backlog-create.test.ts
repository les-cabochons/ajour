import { describe, expect, it } from "vitest";
import {
  backlogCreateItemRequestSchema,
  backlogCreateItemResultSchema,
} from "../backlog-create";
import {
  pluginCapabilitiesObjectSchema,
  pluginOffersAgentAccess,
} from "../plugins";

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
    };
    expect(backlogCreateItemResultSchema.parse(answer)).toEqual(answer);
    expect(() =>
      backlogCreateItemResultSchema.parse({ externalId: "acme/api#12" }),
    ).toThrow();
  });
});
