import { describe, expect, it } from "vitest";
import { handoffTemplateDefaults } from "@ajour/shared/handoff-templates";
import type { Handoff } from "@ajour/shared/handoffs";
import type {
  ProcessHandoff,
  ProcessReading,
} from "@/domain/backlog/process-profiles";
import {
  askingThreadOf,
  handoffStartProcess,
  prepareHandoff,
  specAgentThreads,
  specThreadLine,
  threadQuestionOf,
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

  it("sends every open item, however many", () => {
    const openItems = Array.from({ length: 1_203 }, (_, n) => item(n));
    const sent = handoffStartProcess({ level: "spec", openItems });
    expect(sent.spec?.items).toHaveLength(1_203);
    expect(sent.spec).not.toHaveProperty("more");
    expect(sent).not.toHaveProperty("profilePrompt");
  });

  it("sends an item's prompt alone, and nothing outside a process", () => {
    expect(
      handoffStartProcess({ level: "item", prompt: "/implement {{item.url}}" }),
    ).toEqual({ profilePrompt: "/implement {{item.url}}" });
    expect(handoffStartProcess(undefined)).toEqual({});
  });
});

describe("what one hand off fills, for the start and both dialogs", () => {
  const templates = {
    ...handoffTemplateDefaults("Plugin {{item.key}}"),
    title: "[{{item.key}}] {{item.title}}",
    branch: "{{item.key|slug}}",
    spec: { branch: "spec/{{item.key|slug}}" },
  };
  const context = {
    item: { key: "AJ-1", title: "Week grid", url: "https://x/1", type: "" },
    projectName: "",
    repoName: "",
  };

  it("fills a spec's Spec set with the profile's prompt and its open items", () => {
    const prepared = prepareHandoff({
      templates,
      process: {
        level: "spec",
        prompt: "/implement-spec {{item.url}}\n{{spec.items}}",
        openItems: [item(2)],
      },
      defaultPrompt: "Plugin {{item.key}}",
      context,
    });
    expect(prepared.filled).toEqual({
      prompt: "/implement-spec https://x/1\n1. AJ-2 Item 2 https://x/2",
      title: "[AJ-1] Week grid",
      branch: "spec/aj-1",
    });
    expect(prepared.sendsSpecItems).toBe(true);
  });

  it("fills an item's Item set, and an item outside every spec the same", () => {
    const process: ProcessHandoff = {
      level: "item",
      prompt: "/implement {{item.url}}",
    };
    expect(
      prepareHandoff({
        templates,
        process,
        defaultPrompt: "Plugin {{item.key}}",
        context,
      }).filled,
    ).toEqual({
      prompt: "/implement https://x/1",
      title: "[AJ-1] Week grid",
      branch: "aj-1",
    });
    expect(
      prepareHandoff({
        templates,
        process: undefined,
        defaultPrompt: "Plugin {{item.key}}",
        context,
      }),
    ).toEqual({
      filled: {
        prompt: "Plugin AJ-1",
        title: "[AJ-1] Week grid",
        branch: "aj-1",
      },
      sendsSpecItems: false,
    });
  });

  it("says a spec's items go out only when its prompt lists them", () => {
    const spec = (prompt: string, openItems = [item(2)]): ProcessHandoff => ({
      level: "spec",
      prompt,
      openItems,
    });
    const sends = (process: ProcessHandoff) =>
      prepareHandoff({ templates, process, context }).sendsSpecItems;
    expect(sends(spec("/implement-spec {{item.url}}"))).toBe(false);
    expect(sends(spec("{{spec.items}}", []))).toBe(false);
    expect(sends(spec("{{spec.items}}"))).toBe(true);
  });
});

describe("the question a waiting thread asks (#1088)", () => {
  const record = (
    native: Record<string, unknown>,
    extra: Partial<Handoff> = {},
  ) =>
    ({
      id: "thread",
      workItemId: "item-1",
      startedAt: 1,
      changedAt: 1,
      state: "needs-you",
      native,
      history: [{ state: "needs-you", at: 1 }],
      ...extra,
    }) as unknown as Handoff;

  it("is no question when the tool reports only that it waits", () => {
    // The labels the shipped agent-handoff tools send while they wait.
    for (const label of [
      // T3 Code, OpenCode, Codex and Claude Code without a question.
      "Waiting for you",
      // Codex.
      "Waiting for approval",
      "Waiting for your answer",
      // Claude Code's state or status, capitalized, when it says no more.
      "Blocked",
      "Waiting",
    ])
      expect(threadQuestionOf(record({ label }))).toBeUndefined();
  });

  it("is the question Claude Code says it waits for, and none of its state words", () => {
    const claude = (
      native: Record<string, unknown>,
      extra: Partial<Handoff> = {},
    ) =>
      record(native, {
        pluginId: "agent-handoff",
        toolId: "claude",
        ...extra,
      });
    expect(
      threadQuestionOf(
        claude({
          label: "Approve running pnpm install?",
          waitingFor: "approve running pnpm install?",
        }),
      ),
    ).toEqual({ text: "Approve running pnpm install?", since: 1 });
    expect(
      threadQuestionOf(
        claude(
          { label: "Which printer?", waitingFor: "which printer?" },
          { toolId: "claude-desktop" },
        ),
      )?.text,
    ).toBe("Which printer?");
    // Its own state or status, capitalized, is never a question, now or in
    // the history.
    for (const label of ["Done", "Idle", "Busy", "Stopped", "Needs input"])
      expect(
        threadQuestionOf(
          claude(
            { label, claudeState: label.toLowerCase() },
            {
              history: [
                { state: "needs-you", at: 1, label },
              ] as Handoff["history"],
            },
          ),
        ),
      ).toBeUndefined();
  });

  it("dates the question from when its thread began the turn that ended in the wait", () => {
    // It went to working at 30 and Ajour noticed the wait at 42: the agent
    // posts its marked comment before it stops, so the wait counts from 30.
    expect(
      threadQuestionOf(
        record(
          { label: "Approve?" },
          {
            startedAt: 5,
            changedAt: 42,
            history: [
              { state: "needs-you", at: 10 },
              { state: "working", at: 30 },
              { state: "unknown", at: 35 },
              { state: "needs-you", at: 42 },
            ] as Handoff["history"],
          },
        ),
      ),
    ).toEqual({ text: "Approve?", since: 30 });
    // Its first wait counts from its start.
    expect(
      threadQuestionOf(
        record(
          { label: "Approve?" },
          {
            startedAt: 5,
            changedAt: 42,
            history: [{ state: "needs-you", at: 42 }] as Handoff["history"],
          },
        ),
      ),
    ).toEqual({ text: "Approve?", since: 5 });
  });

  it("falls back to the question given on the latest Needs you", () => {
    expect(
      threadQuestionOf(
        record(
          {},
          {
            history: [
              { state: "needs-you", at: 1, label: "A4 or Letter?" },
            ] as Handoff["history"],
          },
        ),
      ),
    ).toEqual({ text: "A4 or Letter?", since: 1 });
    expect(
      threadQuestionOf(
        record(
          { label: "Waiting for you" },
          {
            history: [
              { state: "needs-you", at: 1, label: "Waiting for you" },
            ] as Handoff["history"],
          },
        ),
      ),
    ).toBeUndefined();
  });

  it("comes from one thread, which Open thread opens too (#1083)", () => {
    // The older thread asked last; the newer one began later.
    const older = record(
      { label: "A4 or Letter?" },
      { id: "older", startedAt: 1, changedAt: 50 },
    );
    const newer = record(
      { label: "Approve?" },
      { id: "newer", startedAt: 10, changedAt: 20 },
    );
    expect(askingThreadOf([newer, older])?.id).toBe("older");
    expect(askingThreadOf([older, newer])?.id).toBe("older");
    // One that only says it waits gives way to one that asks.
    const bare = record(
      { label: "Waiting for you" },
      { id: "bare", startedAt: 30, changedAt: 60 },
    );
    expect(askingThreadOf([bare, newer])?.id).toBe("newer");
    expect(askingThreadOf([bare])?.id).toBe("bare");
    // A running or paused thread doesn't wait.
    expect(
      askingThreadOf([
        record({ label: "Approve?" }, { state: "working" }),
        record({ label: "Approve?" }, { paused: { reason: "Off", since: 1 } }),
      ]),
    ).toBeUndefined();
  });

  it("is none while the thread runs or is paused", () => {
    expect(
      threadQuestionOf(record({ label: "Approve?" }, { state: "working" })),
    ).toBeUndefined();
    expect(
      threadQuestionOf(
        record({ label: "Approve?" }, { paused: { reason: "Off", since: 1 } }),
      ),
    ).toBeUndefined();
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
