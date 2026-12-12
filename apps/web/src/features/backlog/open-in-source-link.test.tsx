// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  OpenInSourceLink,
  useSourceToolName,
} from "@/features/backlog/open-in-source-link";
import { cachePluginsOverview } from "@/lib/app-api";
import { codeHostOverview } from "../../../tests/fixtures/pull-requests";

const issue = {
  source: "github",
  sourceUrl: "https://github.com/acme/api/issues/12",
};

function IssueLink({ url = issue.sourceUrl }: { url?: string }) {
  return <OpenInSourceLink url={url} toolName={useSourceToolName(issue)} />;
}

afterEach(cleanup);

describe("Open in <tool>", () => {
  it("names the plugin the item came from, GitHub included", () => {
    cachePluginsOverview(codeHostOverview);

    render(<IssueLink />);

    const link = screen.getByRole("link", { name: "Open in GitHub" });
    expect(link.getAttribute("href")).toBe(issue.sourceUrl);
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("shows nothing for a link a browser can't open safely", () => {
    render(<IssueLink url="javascript:alert(1)" />);

    expect(screen.queryByRole("link")).toBeNull();
  });
});
