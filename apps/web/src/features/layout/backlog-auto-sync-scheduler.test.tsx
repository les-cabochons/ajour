// @vitest-environment jsdom
import type { PluginsOverview } from "@ajour/shared";
import type { AjourEvent } from "@ajour/wide-events/catalog.ts";
import { createRecordingSink } from "@ajour/wide-events/sinks.ts";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Toaster } from "@/components/ui/toast";
import { BacklogAutoSyncScheduler } from "@/features/layout/backlog-auto-sync-scheduler";
import { localStore } from "@/lib/local-store";
import { useWatchBacklog } from "@/lib/backlog-watch";
import { setHandoffs } from "@/lib/handoffs";
import type { Handoff } from "@ajour/shared/handoffs";
import { replaceEventSink } from "@/lib/wide-events";
import { installDomShims } from "@/test-support/dom";
import {
  codeHostOverview,
  pullRequestFacts,
} from "../../../tests/fixtures/pull-requests";
import { fixtureSnapshot } from "../../../../../packages/example/index.ts";

/*
 * The scheduler's tick is no unit of work: reading the overview to find the
 * due connections records nothing. Each sync it starts is one job.
 */

let sink: ReturnType<typeof createRecordingSink<AjourEvent>>;

beforeAll(installDomShims);

beforeEach(() => {
  sink = createRecordingSink<AjourEvent>();
  replaceEventSink(sink);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The code host connection, with automatic sync on and last synced at `lastSyncAt`. */
function overviewSyncedAt(lastSyncAt: number): PluginsOverview {
  const overview = structuredClone(codeHostOverview);
  const connection = overview.connectionGroups[0]!.connections[0]!;
  connection.autoSync = true;
  connection.lastSyncAt = lastSyncAt;
  return overview;
}

/**
 * The events of the syncs. A sync that finds a pull request on the user's
 * plate then preloads it in Deck, as a job of its own (#781).
 */
const syncEvents = () =>
  sink.events.filter((event) => event.name !== "deck.preload");

function stubApi(overview: PluginsOverview) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) =>
    url.includes("/api/deck/")
      ? Response.json({ queued: 1 })
      : init?.method === "POST"
        ? Response.json({
            viewer: { login: "alex", isBot: false },
            pullRequests: [pullRequestFacts],
          })
        : Response.json(overview),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("the automatic sync scheduler", () => {
  it("records nothing for a tick that finds no connection due", async () => {
    const fetch = stubApi(overviewSyncedAt(Date.now()));

    render(<BacklogAutoSyncScheduler />);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    // Let the tick finish with what it read.
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(syncEvents()).toEqual([]);
  });

  it("leaves a connection paused for its secret alone, as it would only fail, and still syncs the others that are due", async () => {
    const overview = overviewSyncedAt(1);
    const [paused] = overview.connectionGroups[0]!.connections;
    paused!.paused = {
      reason: "secret_rejected",
      message: "The service rejected this connection's saved token.",
    };
    // A second connection of the same plugin, due too, with its token intact.
    overview.connectionGroups[0]!.connections.push({
      ...structuredClone(paused!),
      id: "other",
      label: "Other",
      paused: undefined,
    });
    const fetch = stubApi(overview);

    render(<BacklogAutoSyncScheduler />);
    await waitFor(() => expect(syncEvents()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(syncEvents()).toEqual([
      expect.objectContaining({
        name: "pull_request.sync",
        outcome: "ok",
        connection: { id: "other" },
      }),
    ]);
    const urls = fetch.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes("/connections/other/"))).toBe(true);
    expect(
      urls.some((url) => url.includes(`/connections/${paused!.id}/`)),
    ).toBe(false);
  });

  it("leaves the pull requests of a connection whose access leaves them off alone, and syncs those of a connection that has them on", async () => {
    const overview = overviewSyncedAt(1);
    const group = overview.connectionGroups[0]!;
    group.connectionAccess = [
      {
        id: "readBacklog",
        label: "Read the backlog",
        always: true,
        operations: [],
      },
      {
        id: "pullRequests",
        label: "Pull requests",
        always: false,
        operations: ["syncPullRequests"],
      },
    ];
    const [readsOnly] = group.connections;
    readsOnly!.access = ["readBacklog"];
    group.connections.push({
      ...structuredClone(readsOnly!),
      id: "other",
      label: "Other",
      access: ["readBacklog", "pullRequests"],
    });
    const fetch = stubApi(overview);

    render(<BacklogAutoSyncScheduler />);
    await waitFor(() => expect(syncEvents()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(syncEvents()).toEqual([
      expect.objectContaining({
        name: "pull_request.sync",
        outcome: "ok",
        connection: { id: "other" },
      }),
    ]);
    const urls = fetch.mock.calls.map(([url]) => String(url));
    expect(
      urls.some((url) => url.includes(`/connections/${readsOnly!.id}/`)),
    ).toBe(false);
  });

  it("records one scheduled job for each sync it starts, and nothing for the tick", async () => {
    const fetch = stubApi(overviewSyncedAt(1));

    render(<BacklogAutoSyncScheduler />);
    await waitFor(() => expect(syncEvents()).toHaveLength(1));

    expect(syncEvents()).toEqual([
      expect.objectContaining({
        name: "pull_request.sync",
        kind: "job",
        trigger: "schedule",
        outcome: "ok",
        connection: { id: "work" },
      }),
    ]);
    // The tick's overview read sent no trace; the sync's calls sent its own.
    const traceparents = fetch.mock.calls
      .filter(([url]) => !String(url).includes("/api/deck/"))
      .map(([, init]) => (init?.headers as Record<string, string>).traceparent);
    expect(traceparents[0]).toBeUndefined();
    expect(new Set(traceparents.slice(1))).toEqual(
      new Set([
        `00-${syncEvents()[0]!.trace_id}-${syncEvents()[0]!.span_id}-01`,
      ]),
    );
  });
});

describe("the scheduler and a project source", () => {
  const MINUTE = 60_000;

  beforeEach(() => {
    localStore.removeConnectionProjectSource("planner", "work");
    sink.events.length = 0;
  });

  /** The web last applied a snapshot from the connection `minutesAgo` minutes ago. */
  function appliedMinutesAgo(minutesAgo: number) {
    localStore.applyProjectSourceSync(
      { pluginId: "planner", connectionId: "work" },
      fixtureSnapshot,
      Date.now() - minutesAgo * MINUTE,
    );
    // Only the scheduler's syncs count.
    sink.events.length = 0;
  }

  /**
   * A project source connection whose shared last sync time, which its other
   * capabilities move too, is `minutesAgo` minutes ago.
   */
  function projectSourceOverview(minutesAgo: number): PluginsOverview {
    const overview = structuredClone(codeHostOverview);
    const group = overview.connectionGroups[0]!;
    group.plugin = {
      ...group.plugin,
      id: "planner",
      apiVersion: 4,
      displayName: "Planner",
      capabilities: { projectSource: {} },
    };
    const connection = group.connections[0]!;
    connection.pluginId = "planner";
    // Its own interval is the backlog's: Managed projects keep 15 minutes.
    connection.autoSyncIntervalMinutes = 60;
    connection.lastSyncAt = Date.now() - minutesAgo * MINUTE;
    return overview;
  }

  function stubProjectSourceApi(overview: PluginsOverview) {
    const fetch = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === "POST" && url.endsWith("/sync-projects")
        ? Response.json({
            connection: overview.connectionGroups[0]!.connections[0],
            unchanged: true,
          })
        : Response.json(overview),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  /** Renders the scheduler and waits for its first tick to settle. */
  async function tickOnce(fetch: ReturnType<typeof vi.fn>) {
    render(<BacklogAutoSyncScheduler />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  it("syncs a project source connection every 15 minutes of its own, as an automatic sync", async () => {
    appliedMinutesAgo(16);
    // A backlog sync of the same connection a minute ago doesn't count.
    const fetch = stubProjectSourceApi(projectSourceOverview(1));

    render(<BacklogAutoSyncScheduler />);
    await waitFor(() => expect(syncEvents()).toHaveLength(1));

    expect(syncEvents()[0]).toMatchObject({
      name: "project_source.sync",
      kind: "job",
      trigger: "schedule",
      plugin: { id: "planner" },
      connection: { id: "work" },
    });
    const [url, init] = fetch.mock.calls.find(([, call]) =>
      Boolean(call?.method === "POST"),
    )!;
    expect(String(url)).toContain(
      "/api/plugins/planner/connections/work/sync-projects",
    );
    expect(JSON.parse(String(init!.body))).toMatchObject({ trigger: "auto" });
  });

  it("syncs at once a project source the web holds nothing from", async () => {
    const fetch = stubProjectSourceApi(projectSourceOverview(1));

    render(<BacklogAutoSyncScheduler />);
    await waitFor(() => expect(syncEvents()).toHaveLength(1));

    expect(syncEvents()[0]).toMatchObject({
      name: "project_source.sync",
      project_source_sync: { fresh: true },
    });
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("/sync-projects"),
      expect.anything(),
    );
  });

  it("leaves a project source it applied less than 15 minutes ago alone, however old the shared last sync", async () => {
    appliedMinutesAgo(10);
    const fetch = stubProjectSourceApi(projectSourceOverview(60));

    await tickOnce(fetch);

    expect(syncEvents()).toEqual([]);
  });

  it("leaves a project source whose Managed projects switch is off alone", async () => {
    const overview = projectSourceOverview(16);
    overview.connectionGroups[0]!.inactiveCapabilities = ["projectSource"];
    const fetch = stubProjectSourceApi(overview);

    await tickOnce(fetch);

    expect(syncEvents()).toEqual([]);
  });
});

describe("the scheduler's failure toasts", () => {
  const TIMED_OUT = 'Plugin "github" timed out while handling syncConnection.';
  const TOO_MANY = "The plugin sent too many requests. Try again in a moment.";

  /** The code host connection, due for its pull requests and, with `backlog`, its backlog items too. */
  function failingOverview({ backlog }: { backlog: boolean }) {
    const overview = overviewSyncedAt(1);
    if (backlog) {
      overview.connectionGroups[0]!.plugin.capabilities = {
        connector: {},
        codeHost: {},
      };
    }
    return overview;
  }

  /** Answers the overview, and each sync with the next of `errors` for its route. */
  function stubFailingApi(
    overview: PluginsOverview,
    errors: { sync?: string[]; pullRequests: string[] },
  ) {
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method !== "POST") return Response.json(overview);
      const queue = url.endsWith("/syncPullRequests")
        ? errors.pullRequests
        : errors.sync!;
      return Response.json({ error: queue.shift() }, { status: 502 });
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Each toast on screen, as its title and its text. */
  function shownToasts() {
    return screen
      .queryAllByRole("alertdialog", { hidden: true })
      .map((toast) => ({
        title: toast.querySelector("h2")?.textContent,
        text: toast.querySelector("p")?.textContent,
      }));
  }

  it("shows one toast for a connection whose backlog items and pull requests both fail, with a line for each", async () => {
    stubFailingApi(failingOverview({ backlog: true }), {
      sync: [TIMED_OUT],
      pullRequests: [TOO_MANY],
    });

    render(
      <>
        <Toaster />
        <BacklogAutoSyncScheduler />
      </>,
    );

    // The pull requests' failure joined the backlog's toast.
    await waitFor(() =>
      expect(shownToasts()).toEqual([
        {
          title: "Work sync failed",
          text: `Backlog items: ${TIMED_OUT}\nPull requests: ${TOO_MANY}`,
        },
      ]),
    );
  });

  it("replaces a connection's toast when a later poll fails with another reason, instead of stacking a second one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubFailingApi(failingOverview({ backlog: false }), {
      pullRequests: [TIMED_OUT, TOO_MANY],
    });

    render(
      <>
        <Toaster />
        <BacklogAutoSyncScheduler />
      </>,
    );
    await waitFor(() =>
      expect(shownToasts()).toEqual([
        { title: "Work sync failed", text: TIMED_OUT },
      ]),
    );

    // The connection is still due, so the next poll tries again.
    await vi.advanceTimersByTimeAsync(30_000);

    await waitFor(() =>
      expect(shownToasts()).toEqual([
        { title: "Work sync failed", text: TOO_MANY },
      ]),
    );
  });
});

describe("the scheduler's backlog tiers (#1073)", () => {
  const MINUTE = 60_000;

  afterEach(() => {
    setHandoffs([]);
  });

  /**
   * A backlog connection on a 15-minute interval with automatic sync on,
   * fully synced `fullMinutesAgo` and last checked `checkedMinutesAgo`.
   * With `trackerTime`, the full sync learned the tracker's time.
   */
  function backlogOverview({
    changedSince = true,
    trackerTime = true,
    fullMinutesAgo = 3,
    checkedMinutesAgo = 2,
    rateLimitedMinutesAgo,
    failed,
    retryAfterMinutes,
  }: {
    changedSince?: boolean;
    trackerTime?: boolean;
    fullMinutesAgo?: number;
    checkedMinutesAgo?: number;
    rateLimitedMinutesAgo?: number;
    /** Syncs failed `count` times in a row, the last `minutesAgo`. */
    failed?: { count: number; minutesAgo: number };
    /** A rate limit's Retry-After, from now. */
    retryAfterMinutes?: number;
  } = {}): PluginsOverview {
    const overview = structuredClone(codeHostOverview);
    const group = overview.connectionGroups[0]!;
    group.plugin.capabilities = {
      connector: changedSince ? { changedSince: {} } : {},
    };
    const connection = group.connections[0]!;
    connection.autoSync = true;
    connection.autoSyncIntervalMinutes = 15;
    connection.backlogLastFullSyncAt = Date.now() - fullMinutesAgo * MINUTE;
    if (trackerTime)
      connection.backlogTrackerWatermark = connection.backlogLastFullSyncAt;
    connection.backlogLastSyncAt = Date.now() - checkedMinutesAgo * MINUTE;
    if (rateLimitedMinutesAgo !== undefined)
      connection.backlogRateLimitedAt =
        Date.now() - rateLimitedMinutesAgo * MINUTE;
    if (failed) {
      connection.backlogFailureCount = failed.count;
      connection.backlogLastErrorAt = Date.now() - failed.minutesAgo * MINUTE;
    }
    if (retryAfterMinutes !== undefined)
      connection.backlogRetryAfterAt = Date.now() + retryAfterMinutes * MINUTE;
    return overview;
  }

  function stubBacklogApi(overview: PluginsOverview) {
    const fetch = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === "POST" && url.endsWith("/sync")
        ? Response.json({
            connection: overview.connectionGroups[0]!.connections[0],
            mode: "backlog",
            items: [],
            stagedCount: 0,
            updatedCount: 0,
            skippedCount: 0,
          })
        : Response.json(overview),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  /** The bodies of the backlog syncs the scheduler sent. */
  const backlogSyncs = (fetch: ReturnType<typeof vi.fn>) =>
    fetch.mock.calls
      .filter(
        ([url, init]) =>
          (init as RequestInit | undefined)?.method === "POST" &&
          String(url).endsWith("/connections/work/sync"),
      )
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));

  /** A page that has the backlog on screen. */
  function Watching() {
    useWatchBacklog();
    return null;
  }

  async function tick(fetch: ReturnType<typeof vi.fn>, watching: boolean) {
    render(
      <>
        {watching ? <Watching /> : null}
        <BacklogAutoSyncScheduler />
      </>,
    );
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  it("checks for changes about every minute while the backlog is on screen", async () => {
    const fetch = stubBacklogApi(backlogOverview());

    await tick(fetch, true);

    await waitFor(() =>
      expect(backlogSyncs(fetch)).toEqual([
        expect.objectContaining({ trigger: "auto", changedSince: true }),
      ]),
    );
  });

  it("waits for the connection's interval when nobody watches and no agent works", async () => {
    const fetch = stubBacklogApi(backlogOverview({ checkedMinutesAgo: 6 }));

    await tick(fetch, false);

    expect(backlogSyncs(fetch)).toEqual([]);
  });

  it("checks every 5 minutes while an agent handoff is Working", async () => {
    setHandoffs([
      {
        id: "h1",
        workItemId: "item-1",
        state: "working",
      } as unknown as Handoff,
    ]);
    const early = stubBacklogApi(backlogOverview({ checkedMinutesAgo: 4 }));
    await tick(early, false);
    expect(backlogSyncs(early)).toEqual([]);
    cleanup();

    const due = stubBacklogApi(
      backlogOverview({ fullMinutesAgo: 6, checkedMinutesAgo: 5 }),
    );
    await tick(due, false);
    await waitFor(() =>
      expect(backlogSyncs(due)).toEqual([
        expect.objectContaining({ changedSince: true }),
      ]),
    );
  });

  it.each([
    ["the plugin can't list changes", { changedSince: false }],
    // Its clock differs from this one too much, or its answers carry none.
    ["the full sync didn't learn the tracker's time", { trackerTime: false }],
  ])(
    "falls back to a full sync every 5 minutes while an agent works when %s, and nothing faster on screen",
    async (_case, fallback) => {
      const overview = () =>
        backlogOverview({
          ...fallback,
          fullMinutesAgo: 5,
          checkedMinutesAgo: 5,
        });
      const watched = stubBacklogApi(overview());
      await tick(watched, true);
      expect(backlogSyncs(watched)).toEqual([]);
      cleanup();

      setHandoffs([
        {
          id: "h1",
          workItemId: "item-1",
          state: "working",
        } as unknown as Handoff,
      ]);
      const working = stubBacklogApi(overview());
      await tick(working, false);

      await waitFor(() => expect(backlogSyncs(working)).toHaveLength(1));
      expect(backlogSyncs(working)[0]).not.toHaveProperty("changedSince");
    },
  );

  it("backs off after failed syncs instead of starting a full sync on every poll", async () => {
    // A full sync overdue and failing, such as with a 503: three failures in
    // a row wait 4 minutes from the last one.
    const failing = { fullMinutesAgo: 20, checkedMinutesAgo: 20 };
    const early = stubBacklogApi(
      backlogOverview({ ...failing, failed: { count: 3, minutesAgo: 3 } }),
    );
    await tick(early, true);
    expect(backlogSyncs(early)).toEqual([]);
    cleanup();

    const due = stubBacklogApi(
      backlogOverview({ ...failing, failed: { count: 3, minutesAgo: 4 } }),
    );
    await tick(due, true);
    await waitFor(() => expect(backlogSyncs(due)).toHaveLength(1));
    expect(backlogSyncs(due)[0]).not.toHaveProperty("changedSince");
  });

  it("starts no sync before the time a rate limit's Retry-After named", async () => {
    const fetch = stubBacklogApi(
      backlogOverview({
        fullMinutesAgo: 20,
        checkedMinutesAgo: 20,
        failed: { count: 1, minutesAgo: 5 },
        retryAfterMinutes: 1,
      }),
    );

    await tick(fetch, true);

    expect(backlogSyncs(fetch)).toEqual([]);
  });

  it("keeps a rate-limited connection to its interval from the rate limit, even on screen and past its full sync's interval", async () => {
    const fetch = stubBacklogApi(
      backlogOverview({
        rateLimitedMinutesAgo: 2,
        fullMinutesAgo: 20,
        checkedMinutesAgo: 2,
      }),
    );

    await tick(fetch, true);

    expect(backlogSyncs(fetch)).toEqual([]);
  });
});
