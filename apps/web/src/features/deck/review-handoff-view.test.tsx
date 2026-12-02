// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";
import { AppApiError, startReviewHandoff } from "@/lib/app-api";
import { upsertHandoff } from "@/lib/handoffs";
import { ReviewHandoffView } from "./review-handoff-view";

const seen = new Set<string>();
vi.mock("@/lib/handoff-tools", () => ({
  useHandoffTools: () => [
    {
      key: "tools:claude",
      pluginId: "tools",
      toolId: "claude",
      label: "Claude Code",
      iconSvg: "<svg/>",
      available: true,
      followsState: true,
      enabled: true,
    },
  ],
  useLastHandoffTool: () => undefined,
  setLastHandoffTool: vi.fn(),
  hasSeenHandoffNotice: (key: string) => seen.has(key),
  markHandoffNoticeSeen: (key: string) => seen.add(key),
}));
vi.mock("@/lib/handoffs", () => ({
  useHandoffs: () => [],
  upsertHandoff: vi.fn(),
}));
vi.mock("@/lib/local-hooks", () => ({
  useLocalState: () => ({ deckReviewPolicy: [] }),
}));
vi.mock("@/features/backlog/handoff-workflow", () => ({
  openHandoffThread: vi.fn(),
}));
vi.mock("@/lib/app-api", async (original) => ({
  AppApiError: (await original<typeof import("@/lib/app-api")>()).AppApiError,
  getHandoffTemplates: vi.fn(),
  readDeckReviewFacts: vi.fn(),
  startReviewHandoff: vi.fn(),
}));
installDomShims();

const pullRequest = {
  _id: "local-482",
  pluginId: "github",
  connectionId: "work",
  facts: {
    repository: "acme/billing-api",
    number: 482,
    title: "Retry failed syncs per user",
    url: "https://github.com/acme/billing-api/pull/482",
    author: { login: "bob", isBot: false },
    headSha: "a41c9e2f0d",
    baseRef: "main",
    headRef: "feature/retry",
  },
} as unknown as LocalPullRequest;
const clone = {
  repositoryIdentity: {
    cloneUrls: ["https://github.com/acme/billing-api.git"],
  },
};

beforeEach(() => {
  seen.clear();
  vi.mocked(startReviewHandoff).mockReset();
});

async function render(onChooseClone = vi.fn()) {
  return renderRoutes({
    routes: {
      "/": () => (
        <ReviewHandoffView
          pullRequest={pullRequest}
          head="a41c9e2f0d"
          clone={clone}
          records={[]}
          drafts={[]}
          onShowDraft={vi.fn()}
          onChooseClone={onChooseClone}
        />
      ),
    },
  });
}

it("says once what a tool receives, then starts the review at the head on the page (#985)", async () => {
  vi.mocked(startReviewHandoff).mockResolvedValue({ id: "h1" } as never);
  const view = await render();
  expect(
    screen.getByText(/pr-482 at a41c9e2, in your clone of billing-api/),
  ).toBeTruthy();

  fireEvent.click(
    screen.getByRole("button", { name: "Review with Claude Code" }),
  );
  const notice = screen.getByRole("alertdialog", {
    name: "Review with Claude Code",
  });
  expect(notice.textContent).toContain("sends them to its model provider");
  fireEvent.click(screen.getByRole("button", { name: "Review" }));

  await waitFor(() => expect(upsertHandoff).toHaveBeenCalled());
  expect(startReviewHandoff).toHaveBeenCalledWith({
    pluginId: "tools",
    toolId: "claude",
    pullRequest: expect.stringContaining("acme/billing-api"),
    head: "a41c9e2f0d",
    facts: {
      title: "Retry failed syncs per user",
      url: "https://github.com/acme/billing-api/pull/482",
      author: "bob",
      branch: "feature/retry",
      base: "main",
    },
    clone,
  });

  // The second review with the tool asks nothing.
  fireEvent.click(
    screen.getByRole("button", { name: "Review with Claude Code" }),
  );
  await waitFor(() => expect(startReviewHandoff).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  view.unmount();
});

it("says Ajour may be cloning the repository when the start runs long (#1005)", async () => {
  seen.add("review:tools:claude");
  vi.mocked(startReviewHandoff).mockReturnValue(new Promise(() => undefined));
  const view = await render(vi.fn());
  fireEvent.click(
    screen.getByRole("button", { name: "Review with Claude Code" }),
  );
  expect((await screen.findByRole("status")).textContent).toBe(
    "Starting the review…",
  );
  await waitFor(
    () =>
      expect(screen.getByRole("status").textContent).toContain(
        "Ajour clones it the first time",
      ),
    { timeout: 6_000 },
  );
  view.unmount();
});

it("offers to choose the clone when the review needs it", async () => {
  seen.add("review:tools:claude");
  vi.mocked(startReviewHandoff).mockRejectedValue(
    new AppApiError("Choose your clone of billing-api first.", 409, undefined, {
      cloneNotChosen: true,
    }),
  );
  const onChooseClone = vi.fn();
  const view = await render(onChooseClone);
  fireEvent.click(
    screen.getByRole("button", { name: "Review with Claude Code" }),
  );
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(
    "Choose your clone of billing-api first.",
  );
  fireEvent.click(screen.getByRole("button", { name: "Choose your clone…" }));
  expect(onChooseClone).toHaveBeenCalled();
  view.unmount();
});
