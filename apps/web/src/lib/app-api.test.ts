import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginsOverview } from "@ajour/shared";
import {
  appApiErrorStatus,
  buildImportHierarchy,
  cachePluginsOverview,
  describeBacklogItemTypes,
  getPluginsOverview,
  isPluginApiMissing,
  subscribePluginsOverview,
  claimMcpBridgeCall,
} from "./app-api";

const overview: PluginsOverview = {
  pluginsEnabled: true,
  unsignedPluginsEnabled: true,
  plugins: [],
  connectionGroups: [],
  totalPendingImportCount: 0,
  totalSelectedImportCount: 0,
};
function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

describe("plugin overview cache", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("publishes the latest refresh while keeping an older in-flight response out of the cache", async () => {
    cachePluginsOverview(overview);
    const first = deferredResponse();
    const second = deferredResponse();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise),
    );
    const receive = vi.fn();
    const unsubscribe = subscribePluginsOverview(receive);
    try {
      const oldRequest = getPluginsOverview();
      const newRequest = getPluginsOverview();
      first.resolve(Response.json({ ...overview, totalPendingImportCount: 1 }));
      await oldRequest;
      expect(receive).not.toHaveBeenCalled();
      const latest = { ...overview, totalPendingImportCount: 2 };
      second.resolve(Response.json(latest));
      await expect(newRequest).resolves.toEqual(latest);
      expect(receive).toHaveBeenCalledExactlyOnceWith(latest);
    } finally {
      unsubscribe();
    }
  });

  it("preserves a mutation snapshot when a prior refresh returns, and unsubscribes listeners", async () => {
    const pending = deferredResponse();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pending.promise),
    );
    const receive = vi.fn();
    const unsubscribe = subscribePluginsOverview(receive);
    const refresh = getPluginsOverview();
    const disabled = { ...overview, pluginsEnabled: false };
    cachePluginsOverview(disabled);
    pending.resolve(Response.json(overview));
    await expect(refresh).resolves.toEqual(disabled);
    expect(receive).toHaveBeenCalledExactlyOnceWith(disabled);
    unsubscribe();
    cachePluginsOverview(overview);
    expect(receive).toHaveBeenCalledTimes(1);
  });
});

describe("missing app API", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function failedOverviewRequest(fetchImpl: () => Promise<Response>) {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn(fetchImpl));
    const request = getPluginsOverview().catch((error: unknown) => error);
    // The default internal API retries twice before giving up.
    await vi.runAllTimersAsync();
    return request;
  }

  it("treats an unreachable API in the web build as missing", async () => {
    const error = await failedOverviewRequest(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(isPluginApiMissing(error)).toBe(true);
  });

  it("keeps an unreachable API in the desktop app as a failure", async () => {
    vi.stubGlobal("window", { ajourDesktop: {} });
    const error = await failedOverviewRequest(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(isPluginApiMissing(error)).toBe(false);
  });

  it("keeps an API error response as a failure", async () => {
    const error = await failedOverviewRequest(async () =>
      Response.json({ error: "Broken" }, { status: 500 }),
    );
    expect(error).toBeInstanceOf(Error);
    expect(isPluginApiMissing(error)).toBe(false);
  });

  it("keeps the HTTP status on the error, with the API's own message", async () => {
    for (const status of [401, 409, 502]) {
      const error = await failedOverviewRequest(async () =>
        Response.json({ error: "Paused." }, { status }),
      );
      expect(error).toMatchObject({ message: "Paused.", name: "Error" });
      expect(appApiErrorStatus(error)).toBe(status);
    }
    // A request that never reached the API has no status.
    const unreachable = await failedOverviewRequest(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(appApiErrorStatus(unreachable)).toBeUndefined();
  });
});

describe("item types lookup", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("rejects a request the route would refuse, so the form's failure handler gets it, and sends nothing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // A saved override can name a type longer than the route takes.
    const lookup = describeBacklogItemTypes("tracker", "contoso", {
      types: [{ name: "T".repeat(121) }],
    });
    await expect(lookup).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("claiming a bridge call", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("asks once: a lost answer reaches the window as a failure, never as a second claim", async () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", fetchImpl);
    const claim = claimMcpBridgeCall({
      requestId: "call-1",
      turnId: "turn-1",
    }).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await claim).toBeInstanceOf(Error);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("Sync review's import hierarchy", () => {
  it("nests a staged subitem only under the parent of its own connection", () => {
    const candidate = (
      id: string,
      connectionId: string,
      sourceId: string,
      parentSourceId?: string,
    ) =>
      ({
        id,
        source: "azure_devops",
        connectionId,
        sourceId,
        parentSourceId,
        title: id,
      }) as Parameters<typeof buildImportHierarchy>[0][number];

    const hierarchy = buildImportHierarchy([
      candidate("parent-a", "ado-a", "7"),
      candidate("child-a", "ado-a", "8", "7"),
      candidate("child-b", "ado-b", "8", "7"),
    ]);

    expect(
      hierarchy.map(({ item, children }) => [
        item.id,
        children.map((child) => child.id),
      ]),
    ).toEqual([
      ["parent-a", ["child-a"]],
      ["child-b", []],
    ]);
  });
});
