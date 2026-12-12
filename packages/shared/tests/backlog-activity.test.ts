import { describe, expect, it } from "vitest";
import {
  backlogItemActivityRequestSchema,
  backlogItemActivityResultSchema,
} from "../backlog-activity";
import { pluginCapabilitiesObjectSchema } from "../plugins";

/*
 * An item's activity: its state and assignee changes as the tracker records
 * them, read when the peek opens and never stored (ADR 0008).
 */

describe("the item activity contract", () => {
  it("is declared as an empty object under the connector", () => {
    expect(
      pluginCapabilitiesObjectSchema.parse({ connector: { activity: {} } })
        .connector?.activity,
    ).toEqual({});
  });

  it("asks for an item's newest changes, at most 100", () => {
    expect(
      backlogItemActivityRequestSchema.parse({ sourceId: " 42 ", limit: 20 }),
    ).toEqual({ sourceId: "42", limit: 20 });
    expect(() =>
      backlogItemActivityRequestSchema.parse({ sourceId: "42", limit: 101 }),
    ).toThrow();
    expect(() =>
      backlogItemActivityRequestSchema.parse({ sourceId: " ", limit: 20 }),
    ).toThrow();
  });

  it("answers creations, state and assignee changes, with who made them when the tracker says", () => {
    const answer = {
      viewer: { id: "me", displayName: "Me" },
      changes: [
        {
          id: "3",
          kind: "assignee",
          at: "2026-12-12T10:00:00Z",
          actor: { id: "me", displayName: "Me" },
          from: "Ana",
        },
        {
          id: "2",
          kind: "state",
          at: "2026-12-11T10:00:00Z",
          from: "Active",
          to: "Resolved",
        },
        {
          id: "1",
          kind: "created",
          at: "2026-12-10T10:00:00Z",
          actor: { id: "ana", displayName: "Ana" },
        },
      ],
    };
    expect(backlogItemActivityResultSchema.parse(answer)).toEqual(answer);
  });

  it("refuses a kind of change it doesn't know", () => {
    expect(() =>
      backlogItemActivityResultSchema.parse({
        changes: [{ id: "1", kind: "title", at: "2026-12-10T10:00:00Z" }],
      }),
    ).toThrow();
  });
});
