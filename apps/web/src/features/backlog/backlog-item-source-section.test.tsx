// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginsOverview } from "@ajour/shared";
import type { LocalWorkItem } from "@/domain/local-state";
import {
  BacklogItemSourceSection,
  SourceSection,
} from "@/features/backlog/backlog-item-source-section";
import { cachePluginsOverview } from "@/lib/app-api";
import { updateBacklogItemCards } from "@/lib/backlog-item-cards";
import { installDomShims } from "@/test-support/dom";
import { codeHostOverview } from "../../../tests/fixtures/pull-requests";

const refreshBacklog = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/features/backlog/backlog-refresh-workflow", async (original) => ({
  ...(await original<object>()),
  refreshBacklog,
}));

const now = Date.UTC(2026, 10, 8, 14, 0);

const billet: LocalWorkItem = {
  _id: "w1",
  createdAt: now - 86_400_000,
  title: "Billet #11017098 - Réserver un lot",
  status: "active",
  source: "tracker",
  sourceId: "https://tracker.example/items/331150",
  sourceUrl: "https://tracker.example/items/331150",
  sourceExternalId: "331150",
  sourceConnectionId: "c1",
  sourceConnectionLabel: "Work",
  sourceProjectName: "Oliva Horticulture",
  sourceWorkItemType: "Billet",
  sourceStatusLabel: "Active",
  sourceSyncedAt: now - 5 * 60_000,
  assignee: { id: "p1", displayName: "Alex Trépanier" },
};

function renderSection(item: LocalWorkItem, open = true) {
  return render(
    <SourceSection
      item={item}
      pluginName="Tracker"
      pluginIconSvg="<svg/>"
      now={now}
      open={open}
      onOpenChange={() => {}}
    />,
  );
}

/** The overview with the item's plugin, "Tracker", and its connection c1. */
function trackerOverview(): PluginsOverview {
  const overview = structuredClone(codeHostOverview);
  const group = overview.connectionGroups[0]!;
  group.plugin = {
    ...group.plugin,
    id: "tracker",
    displayName: "Tracker",
    capabilities: { connector: {} },
  };
  group.connections = [
    { ...group.connections[0]!, id: "c1", pluginId: "tracker", label: "Work" },
  ];
  overview.plugins = [group.plugin];
  return overview;
}

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  updateBacklogItemCards({ sourceOpen: true });
  refreshBacklog.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a synced item's source section", () => {
  it("is titled by the source project and lists the source's rows", () => {
    renderSection(billet);

    expect(
      screen.getByRole("button", { name: "Oliva Horticulture" }),
    ).toBeTruthy();
    const terms = screen.getAllByRole("term").map((dt) => dt.textContent);
    expect(terms).toEqual([
      "ID",
      "Type",
      "State",
      "Assigned to",
      "Connection",
      "Synced",
    ]);
    expect(screen.getByText("Billet")).toBeTruthy();
    expect(screen.getByText("Oliva Horticulture")).toBeTruthy();
    expect(screen.getByText("Alex Trépanier")).toBeTruthy();
    expect(screen.getByText("Work")).toBeTruthy();
    expect(screen.getByText("5 min ago")).toBeTruthy();
  });

  it("hides its rows while closed and leaves out what the source does not say", () => {
    renderSection(
      {
        ...billet,
        sourceWorkItemType: undefined,
        assignee: undefined,
        sourceConnectionLabel: undefined,
      },
      false,
    );
    expect(screen.queryByRole("term")).toBeNull();
    cleanup();

    renderSection({
      ...billet,
      sourceWorkItemType: undefined,
      assignee: null,
      sourceConnectionLabel: undefined,
    });
    const terms = screen.getAllByRole("term").map((dt) => dt.textContent);
    expect(terms).toEqual(["ID", "State", "Assigned to", "Synced"]);
    expect(screen.getByText("No one")).toBeTruthy();
  });

  it("shows the source's labels after the assignee, None without any, and no row when the plugin doesn't say", () => {
    renderSection({
      ...billet,
      labels: [{ name: "ready-for-agent", color: "0e8a16" }, { name: "bug" }],
    });
    const terms = screen.getAllByRole("term").map((dt) => dt.textContent);
    expect(terms).toEqual([
      "ID",
      "Type",
      "State",
      "Assigned to",
      "Labels",
      "Connection",
      "Synced",
    ]);
    const list = screen.getByRole("list", { name: "Labels" });
    expect(
      Array.from(list.querySelectorAll("li"), (li) => li.textContent),
    ).toEqual(["ready-for-agent", "bug"]);
    cleanup();

    renderSection({ ...billet, labels: [] });
    expect(screen.getByText("None")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Labels" })).toBeNull();
    cleanup();

    renderSection(billet);
    expect(screen.queryByRole("term", { name: "Labels" })).toBeNull();
    expect(screen.queryByText("Labels")).toBeNull();
  });

  it("opens the item in the source from the plugin's icon and the number", () => {
    renderSection(billet);

    const link = screen.getByRole("link", { name: "Open 331150 in Tracker" });
    expect(link.getAttribute("href")).toBe(
      "https://tracker.example/items/331150",
    );
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.textContent).toBe("331150");
    expect(link.querySelector(".backlog-task-source-icon")).not.toBeNull();
    cleanup();

    // Without a link from the plugin, the number stays plain text. Closed,
    // so the ID row's copy of the number is not on screen.
    renderSection({ ...billet, sourceUrl: undefined }, false);
    expect(screen.queryByRole("link")).toBeNull();
    expect(
      screen.getByText("331150", { selector: "[data-slot=value]" }),
    ).toBeTruthy();
  });

  it("still opens an item synced before Ajour kept its number, from its link", () => {
    renderSection({ ...billet, sourceExternalId: undefined }, false);

    expect(
      screen
        .getByRole("link", { name: "Open 331150 in Tracker" })
        .getAttribute("href"),
    ).toBe("https://tracker.example/items/331150");
  });

  it("copies the number", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    renderSection(billet);

    fireEvent.click(screen.getByRole("button", { name: "Copy ID" }));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("331150"));
  });
});

describe("the section on the item page and in the peek", () => {
  it("shows nothing for a manual item", () => {
    cachePluginsOverview(trackerOverview());
    render(
      <BacklogItemSourceSection
        item={{ ...billet, source: "manual", sourceExternalId: undefined }}
      />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("term")).toBeNull();
  });

  it("takes its title from the source project, else from the plugin, else from the connection's label", () => {
    const withoutProject = { ...billet, sourceProjectName: undefined };
    cachePluginsOverview(trackerOverview());
    render(<BacklogItemSourceSection item={billet} />);
    expect(
      screen.getByRole("button", { name: "Oliva Horticulture" }),
    ).toBeTruthy();
    cleanup();

    render(<BacklogItemSourceSection item={withoutProject} />);
    expect(screen.getByRole("button", { name: "Tracker" })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Open 331150 in Tracker" }),
    ).toBeTruthy();
    cleanup();

    cachePluginsOverview({ ...trackerOverview(), plugins: [] });
    render(<BacklogItemSourceSection item={withoutProject} />);
    expect(screen.getByRole("button", { name: "Work" })).toBeTruthy();
  });

  it("stays closed on the next mount once the user closes it", () => {
    cachePluginsOverview(trackerOverview());
    const first = render(<BacklogItemSourceSection item={billet} />);
    expect(screen.getAllByRole("term").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Oliva Horticulture" }));
    expect(screen.queryByRole("term")).toBeNull();
    first.unmount();

    render(<BacklogItemSourceSection item={billet} />);
    expect(screen.queryByRole("term")).toBeNull();
    expect(
      JSON.parse(window.localStorage.getItem("ajour.backlog-item-cards")!),
    ).toMatchObject({ sourceOpen: false });
  });

  it("refreshes this item alone from its Synced row", () => {
    cachePluginsOverview(trackerOverview());
    render(<BacklogItemSourceSection item={billet} />);

    fireEvent.click(screen.getByRole("button", { name: "Refresh item" }));

    expect(refreshBacklog).toHaveBeenCalledWith({
      source: {
        pluginId: "tracker",
        connectionId: "c1",
        sourceId: "https://tracker.example/items/331150",
        syncedAt: billet.sourceSyncedAt,
      },
    });
  });
});
