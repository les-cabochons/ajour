import { afterEach, describe, expect, it, vi } from "vitest";

const KEY = "ajour.needs-you-since";

/** A fresh module over a fake window whose storage starts with `stored`. */
async function load(stored?: string) {
  vi.resetModules();
  const values = new Map<string, string>();
  if (stored !== undefined) values.set(KEY, stored);
  const storageListeners: ((event: { key: string | null }) => void)[] = [];
  let readsFail = false;
  const setItem = vi.fn(
    (key: string, value: string) => void values.set(key, value),
  );
  vi.stubGlobal("window", {
    addEventListener: (
      type: string,
      listener: (event: { key: string | null }) => void,
    ) => {
      if (type === "storage") storageListeners.push(listener);
    },
    removeEventListener: vi.fn(),
    localStorage: {
      getItem: (key: string) => {
        if (readsFail) throw new Error("SecurityError");
        return values.get(key) ?? null;
      },
      setItem,
    },
  });
  const since = await import("@/lib/needs-you-since");
  return {
    ...since,
    setItem,
    stored: () => JSON.parse(values.get(KEY) ?? "null") as unknown,
    /** Storage stops answering reads, as under strict privacy settings. */
    failReads() {
      readsFail = true;
    },
    /** Another window writes the waits and announces it. */
    otherWindowWrites(value: string) {
      values.set(KEY, value);
      storageListeners.forEach((listener) => listener({ key: KEY }));
    },
  };
}

describe("when each item with the user started waiting", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads only the times it can trust, and nothing from unreadable storage", async () => {
    expect(
      (
        await load(JSON.stringify({ a: 1000, b: "1000", c: null, d: 2000 }))
      ).getWaitingSince(),
    ).toEqual({ a: 1000, d: 2000 });
    for (const stored of ["{", "[1]", "42", "null"]) {
      expect((await load(stored)).getWaitingSince()).toEqual({});
    }
  });

  it("starts a new item's wait now, keeps a waiting one's, and forgets one that left", async () => {
    const since = await load(JSON.stringify({ kept: 1000, left: 2000 }));

    since.recordNeedsYou(["kept", "new"], 5000);

    expect(since.getWaitingSince()).toEqual({ kept: 1000, new: 5000 });
    expect(since.stored()).toEqual({ kept: 1000, new: 5000 });
  });

  it("writes nothing while the same items wait", async () => {
    const since = await load(JSON.stringify({ a: 1000, b: 2000 }));

    since.recordNeedsYou(["b", "a"], 9000);

    expect(since.setItem).not.toHaveBeenCalled();
    expect(since.getWaitingSince()).toEqual({ a: 1000, b: 2000 });
  });

  it("follows another window's record, and tells its readers", async () => {
    const since = await load(JSON.stringify({ a: 1000 }));
    since.getWaitingSince();
    const reader = vi.fn();
    since.subscribeWaitingSince(reader);

    since.otherWindowWrites(JSON.stringify({ a: 1000, b: 3000 }));

    expect(reader).toHaveBeenCalled();
    expect(since.getWaitingSince()).toEqual({ a: 1000, b: 3000 });
  });

  it("keeps the waits it knows when storage can't be read", async () => {
    const since = await load(JSON.stringify({ a: 1000 }));
    since.getWaitingSince();
    since.failReads();

    since.recordNeedsYou(["a", "b"], 5000);

    expect(since.getWaitingSince()).toEqual({ a: 1000, b: 5000 });
  });
});
