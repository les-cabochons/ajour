import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type {
  BacklogImportCandidate,
  BacklogSyncRequest,
  BacklogSyncResult,
  PluginsOverview,
  ProcessProfile,
} from "@ajour/shared";
import { codeHostOverview } from "../../tests/fixtures/pull-requests";

/**
 * Spec trees through `syncBacklogConnection` (ADR 0036, #1076): with a
 * process profile on, a full sync asks the plugin for the trees of the
 * specs in scope, and its answer brings them in whoever has their items.
 * The fake local API answers as a plugin with spec trees would.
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

const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [],
};

/** A second profile, whose specs carry a label. */
const wayfinder: ProcessProfile = {
  id: "wayfinder",
  name: "Wayfinder",
  spec: { labels: ["wayfinder"] },
  with: [],
};

/** The profiles the plugin ships. */
const shipped = [skills, wayfinder];

/** A spec an agent created on c1 in acme/api, under `profileId`. */
const top = (sourceId: string, profileId = skills.id) => ({
  sourceId,
  profileId,
  sourceProject: "acme/api",
});

function gitHubOverview(): PluginsOverview {
  const overview = structuredClone(codeHostOverview);
  const group = overview.connectionGroups[0]!;
  group.plugin = {
    ...group.plugin,
    id: "github",
    displayName: "GitHub",
    capabilities: {
      connector: { specTrees: {}, processProfiles: [skills, wayfinder] },
    },
  };
  group.connections = [
    { ...group.connections[0]!, id: "c1", pluginId: "github", label: "Work" },
  ];
  overview.plugins = [group.plugin];
  return overview;
}

function candidate(
  sourceId: string,
  extra: Partial<BacklogImportCandidate> = {},
): BacklogImportCandidate {
  return {
    id: `candidate-${sourceId}`,
    source: "github",
    connectionId: "c1",
    connectionLabel: "Work",
    tenantLabel: "Acme",
    sourceId,
    externalId: `acme/api#${sourceId}`,
    title: `Issue ${sourceId}`,
    workItemType: "Issue",
    projectName: "acme/api",
    state: "Open",
    selected: true,
    pushedAt: Date.now(),
    ...extra,
  };
}

/** The user's spec, and two items of it someone else has. */
const spec = candidate("spec", { assignedTo: "Alex" });
const tree = [
  candidate("t1", { assignedTo: "Maya", parentSourceId: "spec" }),
  candidate("t2", { assignedTo: "Maya", parentSourceId: "spec" }),
];

/**
 * A spec an agent created through Ajour's MCP server (#1091): nobody has it
 * and it has no item yet, so no spec rule finds it. Only the source ids
 * Ajour sends with the trees bring it.
 */
const created = candidate("new", { title: "PDF export" });

function answer(request: BacklogSyncRequest): BacklogSyncResult {
  // A sync of one item, as the GitHub plugin answers it: just that item,
  // with its new values, and no context, since it archives nothing.
  const named = [spec, ...tree, created].find(
    (i) => i.sourceId === request.sourceId,
  );
  const items = named
    ? [{ ...named, title: `${named.title}, renamed` }]
    : request.specTrees
      ? [
          spec,
          ...tree,
          ...(request.specTrees.created?.includes("new") ? [created] : []),
        ]
      : [spec];
  return {
    connection: {
      id: "c1",
      pluginId: "github",
      label: "Work",
      tenantLabel: "Acme",
      autoSync: true,
      autoSyncIntervalMinutes: 15,
      connectedAt: 1,
      pendingImportCount: 0,
      selectedImportCount: 0,
      configSummary: {},
      editableValues: {},
    },
    mode: "backlog",
    items,
    stagedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    workItemUpdates: [],
    doneItems: [],
    sourceItems: (named ? items : [...new Set([spec, ...tree, ...items])]).map(
      ({
        source,
        connectionId,
        sourceId,
        externalId,
        title,
        workItemType,
      }) => ({
        source,
        connectionId,
        sourceId,
        externalId,
        title,
        workItemType,
      }),
    ),
    // Without trees, the spec's children are only around the user's item.
    contextSourceIds:
      named || request.specTrees ? [] : tree.map((i) => i.sourceId),
    heldEstimates: [],
    commentFacts: [],
  };
}

function fakeLocalApi() {
  const requests: BacklogSyncRequest[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/plugins") || init?.method === "DELETE")
      return Response.json(gitHubOverview());
    const request = JSON.parse(init!.body as string) as BacklogSyncRequest;
    requests.push(request);
    return Response.json(answer(request));
  });
  vi.stubGlobal("fetch", fetch);
  return { requests, fetch };
}

async function load() {
  const { localStore } = await import("@/lib/local-store");
  const app = await import("@/lib/app-api");
  const item = (sourceId: string) =>
    localStore.snapshot().workItems.find((i) => i.sourceId === sourceId);
  return { localStore, ...app, item };
}

describe("spec trees in a sync (#1076)", () => {
  // The first load of the app's modules takes most of a test's 5 seconds.
  beforeAll(async () => {
    installWindow();
    await load();
  }, 60_000);
  beforeEach(() => {
    vi.resetModules();
    installWindow();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("brings a spec's whole tree, someone else's items included, with a profile on", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview, item } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });

    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    expect(requests[0]!.specTrees).toEqual({ rules: [{ treeTop: true }] });
    expect(item("spec")).toMatchObject({ status: "active" });
    expect(item("t1")).toMatchObject({ status: "active" });
    expect(item("t2")).toMatchObject({ status: "active" });
  });

  it("reads the plugin's profiles before the first sync when none were read yet", async () => {
    const { localStore, syncBacklogConnection, item } = await load();
    const { requests } = fakeLocalApi();
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });

    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    expect(requests[0]!.specTrees).toEqual({ rules: [{ treeTop: true }] });
    expect(item("t1")).toMatchObject({ status: "active" });
  });

  it("removes the trees on the next sync once the profile is off, except an item kept when missing from sync", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview, item } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    await syncBacklogConnection("github", "c1", { trigger: "auto" });
    localStore.updateWorkItem(item("t2")!._id, {
      keepWhenMissingFromSync: true,
    });

    localStore.setProcessSettings("c1", undefined);
    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    expect(requests[1]).not.toHaveProperty("specTrees");
    expect(item("spec")).toMatchObject({ status: "active" });
    expect(item("t1")).toMatchObject({ status: "archived" });
    expect(item("t2")).toMatchObject({ status: "active" });
  });

  it("asks for no tree on a changed-since check, and the check removes none", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview, item } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    // The fake answers a request without trees as if the spec's children
    // were only around the user's item: a check must archive none of them.
    await syncBacklogConnection("github", "c1", {
      trigger: "auto",
      changedSince: true,
    });

    expect(requests[1]).toMatchObject({ changedSince: true });
    expect(requests[1]).not.toHaveProperty("specTrees");
    expect(item("t1")).toMatchObject({ status: "active" });
    expect(item("t2")).toMatchObject({ status: "active" });
  });

  it("asks for the trees on an upload too, whose answer would otherwise turn the tree into context", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview, item } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    // Items a sync reports only around the user's items leave the backlog
    // (ADR 0037), whatever the trigger.
    await syncBacklogConnection("github", "c1", { trigger: "source_write" });

    expect(requests[1]).toMatchObject({ trigger: "source_write" });
    expect(requests[1]!.specTrees).toEqual({ rules: [{ treeTop: true }] });
    expect(item("t1")).toMatchObject({ status: "active" });
    expect(item("t2")).toMatchObject({ status: "active" });
  });

  it("uploads one tree item that isn't the user's, and takes its answer alone without touching the rest of the tree", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview, item } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    await syncBacklogConnection("github", "c1", {
      trigger: "source_write",
      sourceId: "t1",
    });

    expect(requests[1]).toMatchObject({
      trigger: "source_write",
      sourceId: "t1",
    });
    expect(requests[1]!.workItems.map((w) => w.sourceId)).toEqual(["t1"]);
    expect(item("t1")).toMatchObject({
      status: "active",
      title: "Issue t1, renamed",
    });
    expect(item("t2")).toMatchObject({ status: "active", title: "Issue t2" });
    expect(item("spec")).toMatchObject({ status: "active" });
  });
});

describe("the items agents create, in a full sync (#1091)", () => {
  beforeAll(async () => {
    installWindow();
    await load();
  }, 60_000);
  beforeEach(() => {
    vi.resetModules();
    installWindow();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps a spec an agent created through a full sync before it has an item, by sending its source id with the trees", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview, item } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    // The create keeps its source id, then its refresh brings it in.
    localStore.keepAgentCreatedSourceId("c1", top("new"), shipped);
    await syncBacklogConnection("github", "c1", {
      trigger: "auto",
      refresh: true,
      sourceId: "new",
    });
    expect(item("new")).toMatchObject({ status: "active" });

    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    expect(requests[1]!.specTrees).toEqual({
      rules: [{ treeTop: true }],
      created: ["new"],
    });
    expect(item("new")).toMatchObject({ status: "active" });
  });

  it("sends none while no profile is on, and keeps the ids through the item's archive and the profile's", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview, item } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    localStore.keepAgentCreatedSourceId("c1", top("new"), shipped);
    await syncBacklogConnection("github", "c1", { trigger: "auto" });
    expect(item("new")).toMatchObject({ status: "active" });

    localStore.setProcessSettings("c1", undefined);
    await syncBacklogConnection("github", "c1", { trigger: "auto" });
    expect(requests[1]).not.toHaveProperty("specTrees");
    expect(item("new")).toMatchObject({ status: "archived" });

    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    await syncBacklogConnection("github", "c1", { trigger: "auto" });
    expect(requests[2]!.specTrees).toMatchObject({ created: ["new"] });
    expect(item("new")).toMatchObject({ status: "active" });
  });

  it("sends a created spec only while the profile that created it applies to its project", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", {
      profileIds: [skills.id, wayfinder.id],
    });
    localStore.keepAgentCreatedSourceId("c1", top("pdf", skills.id), shipped);
    localStore.keepAgentCreatedSourceId(
      "c1",
      top("map", wayfinder.id),
      shipped,
    );

    await syncBacklogConnection("github", "c1", { trigger: "auto" });
    // Matt Pocock skills off, Wayfinder still on: its created spec leaves.
    localStore.setProcessSettings("c1", { profileIds: [wayfinder.id] });
    await syncBacklogConnection("github", "c1", { trigger: "auto" });
    // A project that follows only Matt Pocock skills keeps it again.
    localStore.setProcessSettings("c1", {
      profileIds: [wayfinder.id],
      projects: { "acme/api": [skills.id] },
    });
    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    expect(requests.map((request) => request.specTrees?.created)).toEqual([
      ["pdf", "map"],
      ["map"],
      ["pdf"],
    ]);
  });

  it("keeps the newest 500 created specs, dropping the ones done in Ajour first", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    // The second created spec is done in Ajour, archived as its issue closed.
    localStore.importSyncedWorkItems([candidate("s1"), candidate("s2")]);
    localStore.archiveDoneSyncedWorkItems([
      {
        source: "github",
        connectionId: "c1",
        sourceId: "s2",
        state: "Closed",
      },
    ]);
    for (let index = 1; index <= 501; index += 1) {
      localStore.keepAgentCreatedSourceId("c1", top(`s${index}`), shipped);
    }
    const keptIds = () =>
      localStore
        .snapshot()
        .agentCreatedSourceIds!.c1!.map((entry) => entry.sourceId);
    // The 501st drops the done one, not the oldest.
    expect(keptIds()).toContain("s1");
    expect(keptIds()).not.toContain("s2");
    localStore.keepAgentCreatedSourceId("c1", top("s502"), shipped);

    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    const sent = requests[0]!.specTrees!.created!;
    expect(sent).toHaveLength(500);
    // The done one went first, then the oldest.
    expect(sent.slice(0, 2)).toEqual(["s3", "s4"]);
    expect(sent.at(-1)).toBe("s502");
  });

  it("drops created specs whose profile no longer applies before an active one, past 500", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview } =
      await load();
    const { requests } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", {
      profileIds: [skills.id, wayfinder.id],
    });
    localStore.keepAgentCreatedSourceId("c1", top("pdf"), shipped);
    for (let index = 1; index <= 499; index += 1) {
      localStore.keepAgentCreatedSourceId(
        "c1",
        top(`map${index}`, wayfinder.id),
        shipped,
      );
    }
    // Wayfinder off: its 499 maps are no longer sent, and the next spec comes.
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    localStore.keepAgentCreatedSourceId("c1", top("new"), shipped);

    await syncBacklogConnection("github", "c1", { trigger: "auto" });

    expect(requests[0]!.specTrees!.created).toEqual(["pdf", "new"]);
    const kept = localStore.snapshot().agentCreatedSourceIds!.c1!;
    expect(kept).toHaveLength(500);
    expect(kept.map((entry) => entry.sourceId)).not.toContain("map1");
  });

  it("forgets the created specs of a deleted connection", async () => {
    const { localStore, deletePluginConnection, cachePluginsOverview } =
      await load();
    fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.keepAgentCreatedSourceId("c1", top("new"), shipped);

    await deletePluginConnection("github", "c1");

    expect(localStore.snapshot().agentCreatedSourceIds).toBeUndefined();
  });

  it("never archives an item that came in after a full sync asked, as missing from that sync's answer", async () => {
    const { localStore, syncBacklogConnection, cachePluginsOverview, item } =
      await load();
    const { requests, fetch } = fakeLocalApi();
    cachePluginsOverview(gitHubOverview());
    localStore.setProcessSettings("c1", { profileIds: [skills.id] });
    const answered = fetch.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    fetch.mockImplementationOnce(async (url, init) => {
      await held;
      return answered(url, init);
    });

    const older = syncBacklogConnection("github", "c1", { trigger: "auto" });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    // An agent creates a spec meanwhile, and its refresh brings it in.
    localStore.keepAgentCreatedSourceId("c1", top("new"), shipped);
    await syncBacklogConnection("github", "c1", {
      trigger: "auto",
      refresh: true,
      sourceId: "new",
    });
    expect(item("new")).toMatchObject({ status: "active" });
    release();
    await older;

    const full = requests.find((request) => !request.sourceId)!;
    expect(full.specTrees).not.toHaveProperty("created");
    expect(item("new")).toMatchObject({ status: "active" });
  });
});
