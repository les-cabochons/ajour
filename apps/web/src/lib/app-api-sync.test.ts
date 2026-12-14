import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BacklogImportCandidate, BacklogSyncResult } from "@ajour/shared";
import type { AjourEvent } from "@ajour/wide-events/catalog.ts";
import { createRecordingSink } from "@ajour/wide-events/sinks.ts";

/**
 * Comment returns through `syncBacklogConnection` itself, with sync answers
 * that arrive late and out of order.
 */

function installWindow() {
  const values = new Map<string, string>();
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    },
  });
}

const candidate: BacklogImportCandidate = {
  id: "candidate-1",
  source: "azure_devops",
  connectionId: "c1",
  connectionLabel: "Work",
  tenantLabel: "Contoso",
  sourceId: "s1",
  externalId: "1",
  title: "Synced",
  workItemType: "Task",
  state: "Active",
  selected: true,
  pushedAt: 1,
};

const me = { id: "me", displayName: "Alex" };

function answer(
  comment: { author: string; at: string },
  extra: Partial<BacklogSyncResult> = {},
): BacklogSyncResult {
  return {
    connection: {
      id: "c1",
      pluginId: "azure_devops",
      label: "Work",
      tenantLabel: "Contoso",
      autoSync: true,
      autoSyncIntervalMinutes: 15,
      connectedAt: 1,
      pendingImportCount: 0,
      selectedImportCount: 0,
      configSummary: {},
      editableValues: {},
    },
    mode: "review",
    items: [],
    stagedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    workItemUpdates: [],
    doneItems: [],
    sourceItems: [],
    contextSourceIds: [],
    heldEstimates: [],
    viewer: me,
    commentFacts: [
      {
        localWorkItemId: "item",
        comments: [
          {
            id: comment.author,
            author: { id: comment.author, displayName: comment.author },
            createdAt: comment.at,
          },
        ],
      },
    ],
    ...extra,
  };
}

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function setup() {
  const { localStore } = await import("@/lib/local-store");
  const { syncBacklogConnection } = await import("@/lib/app-api");
  localStore.importSyncedWorkItems([candidate]);
  const itemId = localStore.snapshot().workItems[0]!._id;
  vi.setSystemTime(Date.parse("2026-10-18T10:00:00Z"));
  localStore.settleWorkItem(itemId);
  const item = () =>
    localStore
      .snapshot()
      .workItems.find((workItem) => workItem._id === itemId)!;
  // The answers name the item by its local id.
  const facts = (result: BacklogSyncResult): BacklogSyncResult => ({
    ...result,
    commentFacts: result.commentFacts.map((entry) => ({
      ...entry,
      localWorkItemId: itemId,
    })),
  });
  return { localStore, syncBacklogConnection, item, itemId, facts };
}

describe("comment returns through a sync", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    installWindow();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the name a newer answer gave when an older one lands after it", async () => {
    const { syncBacklogConnection, item, facts } = await setup();
    const older = deferred();
    const newer = deferred();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(older.promise)
        .mockReturnValueOnce(newer.promise),
    );

    const first = syncBacklogConnection("azure_devops", "c1");
    const second = syncBacklogConnection("azure_devops", "c1");
    newer.resolve(
      Response.json(
        facts(answer({ author: "Ana", at: "2026-10-18T10:30:00Z" })),
      ),
    );
    await second;
    older.resolve(
      Response.json(
        facts(answer({ author: "Bob", at: "2026-10-18T10:10:00Z" })),
      ),
    );
    await first;

    expect(item()).toMatchObject({
      status: "active",
      returnedByComment: { author: "Ana" },
    });
  });

  it("leaves an item settled again during the request", async () => {
    const { localStore, syncBacklogConnection, item, itemId, facts } =
      await setup();
    const pending = deferred();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(pending.promise));

    const sync = syncBacklogConnection("azure_devops", "c1");
    localStore.unsettleWorkItem(itemId);
    vi.setSystemTime(Date.parse("2026-10-18T11:00:00Z"));
    localStore.settleWorkItem(itemId);
    pending.resolve(
      Response.json(
        facts(answer({ author: "Ana", at: "2026-10-18T10:30:00Z" })),
      ),
    );
    await sync;

    expect(item()).toMatchObject({ status: "settled" });
    expect(item().returnedByComment).toBeUndefined();
  });

  it("archives an item the answer reports done, comment or not", async () => {
    const { syncBacklogConnection, item, facts } = await setup();
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        Response.json(
          facts(
            answer(
              { author: "Ana", at: "2026-10-18T10:30:00Z" },
              {
                doneItems: [
                  {
                    source: "azure_devops",
                    connectionId: "c1",
                    sourceId: "s1",
                    state: "Done",
                  },
                ],
              },
            ),
          ),
        ),
      ),
    );

    await syncBacklogConnection("azure_devops", "c1");

    expect(item()).toMatchObject({ status: "archived" });
    expect(item().returnedByComment).toBeUndefined();
  });
});

describe("a sync answer older than a write the source took", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    installWindow();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps an agent's title the source took while the sync ran", async () => {
    const { localStore } = await import("@/lib/local-store");
    const { syncBacklogConnection } = await import("@/lib/app-api");
    vi.setSystemTime(Date.parse("2026-10-18T10:00:00Z"));
    localStore.importSyncedWorkItems([candidate]);
    const itemId = localStore.snapshot().workItems[0]!._id;
    const pending = deferred();
    const fetch = vi.fn().mockReturnValueOnce(pending.promise);
    vi.stubGlobal("fetch", fetch);

    // The sync reads the item as "Synced"; then the rename lands.
    const sync = syncBacklogConnection("azure_devops", "c1");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    vi.setSystemTime(Date.parse("2026-10-18T10:00:05Z"));
    localStore.saveWorkItemEdits(
      itemId,
      { title: "Agent title" },
      { writesToSource: true, writesTitleToSource: true },
    );
    localStore.completeSourceWrite(itemId);
    pending.resolve(
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T09:00:00Z" },
          { mode: "backlog", items: [candidate], commentFacts: [] },
        ),
      ),
    );
    await sync;

    expect(
      localStore.snapshot().workItems.find((item) => item._id === itemId),
    ).toMatchObject({ title: "Agent title" });
  });

  it("keeps it when the clock went back while the sync ran", async () => {
    const { localStore } = await import("@/lib/local-store");
    const { syncBacklogConnection } = await import("@/lib/app-api");
    vi.setSystemTime(Date.parse("2026-10-18T10:00:00Z"));
    localStore.importSyncedWorkItems([candidate]);
    const itemId = localStore.snapshot().workItems[0]!._id;
    const pending = deferred();
    const fetch = vi.fn().mockReturnValueOnce(pending.promise);
    vi.stubGlobal("fetch", fetch);

    const sync = syncBacklogConnection("azure_devops", "c1");
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    // The computer's clock is set back a minute before the rename lands.
    vi.setSystemTime(Date.parse("2026-10-18T09:59:00Z"));
    localStore.saveWorkItemEdits(
      itemId,
      { title: "Agent title" },
      { writesToSource: true, writesTitleToSource: true },
    );
    localStore.completeSourceWrite(itemId);
    pending.resolve(
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T09:00:00Z" },
          { mode: "backlog", items: [candidate], commentFacts: [] },
        ),
      ),
    );
    await sync;

    expect(
      localStore.snapshot().workItems.find((item) => item._id === itemId),
    ).toMatchObject({ title: "Agent title" });
  });

  it("keeps a done parent settled through a full automatic sync while what its settle carried took a newer write, and archives both on the next", async () => {
    const { localStore } = await import("@/lib/local-store");
    const { syncBacklogConnection } = await import("@/lib/app-api");
    vi.setSystemTime(Date.parse("2026-10-18T10:00:00Z"));
    const child: BacklogImportCandidate = {
      ...candidate,
      id: "candidate-2",
      sourceId: "s2",
      externalId: "2",
      title: "Child",
      parentSourceId: "s1",
    };
    localStore.importSyncedWorkItems([candidate, child]);
    const idOf = (sourceId: string) =>
      localStore
        .snapshot()
        .workItems.find((item) => item.sourceId === sourceId)!._id;
    const parentId = idOf("s1");
    const childId = idOf("s2");
    localStore.settleWorkItem(parentId, undefined, { includeSubitems: true });
    const statuses = () =>
      [parentId, childId].map(
        (id) =>
          localStore.snapshot().workItems.find((item) => item._id === id)
            ?.status,
      );
    expect(statuses()).toEqual(["settled", "settled"]);
    // The tracker reports the parent done; it left the open set.
    const parentDone = () =>
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T09:00:00Z" },
          {
            mode: "backlog",
            items: [child],
            commentFacts: [],
            doneItems: [
              {
                source: "azure_devops",
                connectionId: "c1",
                sourceId: "s1",
                state: "Done",
              },
            ],
          },
        ),
      );
    const pending = deferred();
    const fetch = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(parentDone());
    vi.stubGlobal("fetch", fetch);

    // A full automatic sync asks; then the carried child's rename lands.
    const sync = syncBacklogConnection("azure_devops", "c1", {
      trigger: "auto",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    localStore.saveWorkItemEdits(
      childId,
      { title: "Agent title" },
      { writesToSource: true, writesTitleToSource: true },
    );
    localStore.completeSourceWrite(childId);
    pending.resolve(parentDone());
    await sync;

    expect(statuses()).toEqual(["settled", "settled"]);

    // The next sync asked after the rename: it follows the tracker again.
    await syncBacklogConnection("azure_devops", "c1", { trigger: "auto" });

    expect(statuses()).toEqual(["archived", "archived"]);
  });

  it("remembers how many writes the source took across a reload", async () => {
    const first = await import("@/lib/local-store");
    vi.setSystemTime(Date.parse("2026-10-18T10:00:00Z"));
    first.localStore.importSyncedWorkItems([candidate]);
    const itemId = first.localStore.snapshot().workItems[0]!._id;
    first.localStore.saveWorkItemEdits(
      itemId,
      { title: "Agent title" },
      { writesToSource: true, writesTitleToSource: true },
    );
    first.localStore.completeSourceWrite(itemId);

    // Ajour reloads; the count of writes the source took comes back with it.
    vi.resetModules();
    const { localStore } = await import("@/lib/local-store");
    expect(localStore.snapshot().sourceWriteGeneration).toBe(1);
  });
});

describe("description conflicts a sync or a review import finds", () => {
  beforeEach(() => {
    vi.resetModules();
    installWindow();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function conflictedSetup() {
    const { localStore } = await import("@/lib/local-store");
    const api = await import("@/lib/app-api");
    const { subscribeDescriptionConflicts } =
      await import("@/lib/sync-conflict-events");
    localStore.importSyncedWorkItems([
      { ...candidate, description: { text: "Original" } },
    ]);
    const itemId = localStore.snapshot().workItems[0]!._id;
    localStore.updateWorkItemWithUndo(itemId, { description: "Mine" });
    const announced: string[][] = [];
    subscribeDescriptionConflicts((items) =>
      announced.push(items.map((item) => item._id)),
    );
    return { api, itemId, announced };
  }

  it("announces an item a sync puts in conflict, once", async () => {
    const { api, itemId, announced } = await conflictedSetup();
    const theirs = {
      ...answer({ author: "me", at: "2026-10-18T10:00:00Z" }),
      mode: "backlog" as const,
      items: [{ ...candidate, description: { text: "Theirs" } }],
      commentFacts: [],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(theirs)),
    );

    await api.syncBacklogConnection("azure_devops", "c1");
    await api.syncBacklogConnection("azure_devops", "c1");

    expect(announced).toEqual([[itemId]]);
  });

  it("announces an item a review import puts in conflict", async () => {
    const { api, itemId, announced } = await conflictedSetup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          items: [{ ...candidate, description: { text: "Theirs" } }],
          committedCount: 1,
        }),
      ),
    );

    await api.commitSelectedBacklogImportsToLocalStore();

    expect(announced).toEqual([[itemId]]);
  });
});

describe("a backlog sync's event", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    installWindow();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function recorded() {
    const sink = createRecordingSink<AjourEvent>();
    (await import("@/lib/wide-events")).replaceEventSink(sink);
    return sink.events;
  }

  it("is one backlog.sync job, with the answer's counts and the store commands that applied it", async () => {
    const events = await recorded();
    const { syncBacklogConnection, facts } = await setup();
    events.length = 0;
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          Response.json(
            facts(answer({ author: "Ana", at: "2026-10-18T10:30:00Z" })),
          ),
        ),
    );

    await syncBacklogConnection("azure_devops", "c1", { trigger: "auto" });

    expect(events).toEqual([
      expect.objectContaining({
        name: "backlog.sync",
        kind: "job",
        trigger: "schedule",
        outcome: "ok",
        plugin: { id: "azure_devops" },
        connection: { id: "c1" },
        backlog_sync: {
          trigger: "auto",
          items_sent: 1,
          mode: "review",
          staged_count: 0,
          updated_count: 0,
          skipped_count: 0,
          done_count: 0,
          work_item_update_count: 0,
          comment_fact_count: 1,
          imported_count: 0,
        },
        steps: expect.arrayContaining(["backlog_item.return"]),
        counts: expect.objectContaining({ api_call_count: 1 }),
      }),
    ]);
    expect(JSON.stringify(events)).not.toMatch(/Ana|Synced/);
  });

  it("is one failed job when the local API refuses it", async () => {
    const events = await recorded();
    const { syncBacklogConnection } = await setup();
    events.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({ error: "Connection not found." }, { status: 404 }),
      ),
    );

    await expect(syncBacklogConnection("azure_devops", "c1")).rejects.toThrow();

    expect(events).toEqual([
      expect.objectContaining({
        name: "backlog.sync",
        trigger: "user",
        outcome: "error",
        backlog_sync: { trigger: "manual", items_sent: 1 },
        counts: expect.objectContaining({
          api_call_count: 1,
          api_failed_call_count: 1,
        }),
      }),
    ]);
  });

  it("names its item on the backlog.sync job when the sync is scoped to one", async () => {
    const events = await recorded();
    const { syncBacklogConnection, itemId } = await setup();
    events.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          answer(
            { author: "Ana", at: "2026-10-18T10:30:00Z" },
            { commentFacts: [] },
          ),
        ),
      ),
    );

    await syncBacklogConnection("azure_devops", "c1", {
      trigger: "source_write",
      refresh: true,
      sourceId: "s1",
    });

    expect(events).toEqual([
      expect.objectContaining({
        name: "backlog.sync",
        trigger: "system",
        outcome: "ok",
        backlog_item: { id: itemId },
        backlog_sync: expect.objectContaining({
          trigger: "source_write",
          items_sent: 1,
        }),
      }),
    ]);
  });
});

describe("backlog refresh status", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    installWindow();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("publishes automatic sync progress and keeps the last success after a failed retry", async () => {
    const { syncBacklogConnection, facts } = await setup();
    const { getBacklogSyncSnapshot } =
      await import("@/lib/backlog-sync-status");
    const pending = deferred();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(pending.promise));
    const run = syncBacklogConnection("azure_devops", "c1", {
      trigger: "auto",
    });
    expect(getBacklogSyncSnapshot()[0]).toMatchObject({
      running: 1,
      trigger: "auto",
    });
    pending.resolve(
      Response.json(
        facts(answer({ author: "Ana", at: "2026-10-18T10:30:00Z" })),
      ),
    );
    await run;
    const lastSuccessAt = Date.now();
    expect(getBacklogSyncSnapshot()[0]).toMatchObject({
      running: 0,
      lastSuccessAt,
    });
    vi.setSystemTime(lastSuccessAt + 60_000);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "Offline" }, { status: 502 })),
    );
    await expect(
      syncBacklogConnection("azure_devops", "c1", { trigger: "auto" }),
    ).rejects.toThrow("Offline");
    expect(getBacklogSyncSnapshot()[0]).toMatchObject({
      running: 0,
      lastSuccessAt,
      failedAt: Date.now(),
    });
  });

  it("refreshes named items in one sync, never archives another, and keeps the connection's own status (#1087)", async () => {
    const { localStore, syncBacklogConnection } = await setup();
    const { getBacklogSyncSnapshot } =
      await import("@/lib/backlog-sync-status");
    localStore.importSyncedWorkItems([
      { ...candidate, id: "candidate-2", sourceId: "s2", title: "Tree item" },
      { ...candidate, id: "candidate-3", sourceId: "s3", title: "Elsewhere" },
    ]);
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T10:30:00Z" },
          {
            mode: "backlog",
            items: [
              {
                ...candidate,
                id: "candidate-2",
                sourceId: "s2",
                title: "Closed by an agent? No: renamed",
                pushedAt: Date.now(),
              },
            ],
            commentFacts: [],
          },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetch);

    await syncBacklogConnection("azure_devops", "c1", {
      refresh: true,
      sourceIds: ["s1", "s2"],
    });

    const request = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    expect(request).toMatchObject({ refresh: true, sourceIds: ["s1", "s2"] });
    expect(
      request.workItems
        .map((item: { sourceId: string }) => item.sourceId)
        .sort(),
    ).toEqual(["s1", "s2"]);
    const byId = (sourceId: string) =>
      localStore.snapshot().workItems.find((i) => i.sourceId === sourceId);
    expect(byId("s2")?.title).toBe("Closed by an agent? No: renamed");
    // s1 was named but not returned, and s3 wasn't named: both stay.
    expect(byId("s1")?.status).toBe("settled");
    expect(byId("s3")).toMatchObject({ title: "Elsewhere", status: "active" });
    // It isn't a sync of the whole connection, so its status stays apart.
    expect(
      getBacklogSyncSnapshot().filter(
        (s) => s.sourceId === undefined && !s.sourceIds,
      ),
    ).toEqual([]);
    expect(getBacklogSyncSnapshot()).toEqual([
      expect.objectContaining({ sourceIds: ["s1", "s2"], running: 0 }),
    ]);
  });

  it("refreshes only the requested item and never archives another item missing from the answer", async () => {
    const { localStore, syncBacklogConnection, itemId } = await setup();
    localStore.importSyncedWorkItems([
      {
        ...candidate,
        id: "candidate-2",
        sourceId: "s2",
        title: "Leave this alone",
      },
    ]);
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T10:30:00Z" },
          {
            mode: "backlog",
            items: [
              {
                ...candidate,
                title: "Updated from Azure",
                pushedAt: Date.now(),
              },
            ],
            commentFacts: [],
          },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetch);
    await syncBacklogConnection("azure_devops", "c1", {
      refresh: true,
      sourceId: "s1",
    });
    const request = JSON.parse(fetch.mock.calls[0]![1]!.body as string);
    expect(request).toMatchObject({
      refresh: true,
      sourceId: "s1",
      workItems: [{ localWorkItemId: itemId }],
    });
    expect(request.workItems).toHaveLength(1);
    expect(
      localStore.snapshot().workItems.find((i) => i.sourceId === "s1")?.title,
    ).toBe("Updated from Azure");
    expect(
      localStore.snapshot().workItems.find((i) => i.sourceId === "s2"),
    ).toMatchObject({
      title: "Leave this alone",
      status: "active",
      sourceSyncedAt: 1,
    });
    vi.resetModules();
    const reloaded = (await import("@/lib/local-store")).localStore.snapshot();
    expect(
      reloaded.workItems.find((i) => i.sourceId === "s1")?.sourceSyncedAt,
    ).toBe(Date.now());
  });
  it("drops a check's answer that lands after the answer of a full sync started after it (#1073)", async () => {
    const { localStore, syncBacklogConnection } = await setup();
    const { getSourceItems } = await import("@/lib/source-items");
    const check = deferred();
    const full = deferred();
    const fetch = vi.fn((_url: string, init?: RequestInit) =>
      JSON.parse(init!.body as string).changedSince
        ? check.promise
        : full.promise,
    );
    vi.stubGlobal("fetch", fetch);
    const sourceItem = {
      source: "azure_devops",
      connectionId: "c1",
      sourceId: "s1",
      externalId: "1",
      title: "Synced",
      workItemType: "Task",
    };

    const checking = syncBacklogConnection("azure_devops", "c1", {
      trigger: "auto",
      changedSince: true,
    });
    // Settings' Sync now: a full sync that finds s1 gone from the source.
    const syncing = syncBacklogConnection("azure_devops", "c1", {
      trigger: "auto",
    });
    // Both requests are out before either answers.
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    full.resolve(
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T10:30:00Z" },
          { mode: "backlog", items: [], sourceItems: [], commentFacts: [] },
        ),
      ),
    );
    await syncing;
    const afterFull = localStore
      .snapshot()
      .workItems.find((i) => i.sourceId === "s1");
    check.resolve(
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T10:30:00Z" },
          {
            mode: "backlog",
            items: [{ ...candidate, title: "Read before it left" }],
            sourceItems: [sourceItem],
            commentFacts: [],
          },
        ),
      ),
    );
    await checking;

    expect(afterFull?.status).not.toBe("active");
    expect(
      localStore.snapshot().workItems.find((i) => i.sourceId === "s1"),
    ).toEqual(afterFull);
    expect(getSourceItems().some((i) => i.sourceId === "s1")).toBe(false);
  });

  it("never archives the items a changed-since check leaves out of its answer (#1073)", async () => {
    const { localStore, syncBacklogConnection } = await setup();
    localStore.importSyncedWorkItems([
      { ...candidate, id: "candidate-2", sourceId: "s2", title: "Unchanged" },
    ]);
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T10:30:00Z" },
          {
            mode: "backlog",
            items: [
              { ...candidate, title: "Changed in Azure", pushedAt: Date.now() },
            ],
            commentFacts: [],
          },
        ),
      ),
    );
    vi.stubGlobal("fetch", fetch);

    await syncBacklogConnection("azure_devops", "c1", {
      trigger: "auto",
      changedSince: true,
    });

    expect(JSON.parse(fetch.mock.calls[0]![1]!.body as string)).toMatchObject({
      trigger: "auto",
      changedSince: true,
    });
    expect(
      localStore.snapshot().workItems.find((i) => i.sourceId === "s1")?.title,
    ).toBe("Changed in Azure");
    expect(
      localStore.snapshot().workItems.find((i) => i.sourceId === "s2"),
    ).toMatchObject({ title: "Unchanged", status: "active" });
  });

  it("never archives the parent a changed-since check's changed child names as context; a full sync does (#369, #1073)", async () => {
    const { localStore, syncBacklogConnection } = await setup();
    // The user's own parent, unchanged since the full sync.
    localStore.importSyncedWorkItems([
      { ...candidate, id: "candidate-p", sourceId: "p1", title: "Parent" },
    ]);
    const parent = () =>
      localStore.snapshot().workItems.find((i) => i.sourceId === "p1");
    const reported = (mode: BacklogSyncResult["mode"]) =>
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T10:30:00Z" },
          {
            mode,
            items:
              mode === "backlog"
                ? [{ ...candidate, parentSourceId: "p1", pushedAt: Date.now() }]
                : [],
            sourceItems: [
              {
                source: "azure_devops",
                connectionId: "c1",
                sourceId: "s1",
                externalId: "1",
                title: "Synced",
                workItemType: "Task",
                parentSourceId: "p1",
              },
              {
                source: "azure_devops",
                connectionId: "c1",
                sourceId: "p1",
                externalId: "2",
                title: "Parent",
                workItemType: "Feature",
              },
            ],
            // What an API that read the check as a full answer would name.
            contextSourceIds: ["p1"],
            commentFacts: [],
          },
        ),
      );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(reported("backlog"))
        .mockResolvedValueOnce(reported("review")),
    );

    await syncBacklogConnection("azure_devops", "c1", {
      trigger: "auto",
      changedSince: true,
    });
    expect(parent()).toMatchObject({ title: "Parent", status: "active" });

    await syncBacklogConnection("azure_devops", "c1", { trigger: "manual" });
    expect(parent()).toMatchObject({ status: "archived" });
  });

  it.each([
    { trigger: "auto" as const, refresh: true },
    { trigger: "manual" as const, refresh: true, sourceId: "s1" },
  ])(
    "persists freshness for a returned done item on first and later refreshes ($trigger)",
    async (input) => {
      const { localStore, syncBacklogConnection, item } = await setup();
      localStore.importSyncedWorkItems([
        { ...candidate, id: "other", sourceId: "s2" },
      ]);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          Response.json(
            answer(
              { author: "me", at: "2026-10-18T10:00:00Z" },
              {
                mode: "backlog",
                commentFacts: [],
                doneItems: [
                  {
                    source: "azure_devops",
                    connectionId: "c1",
                    sourceId: "s1",
                    state: "Done",
                  },
                ],
              },
            ),
          ),
        ),
      );

      await syncBacklogConnection("azure_devops", "c1", input);
      expect(item()).toMatchObject({
        status: "archived",
        sourceSyncedAt: Date.now(),
      });

      vi.setSystemTime(Date.now() + 60_000);
      await syncBacklogConnection("azure_devops", "c1", input);
      vi.resetModules();
      const reloaded = (
        await import("@/lib/local-store")
      ).localStore.snapshot();
      expect(reloaded.workItems.find((i) => i.sourceId === "s1")).toMatchObject(
        { status: "archived", sourceSyncedAt: Date.now() },
      );
      expect(reloaded.workItems.find((i) => i.sourceId === "s2")).toMatchObject(
        { status: "active", sourceSyncedAt: 1 },
      );
    },
  );

  it("keeps an estimate typed into a blank field while the sync ran", async () => {
    const { localStore, syncBacklogConnection, itemId, item } = await setup();
    const pending = deferred();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(pending.promise));
    // The request sends the remaining estimate blank.
    const run = syncBacklogConnection("azure_devops", "c1", {
      trigger: "manual",
    });
    localStore.updateWorkItem(itemId, { remainingEstimateHours: 3 });
    // The source got 6 meanwhile. The answer leaves out the blank it was sent.
    pending.resolve(
      Response.json(
        answer(
          { author: "Ana", at: "2026-10-18T10:30:00Z" },
          {
            commentFacts: [],
            workItemUpdates: [
              {
                localWorkItemId: itemId,
                sourceId: "s1",
                fields: {
                  remainingEstimateHours: {
                    status: "pulled",
                    remoteValue: 6,
                    nextBaselineValue: 6,
                  },
                },
              },
            ],
          },
        ),
      ),
    );
    await run;

    // Both sides changed: the next upload finds the conflict.
    expect(item()).toMatchObject({
      remainingEstimateHours: 3,
      estimateSync: { remainingEstimateHours: { remoteValue: 6 } },
    });
    expect(
      item().estimateSync?.remainingEstimateHours?.baselineValue,
    ).toBeUndefined();
  });

  it("keeps local items absent from a read-only visit refresh", async () => {
    const { localStore, syncBacklogConnection, itemId, item } = await setup();
    localStore.unsettleWorkItem(itemId);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          answer(
            { author: "Ana", at: "2026-10-18T10:30:00Z" },
            { mode: "backlog", items: [], commentFacts: [] },
          ),
        ),
      ),
    );
    await syncBacklogConnection("azure_devops", "c1", {
      trigger: "auto",
      refresh: true,
    });
    expect(item()).toMatchObject({ status: "active", sourceSyncedAt: 1 });
  });
});
