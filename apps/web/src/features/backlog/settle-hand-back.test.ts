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
 * Settle hands an item back (#1082), through the real settle workflow,
 * store and write queue, against a fake local API. Only the toasts are
 * captured, so a test can let the Undo toast close.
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

/** The local API, as far as a settle write goes: it records each write. */
function fakeApi({ writesLabels }: { writesLabels: boolean }) {
  const api = { sent: [] as unknown[] };
  const plugin = {
    id: "github",
    displayName: "GitHub",
    version: "0.28.0",
    apiVersion: 4,
    description: "GitHub issues.",
    iconSvg: "<svg />",
    entrypoint: "plugin.mjs",
    capabilities: {
      connector: {
        settle: true,
        labels: writesLabels ? { write: true } : {},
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
        api.sent.push(JSON.parse(String(init?.body)));
        return Response.json({ state: "Open" });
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
  const { settleBacklogItemWithUndo } =
    await import("@/features/backlog/settle-dialog");
  await getPluginsOverview();
  localStore.importSyncedWorkItems([
    candidate("1"),
    candidate("2", {
      parentSourceId: "1",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    }),
  ]);
  localStore.setProcessSettings("gh", { profileIds: [skills.id] });
  const item = () =>
    localStore.snapshot().workItems.find((entry) => entry.sourceId === "2")!;
  /** The fields of each event with that name, in order. */
  const fieldsOf = (name: string, field: "backlog_item" | "source_write") =>
    sink.events
      .filter((event) => event.name === name)
      .map((event) => (event as unknown as Record<string, unknown>)[field]);
  return { settleBacklogItemWithUndo, item, fieldsOf };
}

/** The Undo toast's window ends: its time passes and it closes. */
function closeUndoToast() {
  vi.setSystemTime(Date.now() + 8_000);
  toasts.undo.at(-1)!.onClose?.();
}

describe("Settle on an item with the user", () => {
  beforeAll(async () => {
    installWindow();
    fakeApi({ writesLabels: true });
    await load().catch(() => undefined);
    vi.unstubAllGlobals();
  }, 30_000);
  beforeEach(() => {
    storage.clear();
    toasts.undo.length = 0;
    vi.resetModules();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-12-12T09:00:00Z"));
    installWindow();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("hands it back to the agent once the Undo toast closes", async () => {
    const api = fakeApi({ writesLabels: true });
    const { settleBacklogItemWithUndo, item, fieldsOf } = await load();

    await settleBacklogItemWithUndo(item(), {}, undefined, "ask", false);
    expect(item()).toMatchObject({
      status: "settled",
      labels: [{ name: "bug" }, { name: "ready-for-agent" }],
    });
    expect(fieldsOf("backlog_item.settle", "backlog_item")).toEqual([
      expect.objectContaining({ behavior: "ask", hand_back: "written" }),
    ]);
    expect(toasts.undo.map(({ title }) => title)).toEqual([
      "Handed back and settled",
    ]);
    expect(api.sent).toEqual([]);

    closeUndoToast();
    await vi.waitFor(() =>
      expect(api.sent).toEqual([
        {
          sourceId: "2",
          addLabels: ["ready-for-agent"],
          removeLabels: ["ready-for-human"],
        },
      ]),
    );
    await vi.waitFor(() =>
      expect(fieldsOf("backlog.write_source", "source_write")).toEqual([
        expect.objectContaining({ labels_sent: true, state_sent: false }),
      ]),
    );
  });

  it("cancels the hand-back with the settle when the user undoes it", async () => {
    const api = fakeApi({ writesLabels: true });
    const { settleBacklogItemWithUndo, item } = await load();

    await settleBacklogItemWithUndo(item(), {}, undefined, "ask", false);
    toasts.undo.at(-1)!.onUndo();
    closeUndoToast();

    expect(item()).toMatchObject({
      status: "active",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
    expect(item().pendingSourceWrite).toBeUndefined();
    // Give a write that shouldn't go the time it would take.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(api.sent).toEqual([]);
  });

  it("still settles through a plugin that can't write labels, and says why it didn't hand back", async () => {
    const api = fakeApi({ writesLabels: false });
    const { settleBacklogItemWithUndo, item, fieldsOf } = await load();

    await settleBacklogItemWithUndo(item(), {}, undefined, "ask", false);
    expect(item()).toMatchObject({
      status: "settled",
      labels: [{ name: "ready-for-human" }, { name: "bug" }],
    });
    expect(item().pendingSourceWrite).toBeUndefined();
    expect(fieldsOf("backlog_item.settle", "backlog_item")).toEqual([
      expect.objectContaining({ hand_back: "refused" }),
    ]);
    expect(toasts.undo).toEqual([
      expect.objectContaining({
        title: "Backlog item settled",
        description: "Not handed back: GitHub can't write labels.",
      }),
    ]);
    closeUndoToast();
    expect(api.sent).toEqual([]);
  });

  it("settles without handing back when its labels would take the item's waiting write past 100", async () => {
    const api = fakeApi({ writesLabels: true });
    const { settleBacklogItemWithUndo, item, fieldsOf } = await load();
    const { localStore } = await import("@/lib/local-store");
    const many = Array.from({ length: 100 }, (_, index) => `label-${index}`);
    localStore.writeWorkItemToSource(item()._id, { addLabels: many });
    localStore.holdSourceWrite(item()._id);
    const held = item().pendingSourceWrite;

    await settleBacklogItemWithUndo(item(), {}, undefined, "ask", false);
    expect(item().status).toBe("settled");
    expect(item().pendingSourceWrite).toEqual(held);
    expect(fieldsOf("backlog_item.settle", "backlog_item")).toEqual([
      expect.objectContaining({ hand_back: "refused" }),
    ]);
    expect(toasts.undo).toEqual([
      expect.objectContaining({
        title: "Backlog item settled",
        description:
          "Not handed back: One write to GitHub sends at most 100 labels each way, and the item's waiting change would pass that.",
      }),
    ]);
    closeUndoToast();
    expect(api.sent).toEqual([]);
  });

  it("settles without handing back when the dialog's chip is off", async () => {
    fakeApi({ writesLabels: true });
    const { settleBacklogItemWithUndo, item, fieldsOf } = await load();

    await settleBacklogItemWithUndo(item(), {}, undefined, "ask", false, false);
    expect(item().status).toBe("settled");
    expect(fieldsOf("backlog_item.settle", "backlog_item")).toEqual([
      expect.objectContaining({ hand_back: "none" }),
    ]);
    expect(item().pendingSourceWrite).toBeUndefined();
    expect(toasts.undo.map(({ title }) => title)).toEqual([
      "Backlog item settled",
    ]);
  });
});
