// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SourceItem } from "@/domain/backlog/source-items";
import { WorkItemReferenceLink } from "@/features/backlog/work-item-reference";
import { cachePluginsOverview } from "@/lib/app-api";
import { codeHostOverview } from "../../../tests/fixtures/pull-requests";

const story: SourceItem = {
  source: "github",
  connectionId: "c1",
  sourceId: "STORY-1",
  externalId: "acme/api#1",
  sourceUrl: "https://github.com/acme/api/issues/1",
  title: "Undo a cell edit",
  workItemType: "Issue",
  assignedTo: "Maya Chen",
};

afterEach(cleanup);

describe("a source item reference", () => {
  it("opens the item in its tool, says so in its name, and shows the owner's initials", () => {
    cachePluginsOverview(codeHostOverview);

    render(
      <WorkItemReferenceLink reference={{ kind: "source", item: story }} />,
    );

    const link = screen.getByRole("link", {
      name: "Undo a cell edit, opens in GitHub",
    });
    expect(link.getAttribute("href")).toBe(story.sourceUrl);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.textContent).toContain("MC");
  });

  it("shows no initials when no one is assigned", () => {
    cachePluginsOverview(codeHostOverview);
    const { assignedTo: _owner, ...unassigned } = story;

    render(
      <WorkItemReferenceLink
        reference={{ kind: "source", item: unassigned }}
      />,
    );

    const link = screen.getByRole("link", {
      name: "Undo a cell edit, opens in GitHub",
    });
    expect(link.textContent).toBe("Undo a cell edit");
  });

  it("shows its title without a link when it has no URL a browser can open", () => {
    render(
      <WorkItemReferenceLink
        reference={{
          kind: "source",
          item: { ...story, sourceUrl: undefined },
        }}
      />,
    );

    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Undo a cell edit")).toBeTruthy();
  });
});
