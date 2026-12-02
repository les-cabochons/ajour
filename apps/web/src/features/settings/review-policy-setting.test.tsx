// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import { ReviewPolicySetting } from "./review-policy-setting";
import { localStore } from "@/lib/local-store";
import { readDeckReviewFacts } from "@/lib/app-api";

vi.mock("@/lib/local-hooks", () => ({
  useLocalState: () => ({
    deckReviewPolicy: [],
    pullRequests: [
      {
        _id: "pr-219",
        pluginId: "github",
        connectionId: "work",
        missingFromSync: false,
        facts: {
          repository: "acme/web",
          number: 219,
          title: "Bump vite",
          state: "open",
          headSha: "abc",
          baseRef: "main",
          checks: "success",
          author: { login: "dependabot", isBot: true },
        },
      },
    ],
  }),
}));
vi.mock("@/lib/local-store", () => ({
  localStore: { setReviewPolicy: vi.fn() },
}));
vi.mock("@/lib/app-api", () => ({
  readDeckReviewFacts: vi.fn(async () => ({
    kinds: ["dependencies"],
    risks: [],
    paths: ["package.json"],
    changedLines: 12,
  })),
}));
installDomShims();

it("builds a rule from checks, an outcome and SOP instructions, saves it, and tests it against a pull request (#986)", async () => {
  const view = await renderRoutes({
    routes: { "/": () => <ReviewPolicySetting /> },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
  const rule = screen.getByRole("group", { name: "Rule 1" });
  fireEvent.click(within(rule).getByRole("button", { name: "Add check" }));
  // A new check is on the repository; this one reads the author.
  fireEvent.change(
    within(rule).getByRole("textbox", { name: "Rule 1's 1 check's values" }),
    { target: { value: "acme/web" } },
  );
  fireEvent.change(
    within(rule).getByRole("textbox", { name: "Rule 1's instructions" }),
    { target: { value: "You MUST read the changelog." } },
  );
  expect(within(rule).getByText("MUST").tagName).toBe("STRONG");

  fireEvent.click(screen.getByRole("button", { name: "Save policy" }));
  expect(localStore.setReviewPolicy).toHaveBeenCalledWith([
    expect.objectContaining({
      when: [{ kind: "repository", values: ["acme/web"] }],
      instructions: "You MUST read the changelog.",
    }),
  ]);

  const picker = screen.getByRole("combobox", {
    name: "Test against a pull request",
  });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "Bump" } });
  fireEvent.keyDown(picker, { key: "Enter" });
  await waitFor(() => expect(screen.getByText("Matches rule 1.")).toBeTruthy());
  expect(readDeckReviewFacts).toHaveBeenCalledWith({
    pullRequest: expect.stringContaining("acme/web"),
    head: "abc",
  });
  // No MAY approve rule: the bot approves nothing.
  expect(
    screen.getByText(/Approve not allowed · Request changes allowed/),
  ).toBeTruthy();
  expect(
    screen.getByLabelText("Instructions the bot would get").textContent,
  ).toBe("Constraints:\n- You MUST read the changelog.");
  view.unmount();
});
