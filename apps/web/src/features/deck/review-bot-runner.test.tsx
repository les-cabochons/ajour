// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { ReviewBotRunner } from "./review-bot-runner";
import { startPullRequestReview } from "./review-start";

let ready = false;
const pullRequest = (number: number) => ({
  _id: `local-${number}`,
  pluginId: "github",
  pluginName: "GitHub",
  connectionId: "work",
  connectionLabel: "Work",
  viewerLogin: "alex",
  status: "active",
  activeAt: number,
  missingFromSync: false,
  facts: {
    repository: "acme/api",
    number,
    title: `PR ${number}`,
    url: `https://github.com/acme/api/pull/${number}`,
    author: { login: "bob", isBot: false },
    viewerIsAuthor: false,
    state: "open",
    headSha: `head-${number}`,
    repositoryIdentity: { cloneUrls: ["https://github.com/acme/api.git"] },
    reviewRequests: [{ kind: "user", name: "alex", includesViewer: true }],
  },
});
vi.mock("@/lib/local-hooks", () => ({
  useReviewBotState: () => ({
    pullRequests: [pullRequest(2), pullRequest(1)],
    deckDraftReviews: [],
    deckReviewPolicy: [],
    deckReviewBots: [
      {
        pluginId: "github",
        connectionId: "work",
        repository: "acme/api",
        tool: { pluginId: "tools", toolId: "claude" },
        when: "requests",
        then: "draft",
      },
    ],
  }),
}));
vi.mock("@/lib/handoffs", () => ({
  useHandoffs: () => [],
  useHandoffsReady: () => ready,
}));
vi.mock("@/lib/code-host-connections", () => ({
  useCodeHostConnections: () => ({ overview: null }),
}));
vi.mock("@/domain/pull-requests/pull-request-lifecycle", async (original) => ({
  ...(await original<
    typeof import("@/domain/pull-requests/pull-request-lifecycle")
  >()),
  selectVisiblePullRequests: (items: unknown[]) => items,
}));
vi.mock("./review-start", async (original) => ({
  ...(await original<typeof import("./review-start")>()),
  startPullRequestReview: vi.fn(async () => ({ id: "h1" })),
}));

beforeEach(() => {
  ready = false;
  window.ajourDesktop = {} as typeof window.ajourDesktop;
});
afterEach(() => {
  delete (window as { ajourDesktop?: unknown }).ajourDesktop;
  vi.mocked(startPullRequestReview).mockClear();
});

it("waits for the list of handoffs, then reviews the longest waiting request as the bot (#987)", async () => {
  const view = render(<ReviewBotRunner />);
  expect(startPullRequestReview).not.toHaveBeenCalled();

  ready = true;
  view.rerender(<ReviewBotRunner />);
  await waitFor(() => expect(startPullRequestReview).toHaveBeenCalledTimes(1));
  expect(startPullRequestReview).toHaveBeenCalledWith(
    expect.objectContaining({
      head: "head-1",
      tool: { pluginId: "tools", toolId: "claude" },
      bot: true,
    }),
  );
  view.unmount();
});
