// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import {
  HandoffTemplateEditor,
  PluginHandoffTemplates,
} from "./handoff-template-editor";
import { handoffTemplateDefaults } from "@ajour/shared/handoff-templates";
import { listRepositoryFolders } from "@/lib/app-api";
vi.mock("@/lib/local-hooks", () => ({
  useLocalState: () => ({
    projects: [
      { _id: "p1", name: "First" },
      { _id: "p2", name: "Second" },
    ],
    workItems: [
      { _id: "one", projectId: "p1", title: "First item" },
      { _id: "two", projectId: "p2", title: "Second item" },
      {
        _id: "epic",
        projectId: "p1",
        title: "Epic",
        sourceId: "src-epic",
        sourceExternalId: "PAY-1",
      },
      {
        _id: "sub",
        projectId: "p1",
        title: "Synced subitem",
        parentSourceId: "src-epic",
      },
    ],
  }),
}));
vi.mock("@/lib/app-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/app-api")>()),
  getHandoffTemplates: vi.fn(async () => ({
    prompt: "{{repo.name}}",
    title: "T",
    branch: "",
  })),
  saveHandoffTemplates: vi.fn(),
  listRepositoryFolders: vi.fn(async () => [
    { id: "folder", name: "Chosen repo", lastUsedAt: 1 },
  ]),
}));
installDomShims();
it("previews a chosen item, inserts a slot at the caret and reports save errors", async () => {
  const save = vi.fn().mockRejectedValue(new Error("Save refused"));
  const view = await renderRoutes({
    routes: {
      "/": () => (
        <HandoffTemplateEditor
          initial={handoffTemplateDefaults()}
          items={[
            {
              id: "a",
              label: "PAY-12 Fix",
              context: {
                item: { key: "PAY-12", title: "Fix", url: "", type: "Bug" },
                projectName: "Project",
                repoName: "Repo",
              },
            },
          ]}
          onSave={save}
        />
      ),
    },
  });
  expect(
    screen.queryByRole("button", { name: "Preview PAY-12 Fix" }),
  ).toBeNull();
  const picker = screen.getByRole("combobox", { name: "Preview item" });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "PAY-12" } });
  fireEvent.keyDown(picker, { key: "Enter" });
  expect(screen.getByLabelText("Title preview").textContent).toBe(
    "[PAY-12] Fix",
  );
  const title = screen.getByLabelText("Title template");
  if (!(title instanceof HTMLInputElement))
    throw new Error("Expected a single-line title input");
  fireEvent.focus(title);
  title.setSelectionRange(0, 0);
  fireEvent.click(screen.getByRole("button", { name: "Insert item.type" }));
  expect(screen.getByLabelText("Title preview").textContent).toBe(
    "Bug[PAY-12] Fix",
  );
  expect(screen.getByLabelText("Branch template")).toBeInstanceOf(
    HTMLInputElement,
  );
  fireEvent.change(screen.getByLabelText("Branch template"), {
    target: { value: "bad branch" },
  });
  expect(screen.getByRole("alert").textContent).toContain("branch template");
  fireEvent.change(screen.getByLabelText("Branch template"), {
    target: { value: "" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save templates" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("Save refused"),
  );
  view.unmount();
});

it("loads folders only for the chosen item's project and keeps drafts independent", async () => {
  vi.mocked(listRepositoryFolders).mockClear();
  const view = await renderRoutes({
    routes: { "/": () => <PluginHandoffTemplates pluginId="tool" /> },
  });
  const picker = await screen.findByRole("combobox", { name: "Preview item" });
  expect(listRepositoryFolders).not.toHaveBeenCalled();
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "Second item" } });
  fireEvent.keyDown(picker, { key: "Enter" });
  await waitFor(() =>
    expect(screen.getByLabelText("Prompt preview").textContent).toBe(
      "Chosen repo",
    ),
  );
  expect(listRepositoryFolders).toHaveBeenCalledExactlyOnceWith("p2");
  fireEvent.change(screen.getByLabelText("Title template"), {
    target: { value: "Draft" },
  });
  expect(listRepositoryFolders).toHaveBeenCalledTimes(1);
  view.unmount();
});

it("previews a synced subitem's parent, which it names by source id", async () => {
  const view = await renderRoutes({
    routes: { "/": () => <PluginHandoffTemplates pluginId="tool" /> },
  });
  const picker = await screen.findByRole("combobox", { name: "Preview item" });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "Synced subitem" } });
  fireEvent.keyDown(picker, { key: "Enter" });
  fireEvent.change(screen.getByLabelText("Title template"), {
    target: { value: "{{item.parent.key}} {{item.parent.title}}" },
  });
  expect(screen.getByLabelText("Title preview").textContent).toBe("PAY-1 Epic");
  view.unmount();
});

it("offers the pull request slots in the Review prompt and previews it with a pull request (#983)", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const view = await renderRoutes({
    routes: {
      "/": () => (
        <HandoffTemplateEditor
          initial={{ prompt: "{{item.title}}", title: "T", branch: "" }}
          items={[]}
          pullRequests={[
            {
              id: "pr",
              label: "billing-api#482 Retry",
              context: {
                pullRequest: {
                  id: "deck-482",
                  ref: "billing-api#482",
                  number: 482,
                  title: "Retry",
                  url: "https://github.com/acme/billing-api/pull/482",
                  author: "bob",
                  head: "a41c9e2",
                },
                repoName: "billing-api",
              },
            },
          ]}
          onSave={save}
        />
      ),
    },
  });
  const review = screen.getByLabelText("Review prompt template");
  expect((review as HTMLTextAreaElement).value).toContain("add_draft_comment");
  fireEvent.focus(review);
  expect(
    screen.queryByRole("button", { name: "Insert item.title" }),
  ).toBeNull();
  fireEvent.change(review, { target: { value: "Review " } });
  (review as HTMLTextAreaElement).setSelectionRange(7, 7);
  fireEvent.click(screen.getByRole("button", { name: "Insert pr.ref" }));

  const picker = screen.getByRole("combobox", {
    name: "Preview pull request",
  });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "billing-api" } });
  fireEvent.keyDown(picker, { key: "Enter" });
  expect(screen.getByLabelText("Review prompt preview").textContent).toBe(
    "Review billing-api#482",
  );

  fireEvent.click(screen.getByRole("button", { name: "Save templates" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith({
      prompt: "{{item.title}}",
      title: "T",
      branch: "",
      review: "Review {{pr.ref}}",
    }),
  );
  view.unmount();
});

it("edits the Spec set behind the Item / Spec switch, saving only what the user wrote (#1088)", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  const view = await renderRoutes({
    routes: {
      "/": () => (
        <HandoffTemplateEditor
          initial={{ ...handoffTemplateDefaults(), title: "[{{item.key}}]" }}
          items={[
            {
              id: "pbi",
              label: "AJ-2 Lay out the grid",
              level: "item",
              profilePrompt: "/implement {{item.url}}",
              context: {
                item: {
                  key: "AJ-2",
                  title: "Lay out the grid",
                  url: "u2",
                  type: "PBI",
                },
                projectName: "",
                repoName: "",
              },
            },
            {
              id: "spec",
              label: "AJ-1 Week grid",
              level: "spec",
              profilePrompt: "/implement-spec {{item.url}}",
              context: {
                item: {
                  key: "AJ-1",
                  title: "Week grid",
                  url: "u1",
                  type: "Feature",
                },
                projectName: "",
                repoName: "",
                spec: {
                  items: [
                    { key: "AJ-2", title: "Lay out the grid", url: "u2" },
                  ],
                },
              },
            },
          ]}
          onSave={save}
        />
      ),
    },
  });
  // The Item set is the default; its preview lists only backlog items and
  // takes the profile's item prompt while the prompt is the default.
  const choose = (label: string) => {
    const picker = screen.getByRole("combobox", { name: "Preview item" });
    fireEvent.focus(picker);
    fireEvent.change(picker, { target: { value: label } });
    fireEvent.keyDown(picker, { key: "Enter" });
  };
  choose("AJ-2");
  expect(screen.getByLabelText("Prompt preview").textContent).toBe(
    "/implement u2",
  );
  fireEvent.click(screen.getByRole("button", { name: "Spec", pressed: false }));
  expect(screen.queryByLabelText("Review prompt template")).toBeNull();
  const prompt = screen.getByLabelText("Spec prompt template");
  expect((prompt as HTMLTextAreaElement).value).toBe("");
  expect(prompt.getAttribute("placeholder")).toContain("process");
  expect(
    screen.getByLabelText("Spec title template").getAttribute("placeholder"),
  ).toBe("[{{item.key}}]");
  // A spec's preview: the profile's spec prompt, the Item title.
  choose("AJ-1");
  expect(screen.getByLabelText("Prompt preview").textContent).toBe(
    "/implement-spec u1",
  );
  expect(screen.getByLabelText("Title preview").textContent).toBe("[AJ-1]");
  fireEvent.focus(prompt);
  fireEvent.click(screen.getByRole("button", { name: "Insert spec.items" }));
  expect(screen.getByLabelText("Prompt preview").textContent).toBe(
    "1. AJ-2 Lay out the grid u2",
  );
  fireEvent.click(screen.getByRole("button", { name: "Save templates" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save.mock.calls[0]![0]).toEqual({
    ...handoffTemplateDefaults(),
    title: "[{{item.key}}]",
    spec: { prompt: "{{spec.items}}" },
  });
  // Emptied, a Spec field goes back to the default.
  fireEvent.change(prompt, { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Save templates" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls[1]![0]).not.toHaveProperty("spec");
  view.unmount();
});

it("previews the Item prompt where a process's prompt uses a slot Ajour doesn't fill, and says so (#1088)", async () => {
  const view = await renderRoutes({
    routes: {
      "/": () => (
        <HandoffTemplateEditor
          initial={handoffTemplateDefaults("Do {{item.key}}")}
          defaultPrompt="Do {{item.key}}"
          items={[
            {
              id: "pbi",
              label: "AJ-2 Lay out the grid",
              level: "item",
              // A copy saved before Ajour checked its prompts.
              profilePrompt: "/implement {{item.nope}}",
              context: {
                item: {
                  key: "AJ-2",
                  title: "Lay out the grid",
                  url: "u2",
                  type: "PBI",
                },
                projectName: "",
                repoName: "",
              },
            },
          ]}
          onSave={vi.fn()}
        />
      ),
    },
  });
  const picker = screen.getByRole("combobox", { name: "Preview item" });
  fireEvent.focus(picker);
  fireEvent.change(picker, { target: { value: "AJ-2" } });
  fireEvent.keyDown(picker, { key: "Enter" });
  expect(screen.getByLabelText("Prompt preview").textContent).toBe("Do AJ-2");
  expect(
    screen.getByText(
      "The process's item prompt uses {{item.nope}}, which Ajour doesn't fill. The Item prompt is used instead.",
    ),
  ).toBeTruthy();
  view.unmount();
});
