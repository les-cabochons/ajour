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

/** A window whose events reach their listeners, as the store's do. */
function installWindow() {
  const events = new EventTarget();
  vi.stubGlobal("window", {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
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

/** How the fake API answers a post or a write. */
type Answer = "ok" | "fail" | "off";

/**
 * The local API, as far as a settle write and a comment go: it records
 * each the tracker took, in the order they landed. `post` and `write` say
 * how it answers; `heldWrite`, while set, holds the next write's answer.
 */
function fakeApi({
  writesLabels = true,
  comments = true,
  profile = skills,
}: {
  writesLabels?: boolean;
  comments?: boolean;
  profile?: ProcessProfile;
} = {}) {
  const api = {
    sent: [] as unknown[],
    post: "ok" as Answer,
    write: "ok" as Answer,
    heldWrite: undefined as Promise<void> | undefined,
  };
  const refuse = (answer: Answer) =>
    answer === "off"
      ? Response.json(
          {
            error: "Editing is off.",
            reason: "access_off",
            access: "editWorkItems",
          },
          { status: 403 },
        )
      : Response.json({ error: "The tracker is down." }, { status: 500 });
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
        processProfiles: [profile],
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
        const answer = api.write;
        if (api.heldWrite) await api.heldWrite;
        if (answer !== "ok") return refuse(answer);
        api.sent.push({ settle: JSON.parse(String(init?.body)) });
        return Response.json({ state: "Open" });
      }
      if (route.endsWith("/postItemComment")) {
        if (api.post !== "ok") return refuse(api.post);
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
async function load(labels = ["ready-for-human", "bug"]) {
  const sink = createRecordingSink<AjourEvent>();
  (await import("@/lib/wide-events")).replaceEventSink(sink);
  const { localStore } = await import("@/lib/local-store");
  const { getPluginsOverview } = await import("@/lib/app-api");
  const { replyAndHandBack, readReplyHandBack } =
    await import("@/features/backlog/reply-hand-back");
  const { watchSettleEnds } =
    await import("@/features/backlog/backlog-source-writes");
  const { getCommentDraft, setCommentDraft } =
    await import("@/lib/comment-drafts");
  const { settleCommentsOf } = await import("@/lib/settle-comments");
  const { heldCommentEdits, listHeldEdits } = await import("@/lib/held-edits");
  const { sendHeldEdit, discardHeldEdit } =
    await import("@/features/backlog/held-edit-review");
  await getPluginsOverview();
  localStore.importSyncedWorkItems([
    candidate("1"),
    candidate("2", {
      parentSourceId: "1",
      labels: labels.map((name) => ({ name })),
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
    /**
     * Reply and hand back as the Needs you section runs it: the reply is
     * typed into the item's draft, then sent from there.
     */
    replyAndHandBack: (
      workItem: Parameters<typeof replyAndHandBack>[0],
      reply: string,
    ) => {
      setCommentDraft(workItem._id, reply);
      return replyAndHandBack(workItem, reply);
    },
    readReplyHandBack,
    getCommentDraft,
    settleCommentsOf,
    heldCommentEdits,
    /** The held change of `kind`, as Sync review lists it. */
    held: (kind: "settle" | "comment") =>
      listHeldEdits(localStore.snapshot().workItems).find(
        (edit) => edit.kind === kind,
      )!,
    sendHeldEdit,
    discardHeldEdit,
    item,
    stopWatching,
  };
}

const replyThenHandBack = [
  { comment: "Use A4." },
  {
    settle: {
      sourceId: "2",
      addLabels: ["ready-for-agent"],
      removeLabels: ["ready-for-human"],
    },
  },
];

/** The Undo toast's window ends: its time passes and it closes. */
function closeUndoToast() {
  vi.setSystemTime(Date.now() + 8_000);
  toasts.undo.at(-1)!.onClose?.();
}

/**
 * Holds each comment post until the returned `land` is called, so a test
 * can change the item while its reply is on its way.
 */
function holdPosts() {
  const held = { land: undefined as (() => void) | undefined };
  const fetchMock = vi.mocked(globalThis.fetch);
  const answer = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (String(input).endsWith("/postItemComment")) {
      await new Promise<void>((resolve) => (held.land = resolve));
    }
    return answer(input, init);
  });
  return held;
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

  it("posts the reply, then hands the item back, once the Undo toast closes", async () => {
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
    await vi.waitFor(() => expect(api.sent).toEqual(replyThenHandBack));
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
    await vi.waitFor(() => expect(api.sent).toEqual(replyThenHandBack));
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
      await vi.waitFor(() => expect(api.sent).toEqual(replyThenHandBack));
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

  it("doesn't hand back an item the user unsettled while its reply was posted", async () => {
    const api = fakeApi();
    const { replyAndHandBack, localStore, item, stopWatching } = await load();
    stop = stopWatching;
    const posts = holdPosts();

    replyAndHandBack(item(), "Use A4.");
    closeUndoToast();
    await vi.waitFor(() => expect(posts.land).toBeDefined());
    localStore.unsettleWorkItem(item()._id);
    posts.land!();

    await vi.waitFor(() => expect(api.sent).toEqual([{ comment: "Use A4." }]));
    await vi.waitFor(() => expect(item().pendingSourceWrite).toBeUndefined());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.sent).toEqual([{ comment: "Use A4." }]);
    expect(item()).toMatchObject({
      status: "active",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
  });

  it("keeps a reply as the draft when editing turns out off after the user unsettled the item", async () => {
    const api = fakeApi();
    const {
      replyAndHandBack,
      localStore,
      item,
      getCommentDraft,
      heldCommentEdits,
      stopWatching,
    } = await load();
    stop = stopWatching;
    const posts = holdPosts();

    replyAndHandBack(item(), "Use A4.");
    closeUndoToast();
    await vi.waitFor(() => expect(posts.land).toBeDefined());
    localStore.unsettleWorkItem(item()._id);
    api.post = "off";
    posts.land!();

    await vi.waitFor(() => expect(getCommentDraft(item()._id)).toBe("Use A4."));
    expect(heldCommentEdits()).toEqual([]);
    expect(item().pendingSourceWrite).toBeUndefined();
    expect(item()).toMatchObject({
      status: "active",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
    expect(api.sent).toEqual([]);
  });

  it("can still undo a change made while the reply was posted, once it landed", async () => {
    const api = fakeApi();
    const { replyAndHandBack, localStore, item, stopWatching } = await load();
    stop = stopWatching;
    const posts = holdPosts();

    replyAndHandBack(item(), "Use A4.");
    closeUndoToast();
    await vi.waitFor(() => expect(posts.land).toBeDefined());
    const token = localStore.updateWorkItemWithUndo(
      item()._id,
      { priority: 1 },
      undefined,
      { writesToSource: true },
    );
    posts.land!();
    await vi.waitFor(() => expect(api.sent).toEqual([{ comment: "Use A4." }]));
    await vi.waitFor(() =>
      expect(item().pendingSourceWrite?.afterReply).toBeUndefined(),
    );

    expect(localStore.undo(token!)).toBe("restored");
    expect(item().pendingSourceWrite).toMatchObject({
      addLabels: ["ready-for-agent"],
    });
    expect(item().pendingSourceWrite?.priority).toBeUndefined();
    expect(item().pendingSourceWrite?.afterReply).toBeUndefined();
  });

  it("keeps the hand-back waiting while its reply is still being posted", async () => {
    const api = fakeApi();
    const { replyAndHandBack, item, stopWatching } = await load();
    stop = stopWatching;
    const { sendPendingSourceWrites } =
      await import("@/features/backlog/backlog-source-writes");
    const posts = holdPosts();

    replyAndHandBack(item(), "Use A4.");
    closeUndoToast();
    await vi.waitFor(() => expect(posts.land).toBeDefined());
    // Off the queue, not landed yet: a flush now finds it on its way.
    await sendPendingSourceWrites([item()._id]);
    expect(api.sent).toEqual([]);
    expect(item().pendingSourceWrite?.afterReply).toBeDefined();

    posts.land!();
    await vi.waitFor(() => expect(api.sent).toEqual(replyThenHandBack));
  });

  it("drops the hand-back of a reply that left every queue without posting, as after a quit", async () => {
    const api = fakeApi();
    const { replyAndHandBack, readReplyHandBack, item, stopWatching } =
      await load();
    stop = stopWatching;
    const { sendPendingSourceWrites } =
      await import("@/features/backlog/backlog-source-writes");
    const { settleCommentsOf, takeSettleComment } =
      await import("@/lib/settle-comments");

    replyAndHandBack(item(), "Use A4.");
    // Ajour quit while the reply was posted: it is in no queue now.
    takeSettleComment(settleCommentsOf(item()._id)[0]!.id);
    vi.setSystemTime(Date.now() + 8_000);
    await sendPendingSourceWrites();

    expect(item()).toMatchObject({
      status: "active",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
    expect(item().pendingSourceWrite).toBeUndefined();
    expect(readReplyHandBack(item())?.kind).toBe("ready");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.sent).toEqual([]);
  });

  it("keeps the reply as the draft when another window wrote first and the settle is refused", async () => {
    fakeApi();
    const { replyAndHandBack, item, getCommentDraft, settleCommentsOf } =
      await load().then((loaded) => ((stop = loaded.stopWatching), loaded));
    const key = "ajour.local-state.v2";
    const stored = JSON.parse(storage.get(key)!);
    storage.set(key, JSON.stringify({ ...stored, revision: "other-window" }));
    storage.set("ajour.local-state.revision", "other-window");

    expect(() => replyAndHandBack(item(), "Use A4.")).toThrow();

    expect(getCommentDraft(item()._id)).toBe("Use A4.");
    expect(item().status).toBe("active");
    expect(settleCommentsOf(item()._id)).toEqual([]);
  });

  it("keeps the reply as the draft and the item with the user when the reply can't be posted", async () => {
    const api = fakeApi();
    api.post = "fail";
    const { replyAndHandBack, readReplyHandBack, item, getCommentDraft } =
      await load().then((loaded) => ((stop = loaded.stopWatching), loaded));

    replyAndHandBack(item(), "Use A4.");
    closeUndoToast();

    await vi.waitFor(() => expect(getCommentDraft(item()._id)).toBe("Use A4."));
    expect(item()).toMatchObject({
      status: "active",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
    expect(item().pendingSourceWrite).toBeUndefined();
    expect(readReplyHandBack(item())?.kind).toBe("ready");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.sent).toEqual([]);
  });

  it("puts back the settle the item had when the hand-back fails after the reply", async () => {
    const api = fakeApi();
    api.write = "fail";
    const loaded = await load();
    stop = loaded.stopWatching;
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
    const before = loaded.item();

    loaded.replyAndHandBack(loaded.item(), "Use A4.");
    closeUndoToast();

    await vi.waitFor(() =>
      expect(loaded.item().pendingSourceWrite).toBeUndefined(),
    );
    expect(api.sent).toEqual([{ comment: "Use A4." }]);
    expect(loaded.item()).toMatchObject({
      status: "settled",
      settleId: before.settleId,
      settledAt: before.settledAt,
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
  });

  describe("while editing work items is off", () => {
    async function heldReply() {
      const api = fakeApi();
      api.post = "off";
      const loaded = await load();
      stop = loaded.stopWatching;
      loaded.replyAndHandBack(loaded.item(), "Use A4.");
      closeUndoToast();
      await vi.waitFor(() =>
        expect(loaded.heldCommentEdits()).toEqual([
          expect.objectContaining({ kind: "comment", body: "Use A4." }),
        ]),
      );
      return { api, ...loaded };
    }

    it("holds the reply and the hand-back together, and sends the reply first once the hand-back is approved", async () => {
      const { api, item, held, sendHeldEdit, heldCommentEdits } =
        await heldReply();
      expect(item().pendingSourceWrite?.heldAt).toBeDefined();
      expect(item().status).toBe("settled");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.sent).toEqual([]);

      api.post = "ok";
      await sendHeldEdit(held("settle"));
      await vi.waitFor(() => expect(api.sent).toEqual(replyThenHandBack));
      expect(heldCommentEdits()).toEqual([]);
      expect(item().pendingSourceWrite).toBeUndefined();
    });

    it("leaves the hand-back held when only the reply is sent", async () => {
      const { api, item, held, sendHeldEdit } = await heldReply();
      api.post = "ok";
      await sendHeldEdit(held("comment"));
      expect(api.sent).toEqual([{ comment: "Use A4." }]);
      expect(item().pendingSourceWrite).toMatchObject({
        addLabels: ["ready-for-agent"],
      });
      expect(item().pendingSourceWrite?.heldAt).toBeDefined();
      expect(item().pendingSourceWrite?.afterReply).toBeUndefined();
    });

    it("drops the hand-back left held once the user unsettles the item after sending only the reply", async () => {
      const { api, item, localStore, held, sendHeldEdit } = await heldReply();
      api.post = "ok";
      await sendHeldEdit(held("comment"));
      const settle = held("settle");

      localStore.unsettleWorkItem(item()._id);
      expect(item().pendingSourceWrite).toBeUndefined();
      expect(item()).toMatchObject({
        status: "active",
        labels: [{ name: "ready-for-human" }, { name: "bug" }],
      });

      // A Sync review still showing the hand-back sends nothing more.
      await sendHeldEdit(settle);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.sent).toEqual([{ comment: "Use A4." }]);
    });

    it("keeps the held reply as the draft and drops its hand-back when the user unsettles the item", async () => {
      const {
        api,
        item,
        localStore,
        held,
        sendHeldEdit,
        heldCommentEdits,
        getCommentDraft,
      } = await heldReply();
      const settle = held("settle");
      expect(held("comment")).toMatchObject({ settleId: item().settleId });

      localStore.unsettleWorkItem(item()._id);
      expect(heldCommentEdits()).toEqual([]);
      expect(getCommentDraft(item()._id)).toBe("Use A4.");
      expect(item()).toMatchObject({
        status: "active",
        labels: [{ name: "ready-for-human" }, { name: "bug" }],
      });
      expect(item().pendingSourceWrite).toBeUndefined();

      // A Sync review still showing the settle sends nothing.
      api.post = "ok";
      await sendHeldEdit(settle);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.sent).toEqual([]);
    });

    it("leaves the approved hand-back held when a newer change joins it while the reply posts", async () => {
      const { api, item, localStore, held, sendHeldEdit } = await heldReply();
      api.post = "ok";
      // The reply's post answers only once the priority changed.
      const posts = holdPosts();

      const sent = sendHeldEdit(held("settle"));
      await vi.waitFor(() => expect(posts.land).toBeDefined());
      localStore.updateWorkItemWithUndo(
        item()._id,
        { priority: 1 },
        undefined,
        {
          writesToSource: true,
        },
      );
      posts.land!();
      await sent;

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.sent).toEqual([{ comment: "Use A4." }]);
      expect(item().pendingSourceWrite).toMatchObject({
        priority: 1,
        addLabels: ["ready-for-agent"],
      });
      expect(item().pendingSourceWrite?.heldAt).toBeDefined();
    });

    it("drops the hand-back with the reply the user discards", async () => {
      const { api, item, held, discardHeldEdit, heldCommentEdits } =
        await heldReply();
      discardHeldEdit(held("comment"));
      expect(heldCommentEdits()).toEqual([]);
      expect(item()).toMatchObject({
        status: "active",
        labels: [{ name: "ready-for-human" }, { name: "bug" }],
      });
      expect(item().pendingSourceWrite).toBeUndefined();
      expect(api.sent).toEqual([]);
    });
  });

  it("can still be undone after a late answer holds the write it joined", async () => {
    const api = fakeApi();
    let answer!: () => void;
    api.write = "off";
    api.heldWrite = new Promise((resolve) => (answer = resolve));
    const {
      replyAndHandBack,
      localStore,
      item,
      getCommentDraft,
      stopWatching,
    } = await load();
    stop = stopWatching;
    const { sendPendingSourceWrites } =
      await import("@/features/backlog/backlog-source-writes");
    // An agent's change goes at once, and its answer is slow.
    const bot = { id: "bot", displayName: "Bot" };
    localStore.writeWorkItemToSource(item()._id, { assignee: bot });
    localStore.writeSourceAtOnce(null, [item()._id]);
    const earlier = sendPendingSourceWrites([item()._id]);

    replyAndHandBack(item(), "Use A4.");
    answer();
    await earlier;
    await vi.waitFor(() =>
      expect(item().pendingSourceWrite?.heldAt).toBeDefined(),
    );

    toasts.undo.at(-1)!.onUndo();
    expect(item()).toMatchObject({
      status: "active",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
    // The earlier change stays held for Sync review.
    expect(item().pendingSourceWrite).toMatchObject({ assignee: bot });
    expect(item().pendingSourceWrite?.heldAt).toBeDefined();
    expect(item().pendingSourceWrite?.addLabels).toBeUndefined();
    await vi.waitFor(() => expect(getCommentDraft(item()._id)).toBe("Use A4."));
  });

  describe("on an item settled with a comment, its Undo window still open", () => {
    async function settledWithComment(comment: string) {
      const api = fakeApi();
      const loaded = await load();
      stop = loaded.stopWatching;
      const { settleBacklogItemWithUndo } =
        await import("@/features/backlog/settle-dialog");
      await settleBacklogItemWithUndo(
        loaded.item(),
        {},
        comment,
        "ask",
        false,
        false,
      );
      return { api, earlierToast: toasts.undo.at(-1)!, ...loaded };
    }

    it("queues the earlier comment again, ready, when Undo puts that settle back", async () => {
      const { api, earlierToast, ...loaded } = await settledWithComment(
        "Waiting on the client.",
      );

      loaded.replyAndHandBack(loaded.item(), "Use A4.");
      // Reply's toast closes the earlier one, as the app's toasts do.
      vi.setSystemTime(Date.now() + 1_000);
      earlierToast.onClose?.();
      // The earlier settle ended, so its comment waits as the draft.
      await vi.waitFor(() =>
        expect(loaded.settleCommentsOf(loaded.item()._id)).toEqual([
          expect.objectContaining({ body: "Use A4." }),
        ]),
      );
      expect(loaded.getCommentDraft(loaded.item()._id)).toBe(
        "Waiting on the client.",
      );

      toasts.undo.at(-1)!.onUndo();
      expect(loaded.getCommentDraft(loaded.item()._id)).toBe("Use A4.");
      // Its window closed while it was the draft: it goes now.
      await vi.waitFor(() =>
        expect(api.sent).toEqual([{ comment: "Waiting on the client." }]),
      );
      expect(loaded.settleCommentsOf(loaded.item()._id)).toEqual([]);
    });

    it("leaves the earlier comment in the draft once the user edited it", async () => {
      const { api, earlierToast, ...loaded } =
        await settledWithComment("Approved.");
      const { setCommentDraft } = await import("@/lib/comment-drafts");

      loaded.replyAndHandBack(loaded.item(), "Use A4.");
      earlierToast.onClose?.();
      await vi.waitFor(() =>
        expect(loaded.getCommentDraft(loaded.item()._id)).toBe("Approved."),
      );
      setCommentDraft(loaded.item()._id, "Not Approved. Please wait.");

      toasts.undo.at(-1)!.onUndo();
      expect(loaded.getCommentDraft(loaded.item()._id)).toBe(
        "Not Approved. Please wait.\n\nUse A4.",
      );
      expect(loaded.settleCommentsOf(loaded.item()._id)).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(api.sent).toEqual([]);
    });
  });

  it("reads labels without case, so the item leaves Needs you at once", async () => {
    const api = fakeApi();
    const { replyAndHandBack, readReplyHandBack, item, stopWatching } =
      await load(["Ready-For-Human", "bug"]);
    stop = stopWatching;

    expect(readReplyHandBack(item())?.kind).toBe("ready");
    replyAndHandBack(item(), "Use A4.");
    expect(item().labels).toEqual([
      { name: "bug" },
      { name: "ready-for-agent" },
    ]);
    expect(readReplyHandBack(item())).toBeUndefined();
    closeUndoToast();
    await vi.waitFor(() => expect(api.sent).toEqual(replyThenHandBack));
  });

  it("sends the user to the thread while a handoff waits on them", async () => {
    fakeApi();
    const { readReplyHandBack, replyAndHandBack, item, stopWatching } =
      await load();
    stop = stopWatching;
    const { setHandoffs } = await import("@/lib/handoffs");
    setHandoffs([
      {
        id: "handoff-1",
        workItemId: item()._id,
        state: "needs-you",
        paused: false,
      } as never,
    ]);

    expect(readReplyHandBack(item())).toEqual({ kind: "thread" });
    expect(replyAndHandBack(item(), "Use A4.")).toEqual({ settled: false });
    expect(toasts.undo).toEqual([]);
  });

  it("says why when the profile doesn't say how to put an item with an agent", async () => {
    const { withChanges: _none, ...rest } = skills;
    fakeApi({ profile: rest });
    const { readReplyHandBack, replyAndHandBack, item, stopWatching } =
      await load();
    stop = stopWatching;

    expect(readReplyHandBack(item())).toEqual({
      kind: "refused",
      reason:
        "Matt Pocock skills doesn't say how to put an item with an agent.",
    });
    expect(replyAndHandBack(item(), "Use A4.")).toEqual({ settled: false });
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
