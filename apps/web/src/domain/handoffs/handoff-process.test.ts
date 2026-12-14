import { describe, expect, it } from "vitest";
import type { Handoff } from "@ajour/shared/handoffs";
import type {
  ProcessHandoff,
  ProcessReading,
} from "@/domain/backlog/process-profiles";
import {
  handoffStartProcess,
  specAgentThreads,
  specThreadLine,
} from "@/domain/handoffs/handoff-process";
import type { LocalWorkItem } from "@/domain/local-state";

/** What a hand off sends and says from its item's process (#1088). */

const item = (n: number, extra: Partial<LocalWorkItem> = {}) =>
  ({
    _id: `item-${n}`,
    title: `Item ${n}`,
    sourceExternalId: `AJ-${n}`,
    sourceUrl: `https://x/${n}`,
    ...extra,
  }) as LocalWorkItem;

describe("what a hand off sends from its process", () => {
  it("sends a spec's prompt and its open items, keys and links", () => {
    const handoff: ProcessHandoff = {
      level: "spec",
      prompt: "/implement-spec {{item.url}}",
      openItems: [
        item(2),
        item(3, { sourceExternalId: undefined, sourceUrl: undefined }),
      ],
    };
    expect(handoffStartProcess(handoff)).toEqual({
      profilePrompt: "/implement-spec {{item.url}}",
      spec: {
        items: [
          { key: "AJ-2", title: "Item 2", url: "https://x/2" },
          { key: "", title: "Item 3", url: "" },
        ],
      },
    });
  });

  it("lists at most 200 items and counts the rest", () => {
    const openItems = Array.from({ length: 203 }, (_, n) => item(n));
    const sent = handoffStartProcess({ level: "spec", openItems });
    expect(sent.spec?.items).toHaveLength(200);
    expect(sent.spec?.more).toBe(3);
    expect(sent).not.toHaveProperty("profilePrompt");
  });

  it("sends an item's prompt alone, and nothing outside a process", () => {
    expect(
      handoffStartProcess({ level: "item", prompt: "/implement {{item.url}}" }),
    ).toEqual({ profilePrompt: "/implement {{item.url}}" });
    expect(handoffStartProcess(undefined)).toEqual({});
  });
});

describe("the quiet line under a hand off of an item in a working spec", () => {
  it("names the spec and what its thread does", () => {
    const spec = item(1, { title: "Week grid" });
    expect(
      specThreadLine({ level: "item", specThread: { spec, mark: "working" } }),
    ).toBe("Its spec, Week grid, has a thread working too.");
    expect(
      specThreadLine({
        level: "item",
        specThread: { spec, mark: "needs-you" },
      }),
    ).toBe("Its spec, Week grid, has a thread waiting on you.");
    expect(specThreadLine({ level: "item" })).toBeUndefined();
    expect(specThreadLine(undefined)).toBeUndefined();
  });
});

describe("the threads a spec page's Agents card lists", () => {
  const spec = item(1, { title: "Week grid" });
  const child = item(2);
  const other = item(9);
  const process = {
    specOf: (candidate: LocalWorkItem) =>
      candidate === spec || candidate === child ? { spec } : undefined,
  } as unknown as ProcessReading;
  const thread = (
    id: string,
    workItemId: string,
    state: Handoff["state"],
    changedAt: number,
    extra: Partial<Handoff> = {},
  ) => ({ id, workItemId, state, changedAt, ...extra }) as Handoff;

  it("lists the live threads of the spec and its items, those waiting on the user first", () => {
    const threads = [
      thread("a", spec._id, "working", 1),
      thread("b", child._id, "working", 5),
      thread("c", child._id, "needs-you", 2),
      thread("d", child._id, "done", 9),
      thread("e", other._id, "working", 9),
      thread("f", spec._id, "needs-you", 9, {
        paused: { reason: "Off", since: 9 },
      }),
    ];
    expect(
      specAgentThreads(spec, process, threads, [spec, child, other]).map(
        (entry) => [entry.handoff.id, entry.item.title],
      ),
    ).toEqual([
      ["c", "Item 2"],
      ["b", "Item 2"],
      ["a", "Week grid"],
    ]);
  });
});
