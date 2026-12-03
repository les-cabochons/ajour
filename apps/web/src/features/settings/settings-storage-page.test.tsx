// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import type { DeckCacheStorage } from "@ajour/shared/deck";
import { Toaster } from "@/components/ui/toast";
import * as api from "@/lib/app-api";
import {
  installDomShims,
  renderRoutes,
  stubNarrowView,
} from "@/test-support/dom";
import { SettingsStoragePage } from "./settings-storage-page";

/*
 * Settings › Storage (#781): the size of Deck's content cache and its cap,
 * a new cap, Clear cache, and the clone folders Deck kept. The local API
 * module is mocked.
 */

vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-api")>()),
  clearDeckCache: vi.fn(),
  clearDeckReviewClones: vi.fn(),
  getDeckCacheStorage: vi.fn(),
  openDeckReviewClonesFolder: vi.fn(),
  openKeptDeckCloneFolders: vi.fn(),
  saveDeckCacheCap: vi.fn(),
  saveDeckReviewClonesCap: vi.fn(),
}));

beforeAll(installDomShims);

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const USED: DeckCacheStorage = {
  sizeBytes: 312.4 * MB,
  capBytes: GB,
  entryCount: 14,
  pendingRemovalCount: 0,
  keptCloneFolderCount: 0,
  reviewClones: { count: 0, sizeBytes: 0, capBytes: 10 * GB },
};

beforeEach(() => {
  vi.mocked(api.getDeckCacheStorage).mockResolvedValue(USED);
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function chooseLimit(label: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "Size limit" }));
  const option = await screen.findByRole("option", { name: label });
  fireEvent.keyDown(option, { key: "Enter" });
  fireEvent.click(option);
  await act(async () => {});
}

const renderPage = async () => {
  await renderRoutes({
    routes: {
      "/": () => (
        <>
          <SettingsStoragePage />
          <Toaster />
        </>
      ),
    },
  });
  await act(async () => {});
};

it("shows how much the content cache holds, of its cap", async () => {
  await renderPage();

  expect(screen.getByRole("heading", { name: "Content cache" })).toBeTruthy();
  expect(screen.getByText("312.4 MB of 1 GB")).toBeTruthy();
  expect(screen.getByText("14 versions of pull requests.")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Size limit" }).textContent).toBe(
    "1 GB",
  );
});

it("saves a new size limit, and shows what eviction left", async () => {
  vi.mocked(api.saveDeckCacheCap).mockResolvedValue({
    sizeBytes: 240 * MB,
    capBytes: 250 * MB,
    entryCount: 9,
    pendingRemovalCount: 0,
    keptCloneFolderCount: 0,
    reviewClones: USED.reviewClones,
  });
  await renderPage();

  await chooseLimit("250 MB");

  expect(api.saveDeckCacheCap).toHaveBeenCalledWith(250 * MB);
  expect(screen.getByText("240.0 MB of 250 MB")).toBeTruthy();
  expect(screen.getByText("9 versions of pull requests.")).toBeTruthy();
});

it("keeps the saved limit when a save fails, and says so", async () => {
  vi.mocked(api.saveDeckCacheCap).mockRejectedValue(new Error("Offline."));
  await renderPage();

  await chooseLimit("5 GB");

  expect(api.saveDeckCacheCap).toHaveBeenCalledTimes(1);
  expect(
    (await screen.findAllByText("Couldn't save the size limit")).length,
  ).toBeGreaterThan(0);
  expect(screen.getByRole("combobox", { name: "Size limit" }).textContent).toBe(
    "1 GB",
  );
});

it("clears the cache", async () => {
  vi.mocked(api.clearDeckCache).mockResolvedValue({
    sizeBytes: 0,
    capBytes: GB,
    entryCount: 0,
    pendingRemovalCount: 0,
    keptCloneFolderCount: 0,
    reviewClones: USED.reviewClones,
  });
  await renderPage();

  fireEvent.click(screen.getByRole("button", { name: "Clear cache" }));
  await act(async () => {});

  expect(api.clearDeckCache).toHaveBeenCalledTimes(1);
  expect(screen.getByText("0 B of 1 GB")).toBeTruthy();
  expect(screen.getByText("Nothing cached.")).toBeTruthy();
  expect((await screen.findAllByText("Cache cleared")).length).toBeGreaterThan(
    0,
  );
});

it("says calmly what a clear left, while another program holds its files", async () => {
  vi.mocked(api.clearDeckCache).mockResolvedValue({
    sizeBytes: 247,
    capBytes: GB,
    entryCount: 1,
    pendingRemovalCount: 1,
    keptCloneFolderCount: 0,
    reviewClones: USED.reviewClones,
  });
  await renderPage();
  expect(screen.queryByRole("status")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Clear cache" }));
  await act(async () => {});

  expect(screen.getByText("247 B of 1 GB")).toBeTruthy();
  expect(screen.getByText("1 version of pull requests.")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe(
    "Some cached files are in use by another program. Ajour removes them later.",
  );
  expect(screen.queryByText("Cache cleared")).toBeNull();
});

it("says so when the local API can't read the cache, with nothing to set", async () => {
  vi.mocked(api.getDeckCacheStorage).mockRejectedValue(new Error("Offline."));
  await renderPage();

  expect(screen.getByRole("alert").textContent).toBe(
    "Couldn't read the content cache.",
  );
  expect(
    (screen.getByRole("button", { name: "Clear cache" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  // The Used row keeps its two lines, so nothing moves once it reads.
  expect(
    screen.getByText("Used").closest(".settings-row")?.textContent,
  ).toContain("—");
  // No limit is chosen, and the select can't open.
  const limit = screen.getByRole("combobox", { name: "Size limit" });
  expect(limit.textContent).toBe("—");
  expect(
    limit.hasAttribute("disabled") ||
      limit.getAttribute("aria-disabled") === "true" ||
      limit.hasAttribute("data-disabled"),
  ).toBe(true);
});

it("says how many clone folders Deck kept, and opens their folder", async () => {
  vi.mocked(api.getDeckCacheStorage).mockResolvedValue({
    ...USED,
    keptCloneFolderCount: 2,
  });
  vi.mocked(api.openKeptDeckCloneFolders).mockResolvedValue({ ok: true });
  await renderPage();

  const row = screen.getByText("Clone folders kept").closest(".settings-row");
  expect(row?.textContent).toContain(
    "2 folders of local clone checkouts that hold files of yours, or that no clone could check. Ajour never deletes them.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
  await act(async () => {});

  expect(api.openKeptDeckCloneFolders).toHaveBeenCalledTimes(1);
});

it("says so when the kept clone folders can't be shown", async () => {
  vi.mocked(api.getDeckCacheStorage).mockResolvedValue({
    ...USED,
    keptCloneFolderCount: 1,
  });
  vi.mocked(api.openKeptDeckCloneFolders).mockRejectedValue(
    new Error("Not the desktop app."),
  );
  await renderPage();
  expect(
    screen.getByText("Clone folders kept").closest(".settings-row")
      ?.textContent,
  ).toContain("1 folder of local clone checkouts");

  fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
  await act(async () => {});

  expect(
    (await screen.findAllByText("Couldn't open the folder")).length,
  ).toBeGreaterThan(0);
});

it("shows no kept clone folders row when there are none", async () => {
  await renderPage();

  expect(screen.queryByText("Clone folders kept")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open folder" })).toBeNull();
});

describe("review clones (#1005)", () => {
  const CLONES = { count: 2, sizeBytes: 1.5 * GB, capBytes: 10 * GB };

  it("shows how many repositories Ajour cloned for reviews, of their own limit", async () => {
    vi.mocked(api.getDeckCacheStorage).mockResolvedValue({
      ...USED,
      reviewClones: CLONES,
    });
    await renderPage();

    expect(screen.getByRole("heading", { name: "Review clones" })).toBeTruthy();
    expect(screen.getByText("1.5 GB of 10 GB")).toBeTruthy();
    expect(screen.getByText("2 repositories cloned for reviews.")).toBeTruthy();
    // The content cache keeps its own limit.
    expect(
      screen.getByRole("combobox", { name: "Review clones size limit" })
        .textContent,
    ).toBe("10 GB");
    expect(
      screen.getByRole("combobox", { name: "Size limit" }).textContent,
    ).toBe("1 GB");
  });

  it("saves their own limit", async () => {
    vi.mocked(api.getDeckCacheStorage).mockResolvedValue({
      ...USED,
      reviewClones: CLONES,
    });
    vi.mocked(api.saveDeckReviewClonesCap).mockResolvedValue({
      ...USED,
      reviewClones: { ...CLONES, capBytes: 50 * GB },
    });
    await renderPage();

    fireEvent.click(
      screen.getByRole("combobox", { name: "Review clones size limit" }),
    );
    const option = await screen.findByRole("option", { name: "50 GB" });
    fireEvent.keyDown(option, { key: "Enter" });
    fireEvent.click(option);
    await act(async () => {});

    expect(api.saveDeckReviewClonesCap).toHaveBeenCalledWith(50 * GB);
    expect(api.saveDeckCacheCap).not.toHaveBeenCalled();
    expect(screen.getByText("1.5 GB of 50 GB")).toBeTruthy();
  });

  it("deletes the clones and opens their folder", async () => {
    vi.mocked(api.getDeckCacheStorage).mockResolvedValue({
      ...USED,
      reviewClones: CLONES,
    });
    vi.mocked(api.clearDeckReviewClones).mockResolvedValue(USED);
    vi.mocked(api.openDeckReviewClonesFolder).mockResolvedValue({ ok: true });
    await renderPage();

    fireEvent.click(screen.getByRole("button", { name: "Open clones folder" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete clones" }));
    await act(async () => {});

    expect(api.openDeckReviewClonesFolder).toHaveBeenCalledTimes(1);
    expect(api.clearDeckReviewClones).toHaveBeenCalledTimes(1);
    expect(screen.getByText("No clones.")).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Delete clones",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

it("works in the narrow view", async () => {
  stubNarrowView(true);
  await renderPage();

  expect(screen.getByText("312.4 MB of 1 GB")).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Size limit" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Clear cache" })).toBeTruthy();
});
