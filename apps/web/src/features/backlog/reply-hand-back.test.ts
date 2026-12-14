import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { BacklogImportCandidate, ProcessProfile } from "@ajour/shared";
import type { AjourEvent } from "@ajour/wide-events/catalog.ts";
import { createRecordingSink } from "@ajour/wide-events/sinks.ts";

/*
 * Reply and hand back (#1083), through the real workflow, store, write
 * queue and comment queue, against a fake local API. Only the toasts are
 * captured, so a test can let the Undo toast close or undo.
 */

const toasts = vi.hoisted(() => ({
  undo: [] as {
    title: string;
    description?: string;
    onUndo: () => void;
    onClose?: () => void;
  }[],
}));
vi.mock("@/components/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/toast")>()),
  showUndoToast: (toast: (typeof toasts.undo)[number]) =>
    void toasts.undo.push(toast),
  showErrorToast: vi.fn(),
}));

const storage = new Map<string, string>();

function installWindow() {
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
  });
}

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [
    { when: { labels: ["ready-for-human"] }, with: "you" },
    { when: { labels: ["ready-for-agent"] }, with: "agent" },
  ],
  withChanges: {
    you: { addLabels: ["ready-for-human"], assignee: "unchanged" },
    agent: {
      addLabels: ["ready-for-agent"],
      removeLabels: ["ready-for-human"],
      assignee: "unchanged",
    },
    nobody: { removeLabels: ["ready-for-human"], assignee: "unchanged" },
  },
  reasonMarker: "Needs you:",
};

function candidate(
  sourceId: string,
  extra: Partial<BacklogImportCandidate> = {},
): BacklogImportCandidate {
  return {
    id: `candidate-${sourceId}`,
    source: "github",
    connectionId: "gh",
    connectionLabel: "GitHub",
    tenantLabel: "acme",
    sourceId,
    externalId: `acme/site#${sourceId}`,
    title: `Issue ${sourceId}`,
    projectName: "acme/site",
    workItemType: "Issue",
    state: "Open",
    selected: true,
    pushedAt: 1,
    ...extra,
  };
}

/**
 * The local API, as far as a settle write and a comment go: it records
 * each in the order they came.
 */
function fakeApi({
  writesLabels = true,
  comments = true,
}: { writesLabels?: boolean; comments?: boolean } = {}) {
  const api = { sent: [] as unknown[] };
  const plugin = {
    id: "github",
    displayName: "GitHub",
    version: "0.30.0",
    apiVersion: 4,
    description: "GitHub issues.",
    iconSvg: "<svg />",
    entrypoint: "plugin.mjs",
    capabilities: {
      connector: {
        settle: true,
        labels: writesLabels ? { write: true } : {},
        ...(comments ? { comments: {} } : {}),
        processProfiles: [skills],
      },
    },
    connectionFields: [],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const route = new URL(input).pathname;
      if (route === "/api/plugins") {
        return Response.json({
          pluginsEnabled: true,
          plugins: [plugin],
          connectionGroups: [
            {
              plugin,
              enabled: true,
              connections: [
                {
                  id: "gh",
                  pluginId: "github",
                  label: "GitHub",
                  tenantLabel: "acme",
                  autoSync: true,
                  autoSyncIntervalMinutes: 15,
                  connectedAt: 1,
                  pendingImportCount: 0,
                  selectedImportCount: 0,
                  configSummary: {},
                  editableValues: {},
                },
              ],
            },
          ],
          totalPendingImportCount: 0,
          totalSelectedImportCount: 0,
        });
      }
      if (route.endsWith("/settle")) {
        api.sent.push({ settle: JSON.parse(String(init?.body)) });
        return Response.json({ state: "Open" });
      }
      if (route.endsWith("/postItemComment")) {
        const { body } = JSON.parse(String(init?.body)) as { body: string };
        api.sent.push({ comment: body });
        return Response.json({
          comment: {
            id: `c${api.sent.length}`,
            author: { id: "me", displayName: "Me" },
            body,
            createdAt: new Date().toISOString(),
          },
        });
      }
      return Response.json({ error: `No route ${route}` }, { status: 404 });
    }),
  );
  return api;
}

/** Ajour on the fake API, with a spec and an item under it with the user. */
async function load() {
  const sink = createRecordingSink<AjourEvent>();
  (await import("@/lib/wide-events")).replaceEventSink(sink);
  const { localStore } = await import("@/lib/local-store");
  const { getPluginsOverview } = await import("@/lib/app-api");
  const { replyAndHandBack, readReplyHandBack } =
    await import("@/features/backlog/reply-hand-back");
  const { watchSettleEnds } =
    await import("@/features/backlog/backlog-source-writes");
  const { getCommentDraft } = await import("@/lib/comment-drafts");
  await getPluginsOverview();
  localStore.importSyncedWorkItems([
    candidate("1"),
    candidate("2", {
      parentSourceId: "1",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    }),
  ]);
  localStore.setProcessSettings("gh", { profileIds: [skills.id] });
  const stopWatching = watchSettleEnds();
  const item = () =>
    localStore.snapshot().workItems.find((entry) => entry.sourceId === "2")!;
  /** Each settle event's backlog item fields, in order. */
  const settles = () =>
    sink.events
      .filter((event) => event.name === "backlog_item.settle")
      .map(
        (event) => (event as unknown as Record<string, unknown>).backlog_item,
      );
  return {
    settles,
    localStore,
    replyAndHandBack,
    readReplyHandBack,
    getCommentDraft,
    item,
    stopWatching,
  };
}

/** The Undo toast's window ends: its time passes and it closes. */
function closeUndoToast() {
  vi.setSystemTime(Date.now() + 8_000);
  toasts.undo.at(-1)!.onClose?.();
}

describe("Reply and hand back", () => {
  let stop: (() => void) | undefined;
  beforeAll(async () => {
    installWindow();
    fakeApi();
    await load()
      .then((loaded) => loaded.stopWatching())
      .catch(() => undefined);
    vi.unstubAllGlobals();
  }, 30_000);
  beforeEach(() => {
    storage.clear();
    toasts.undo.length = 0;
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-14T09:00:00Z"));
    installWindow();
  });
  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("hands the item back and posts the reply once the Undo toast closes", async () => {
    const api = fakeApi();
    const { replyAndHandBack, item, settles, stopWatching } = await load();
    stop = stopWatching;

    await replyAndHandBack(item(), "Use A4.");
    expect(item()).toMatchObject({
      status: "settled",
      labels: [{ name: "bug" }, { name: "ready-for-agent" }],
    });
    expect(settles()).toEqual([
      expect.objectContaining({
        behavior: "reply",
        hand_back: "written",
        again: false,
        subitems_included: false,
      }),
    ]);
    expect(toasts.undo.map(({ title }) => title)).toEqual([
      "Replied and handed back",
    ]);
    expect(api.sent).toEqual([]);

    closeUndoToast();
    await vi.waitFor(() =>
      expect(api.sent).toEqual([
        {
          settle: {
            sourceId: "2",
            addLabels: ["ready-for-agent"],
            removeLabels: ["ready-for-human"],
          },
        },
        { comment: "Use A4." },
      ]),
    );
  });

  it("writes the hand-back, not a settle rule's change, so a rule can't keep the item with the user", async () => {
    const api = fakeApi();
    const { replyAndHandBack, localStore, item, stopWatching } = await load();
    stop = stopWatching;
    // Closed reads as done: With would be nobody, and the hand-back refused.
    localStore.applySettleRule({
      source: "github",
      connectionId: "gh",
      sourceProjectName: "acme/site",
      state: { name: "Closed", done: true },
    });

    expect(replyAndHandBack(item(), "Use A4.")).toEqual({
      settled: true,
      commentQueued: true,
    });
    expect(toasts.undo).toEqual([
      expect.objectContaining({
        title: "Replied and handed back",
        description: undefined,
      }),
    ]);
    closeUndoToast();
    await vi.waitFor(() =>
      expect(api.sent).toEqual([
        {
          settle: {
            sourceId: "2",
            addLabels: ["ready-for-agent"],
            removeLabels: ["ready-for-human"],
          },
        },
        { comment: "Use A4." },
      ]),
    );
  });

  it("cancels the hand-back and the reply when the user undoes it, keeping the reply as a draft", async () => {
    const api = fakeApi();
    const { replyAndHandBack, item, getCommentDraft, stopWatching } =
      await load();
    stop = stopWatching;

    await replyAndHandBack(item(), "Use A4.");
    toasts.undo.at(-1)!.onUndo();
    closeUndoToast();

    expect(item()).toMatchObject({
      status: "active",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
    expect(item().pendingSourceWrite).toBeUndefined();
    expect(getCommentDraft(item()._id)).toBe("Use A4.");
    // Give a write that shouldn't go the time it would take.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.sent).toEqual([]);
  });

  describe("on an item already settled, as when the agent asks again", () => {
    /** The user settled it without the hand-back, and that write landed. */
    async function settledWithTheUser() {
      const loaded = await load();
      const { settleBacklogItemWithUndo } =
        await import("@/features/backlog/settle-dialog");
      await settleBacklogItemWithUndo(
        loaded.item(),
        {},
        undefined,
        "ask",
        false,
        false,
      );
      closeUndoToast();
      toasts.undo.length = 0;
      return loaded;
    }

    it("hands it back and settles it again, posting the reply after the Undo window", async () => {
      const api = fakeApi();
      const { replyAndHandBack, item, settles, stopWatching } =
        await settledWithTheUser();
      stop = stopWatching;
      const before = item().settleId;
      expect(item()).toMatchObject({
        status: "settled",
        labels: [{ name: "ready-for-human" }, { name: "bug" }],
      });

      expect(replyAndHandBack(item(), "Use A4.")).toEqual({
        settled: true,
        commentQueued: true,
      });
      expect(item()).toMatchObject({
        status: "settled",
        labels: [{ name: "bug" }, { name: "ready-for-agent" }],
      });
      expect(item().settleId).not.toBe(before);
      expect(settles().at(-1)).toMatchObject({
        behavior: "reply",
        hand_back: "written",
        again: true,
        settle_id: item().settleId,
      });
      expect(toasts.undo.map(({ title }) => title)).toEqual([
        "Replied and handed back",
      ]);

      closeUndoToast();
      await vi.waitFor(() =>
        expect(api.sent).toEqual([
          {
            settle: {
              sourceId: "2",
              addLabels: ["ready-for-agent"],
              removeLabels: ["ready-for-human"],
            },
          },
          { comment: "Use A4." },
        ]),
      );
    });

    it("leaves it settled as it was when the user undoes it, keeping the reply as a draft", async () => {
      const api = fakeApi();
      const { replyAndHandBack, item, getCommentDraft, stopWatching } =
        await settledWithTheUser();
      stop = stopWatching;
      const before = item();

      replyAndHandBack(item(), "Use A4.");
      toasts.undo.at(-1)!.onUndo();
      closeUndoToast();

      expect(item()).toMatchObject({
        status: "settled",
        settleId: before.settleId,
        labels: [{ name: "ready-for-human" }, { name: "bug" }],
      });
      expect(item().pendingSourceWrite).toBeUndefined();
      expect(getCommentDraft(item()._id)).toBe("Use A4.");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.sent).toEqual([]);
    });
  });

  it("says what it writes on an item with the user", async () => {
    fakeApi();
    const { readReplyHandBack, item, stopWatching } = await load();
    stop = stopWatching;

    expect(readReplyHandBack(item())).toMatchObject({
      kind: "ready",
      change: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
      },
      comments: { pluginId: "github", connectionId: "gh", sourceId: "2" },
    });
  });

  it("isn't offered on an item that isn't with the user", async () => {
    fakeApi();
    const { readReplyHandBack, replyAndHandBack, localStore, stopWatching } =
      await load();
    stop = stopWatching;
    const spec = localStore
      .snapshot()
      .workItems.find((entry) => entry.sourceId === "1")!;

    expect(readReplyHandBack(spec)).toBeUndefined();
    expect(replyAndHandBack(spec, "Use A4.")).toEqual({ settled: false });
    expect(toasts.undo).toEqual([]);
  });

  it.each([
    [
      "can't write labels",
      { writesLabels: false },
      "GitHub can't write labels.",
    ],
    [
      "doesn't post comments",
      { comments: false },
      "Its plugin doesn't post comments from Ajour.",
    ],
  ])(
    "says why it can't when the plugin %s, and changes nothing",
    async (_, plugin, reason) => {
      const api = fakeApi(plugin);
      const { readReplyHandBack, replyAndHandBack, item, stopWatching } =
        await load();
      stop = stopWatching;

      expect(readReplyHandBack(item())).toEqual({ kind: "refused", reason });
      expect(replyAndHandBack(item(), "Use A4.")).toEqual({ settled: false });
      expect(item()).toMatchObject({
        status: "active",
        labels: [{ name: "ready-for-human" }, { name: "bug" }],
      });
      expect(toasts.undo).toEqual([]);
      expect(api.sent).toEqual([]);
    },
  );
});
