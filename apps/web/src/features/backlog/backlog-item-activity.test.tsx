// @vitest-environment jsdom
import type { BacklogItemActivityResult } from "@ajour/shared";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_LIMIT,
  BacklogItemActivity,
} from "@/features/backlog/backlog-item-activity";
import { MCP_WRITES_STORAGE_KEY, recordMcpWrite } from "@/lib/mcp-writes";
import { installDomShims } from "@/test-support/dom";

/*
 * The peek's Activity (#1086): fetched from the item's plugin when the peek
 * opens, never stored, with Ajour's MCP writes marked "via Ajour MCP" and
 * other changes naming who made them in the tracker.
 */

const source = {
  pluginId: "azure_devops",
  connectionId: "ado-1",
  sourceId: "4123",
};

const answer: BacklogItemActivityResult = {
  viewer: { id: "me", displayName: "Me" },
  changes: [
    {
      id: "3",
      kind: "state",
      at: "2026-12-12T10:00:20Z",
      actor: { id: "me", displayName: "Me" },
      from: "Active",
      to: "Resolved",
    },
    {
      id: "2",
      kind: "assignee",
      at: "2026-12-11T09:00:00Z",
      actor: { id: "ana", displayName: "Ana Lopez" },
      to: "Me",
    },
    {
      id: "1",
      kind: "created",
      at: "2026-12-10T09:00:00Z",
      actor: { id: "ana", displayName: "Ana Lopez" },
    },
  ],
};

const fetchMock = vi.fn(async () => Response.json(answer));

beforeEach(() => {
  installDomShims();
  window.localStorage.clear();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the peek's Activity", () => {
  it("is fetched from the item's plugin as it opens, newest first, with who made each change", async () => {
    render(<BacklogItemActivity itemId="item-1" source={source} />);

    const list = await screen.findByRole("list", { name: "Activity" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Moved from Active to Resolved"),
      expect.stringContaining("Assigned to Me"),
      expect.stringContaining("Created"),
    ]);
    expect(rows[0]!.textContent).toContain("Me");
    expect(rows[1]!.textContent).toContain("Ana Lopez");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining(
        "/api/plugins/azure_devops/connections/ado-1/activity",
      ),
      expect.objectContaining({
        body: JSON.stringify({ sourceId: "4123", limit: ACTIVITY_LIMIT }),
      }),
    );
  });

  it("marks a change Ajour's MCP server made with its agent", async () => {
    recordMcpWrite({
      itemId: "item-1",
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceId: "4123",
      changes: ["state"],
      values: { state: { from: "Active", to: "Resolved" } },
      client: "Claude Code",
      at: Date.parse("2026-12-12T10:00:00Z"),
    });

    render(<BacklogItemActivity itemId="item-1" source={source} />);

    const list = await screen.findByRole("list", { name: "Activity" });
    const [moved, assigned] = within(list).getAllByRole("listitem");
    expect(moved!.textContent).toContain("Claude Code via Ajour MCP");
    expect(assigned!.textContent).not.toContain("via Ajour MCP");
  });

  it("stores nothing, so opening it again fetches again", async () => {
    const first = render(
      <BacklogItemActivity itemId="item-1" source={source} />,
    );
    await screen.findByRole("list", { name: "Activity" });
    first.unmount();
    render(<BacklogItemActivity itemId="item-1" source={source} />);
    await screen.findByRole("list", { name: "Activity" });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const stored = Array.from(
      { length: window.localStorage.length },
      (_, index) => window.localStorage.key(index)!,
    );
    expect(stored.filter((key) => key !== MCP_WRITES_STORAGE_KEY)).toEqual([]);
    expect(
      stored.map((key) => window.localStorage.getItem(key)).join(""),
    ).not.toContain("Resolved");
  });

  it("says when there's nothing yet, and offers Retry after a failed read", async () => {
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ error: "Azure DevOps is down." }, { status: 502 }),
    );
    fetchMock.mockImplementationOnce(async () =>
      Response.json({ viewer: answer.viewer, changes: [] }),
    );

    render(<BacklogItemActivity itemId="item-1" source={source} />);

    expect(
      (await screen.findByText(/Activity couldn't load/)).textContent,
    ).toContain("Azure DevOps is down.");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("No state or assignee changes yet."),
    ).toBeTruthy();
  });
});
