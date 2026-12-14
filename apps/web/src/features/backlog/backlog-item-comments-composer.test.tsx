// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentSource } from "@/domain/backlog/comments";
import type { LocalWorkItem } from "@/domain/local-state";
import type { OnSettled } from "@/features/backlog/settle-dialog";
import type { OnSnoozed } from "@/features/backlog/snooze-picker";
import { installDomShims } from "@/test-support/dom";

/*
 * The comment editor's split button (#487): which outcome each key and menu
 * item runs, what the button says, and where the draft ends up. CodeMirror
 * stands in as a textarea that submits on ⌘/Ctrl+Enter with the keys held.
 */

const mocks = vi.hoisted(() => ({
  workItems: [] as LocalWorkItem[],
  settle: vi.fn(),
  snooze: vi.fn(),
  post: vi.fn(),
  edit: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/components/markdown-editor", () => ({
  preloadMarkdownEditor: () => {},
  MarkdownEditor: (props: {
    "aria-label": string;
    value: string;
    onChange: (value: string) => void;
    onSubmitWithModifiers: (
      value: string,
      keys: { shift: boolean; alt: boolean },
    ) => void;
  }) => (
    <textarea
      aria-label={props["aria-label"]}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.ctrlKey) {
          props.onSubmitWithModifiers(props.value, {
            shift: event.shiftKey,
            alt: event.altKey,
          });
        }
      }}
    />
  ),
}));
vi.mock("@/features/backlog/settle-dialog", () => ({
  settleBacklogItem: mocks.settle,
  settleOpensDialog: () => false,
}));
vi.mock("@/features/backlog/snooze-picker", () => ({
  requestSnooze: mocks.snooze,
}));
vi.mock("@/features/backlog/comment-threads", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/features/backlog/comment-threads")
  >()),
  postThreadComment: mocks.post,
  saveThreadCommentEdit: mocks.edit,
}));
vi.mock("@/lib/local-hooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/local-hooks")>()),
  useLocalWorkItems: () => mocks.workItems,
}));
vi.mock("@/components/ui/toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/ui/toast")>()),
  showErrorToast: mocks.error,
}));

const { BacklogItemComments } =
  await import("@/features/backlog/backlog-item-comments");

let thread = 0;
const viewer = { id: "me", displayName: "Alex" };

function item(status: LocalWorkItem["status"] = "active"): LocalWorkItem {
  return {
    _id: "item-1",
    title: "Item",
    status,
    source: "azure_devops",
    sourceId: "1",
    sourceConnectionId: "ado-1",
    createdAt: 1,
  };
}

/** Opens the editor on a fresh thread with `text` typed. */
async function openEditor(text = "Waiting on the client") {
  const source: CommentSource = {
    pluginId: "azure_devops",
    connectionId: "ado-1",
    sourceId: `source-${(thread += 1)}`,
    capability: {},
  };
  render(<BacklogItemComments itemId="item-1" source={source} />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Leave a comment…" }),
  );
  const editor = screen.getByRole("textbox", { name: "New comment" });
  fireEvent.change(editor, { target: { value: text } });
  return editor;
}

const submit = (
  editor: HTMLElement,
  keys: { shiftKey?: boolean; altKey?: boolean } = {},
) => fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true, ...keys });

const button = (name: string) => screen.getByRole("button", { name });

/** The callback the last settle or snooze request got. */
const settled = () => mocks.settle.mock.calls.at(-1)![1].onSettled as OnSettled;
const snoozed = () => mocks.snooze.mock.calls.at(-1)![1].onSnoozed as OnSnoozed;

beforeEach(() => {
  installDomShims();
  localStorage.clear();
  vi.clearAllMocks();
  mocks.workItems = [item()];
  mocks.post.mockResolvedValue({
    id: "c2",
    author: viewer,
    body: "Waiting on the client",
    createdAt: "2026-11-02T10:00:00Z",
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ viewer, comments: [] })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the comment editor's keys", () => {
  it("run the button's outcome with ⌘/Ctrl+Enter, and settle or snooze with Shift or Alt", async () => {
    localStorage.setItem("ajour.comment-outcome", "snooze");
    const editor = await openEditor();
    expect(button("Comment and snooze…")).toBeTruthy();

    submit(editor);
    expect(mocks.snooze).toHaveBeenCalledWith("item-1", {
      comment: "Waiting on the client",
      onSnoozed: expect.any(Function),
    });

    submit(editor, { shiftKey: true });
    expect(mocks.settle).toHaveBeenCalledWith(mocks.workItems[0], {
      comment: "Waiting on the client",
      onSettled: expect.any(Function),
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("show what Enter would run while Ctrl is held", async () => {
    const editor = await openEditor();

    fireEvent.keyDown(editor, { key: "Shift", ctrlKey: true, shiftKey: true });
    expect(button("Comment and settle")).toBeTruthy();
    fireEvent.keyUp(editor, { key: "Shift", ctrlKey: true });
    expect(button("Comment")).toBeTruthy();
    // Shift alone, as for a capital letter, changes nothing.
    fireEvent.keyDown(editor, { key: "Shift", shiftKey: true });
    expect(button("Comment")).toBeTruthy();
  });
});

describe("an item that can't take the saved outcome", () => {
  it("shows Comment, posts with ⌘/Ctrl+Enter, and keeps the saved outcome", async () => {
    localStorage.setItem("ajour.comment-outcome", "snooze");
    mocks.workItems = [item("settled")];
    const editor = await openEditor();
    expect(button("Comment")).toBeTruthy();

    submit(editor, { altKey: true });
    expect(mocks.snooze).not.toHaveBeenCalled();
    submit(editor);

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        expect.objectContaining({ pluginId: "azure_devops" }),
        "item-1",
        "Waiting on the client",
      ),
    );
    expect(mocks.snooze).not.toHaveBeenCalled();
    expect(localStorage.getItem("ajour.comment-outcome")).toBe("snooze");
  });
});

describe("a comment with indented lines", () => {
  const indented =
    "    const limit = 100;\n    run(limit);\n\nThat is the change.";

  it("posts as written, keeping the indentation Markdown reads as a code block", async () => {
    const editor = await openEditor(indented);

    submit(editor);

    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        expect.objectContaining({ pluginId: "azure_devops" }),
        "item-1",
        indented,
      ),
    );
  });

  it("goes to a settle or a snooze as written", async () => {
    const editor = await openEditor(indented);

    submit(editor, { shiftKey: true });
    submit(editor, { altKey: true });

    expect(mocks.settle).toHaveBeenCalledWith(mocks.workItems[0], {
      comment: indented,
      onSettled: expect.any(Function),
    });
    expect(mocks.snooze).toHaveBeenCalledWith("item-1", {
      comment: indented,
      onSnoozed: expect.any(Function),
    });
  });

  it("sends nothing when the text is only spaces", async () => {
    const editor = await openEditor("   \n  ");

    submit(editor);

    expect(mocks.post).not.toHaveBeenCalled();
  });
});

describe("editing a comment", () => {
  async function openEdit(body: string) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          viewer,
          comments: [
            {
              id: "c1",
              author: viewer,
              body,
              createdAt: "2026-11-02T10:00:00Z",
            },
          ],
        }),
      ),
    );
    render(
      <BacklogItemComments
        itemId="item-1"
        source={{
          pluginId: "azure_devops",
          connectionId: "ado-1",
          sourceId: `source-${(thread += 1)}`,
          capability: { edit: true },
        }}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Comment actions" }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    return screen.getByRole("textbox", { name: "Edit comment" });
  }

  it("saves a change that only adds indentation, as written", async () => {
    mocks.edit.mockResolvedValue("held");
    const editor = await openEdit("code");

    fireEvent.change(editor, { target: { value: "    code" } });
    fireEvent.click(button("Save"));

    await waitFor(() =>
      expect(mocks.edit).toHaveBeenCalledWith(
        expect.objectContaining({ pluginId: "azure_devops" }),
        "item-1",
        "c1",
        "    code",
      ),
    );
  });

  it("saves nothing when the text is as it was", async () => {
    const editor = await openEdit("    code");

    fireEvent.change(editor, { target: { value: "    code" } });
    fireEvent.click(button("Save"));

    expect(mocks.edit).not.toHaveBeenCalled();
  });
});

describe("the outcome menu", () => {
  it("runs a pick at once, and the button keeps it once the item is settled", async () => {
    await openEditor();

    fireEvent.click(button("Other ways to comment"));
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Comment and settle" }),
    );
    expect(mocks.settle).toHaveBeenCalledOnce();
    // Nothing is cleared or saved before the settle is made.
    expect(screen.getByRole("textbox", { name: "New comment" })).toHaveProperty(
      "value",
      "Waiting on the client",
    );

    settled()({ commentQueued: true });

    expect(
      await screen.findByRole("button", { name: "Leave a comment…" }),
    ).toBeTruthy();
    expect(localStorage.getItem("ajour.comment-outcome")).toBe("settle");
    fireEvent.click(button("Leave a comment…"));
    expect(button("Comment and settle")).toBeTruthy();
  });

  it("greys out an outcome the item can't take, with the reason", async () => {
    mocks.workItems = [item("settled")];
    await openEditor();

    fireEvent.click(button("Other ways to comment"));
    const snooze = await screen.findByRole("menuitem", {
      name: /^Comment and snooze…/,
    });
    expect(snooze.getAttribute("aria-disabled")).toBe("true");
    expect(snooze.textContent).toContain("Unsettle the item first");
  });
});

describe("the draft", () => {
  it("is left to the Needs you reply while it shows, and a plain comment still posts (#1083)", async () => {
    const { getCommentDraft, setCommentDraft } =
      await import("@/lib/comment-drafts");
    setCommentDraft("item-1", "Use A4.");
    const source: CommentSource = {
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceId: `source-${(thread += 1)}`,
      capability: {},
    };
    render(
      <BacklogItemComments itemId="item-1" source={source} draftInReply />,
    );

    // No second field shows the reply's draft.
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave a comment…" }),
    );
    const editor = screen.getByRole("textbox", { name: "New comment" });
    expect(editor).toHaveProperty("value", "");
    fireEvent.change(editor, { target: { value: "Waiting on the client" } });
    expect(getCommentDraft("item-1")).toBe("Use A4.");

    submit(editor);
    await waitFor(() =>
      expect(mocks.post).toHaveBeenCalledWith(
        source,
        "item-1",
        "Waiting on the client",
      ),
    );
    await waitFor(() => expect(editor.isConnected).toBe(false));
    expect(getCommentDraft("item-1")).toBe("Use A4.");
  });

  it("keeps what was typed while a plain comment posted next to the Needs you reply (#1083)", async () => {
    const { setCommentDraft } = await import("@/lib/comment-drafts");
    setCommentDraft("item-1", "Use A4.");
    let land!: () => void;
    mocks.post.mockReturnValue(
      new Promise((resolve) => {
        land = () =>
          resolve({
            id: "c2",
            author: viewer,
            body: "First",
            createdAt: "2026-11-02T10:00:00Z",
          });
      }),
    );
    const source: CommentSource = {
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceId: `source-${(thread += 1)}`,
      capability: {},
    };
    render(
      <BacklogItemComments itemId="item-1" source={source} draftInReply />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave a comment…" }),
    );
    const editor = screen.getByRole("textbox", { name: "New comment" });
    fireEvent.change(editor, { target: { value: "First" } });

    submit(editor);
    await waitFor(() => expect(mocks.post).toHaveBeenCalled());
    fireEvent.change(editor, { target: { value: "First\n\nSecond" } });
    land();

    await waitFor(() => expect(editor).toHaveProperty("value", "Second"));
  });

  it("leaves the Needs you reply alone when a plain comment is discarded while it posts (#1083)", async () => {
    const { getCommentDraft, setCommentDraft } =
      await import("@/lib/comment-drafts");
    setCommentDraft("item-1", "Yes, use A4.");
    let land!: () => void;
    mocks.post.mockReturnValue(
      new Promise((resolve) => {
        land = () =>
          resolve({
            id: "c3",
            author: viewer,
            body: "Yes",
            createdAt: "2026-11-02T10:00:00Z",
          });
      }),
    );
    const source: CommentSource = {
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceId: `source-${(thread += 1)}`,
      capability: {},
    };
    render(
      <BacklogItemComments itemId="item-1" source={source} draftInReply />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave a comment…" }),
    );
    const editor = screen.getByRole("textbox", { name: "New comment" });
    fireEvent.change(editor, { target: { value: "Yes" } });

    submit(editor);
    await waitFor(() => expect(mocks.post).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    land();

    await waitFor(() => expect(mocks.post).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getCommentDraft("item-1")).toBe("Yes, use A4.");
  });

  it("takes nothing from a new comment when one discarded while it posted lands (#1083)", async () => {
    let land!: () => void;
    mocks.post.mockReturnValue(
      new Promise((resolve) => {
        land = () =>
          resolve({
            id: "c4",
            author: viewer,
            body: "Yes",
            createdAt: "2026-11-02T10:00:00Z",
          });
      }),
    );
    const source: CommentSource = {
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceId: `source-${(thread += 1)}`,
      capability: {},
    };
    render(
      <BacklogItemComments itemId="item-1" source={source} draftInReply />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave a comment…" }),
    );
    let editor = screen.getByRole("textbox", { name: "New comment" });
    fireEvent.change(editor, { target: { value: "Yes" } });

    submit(editor);
    await waitFor(() => expect(mocks.post).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave a comment…" }),
    );
    editor = screen.getByRole("textbox", { name: "New comment" });
    fireEvent.change(editor, { target: { value: "Yes, use A3." } });
    land();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(editor).toHaveProperty("value", "Yes, use A3.");
  });

  it("takes nothing from the draft when a draft comment discarded while it posted lands (#1083)", async () => {
    const { getCommentDraft, setCommentDraft } =
      await import("@/lib/comment-drafts");
    let land!: () => void;
    mocks.post.mockReturnValue(
      new Promise((resolve) => {
        land = () =>
          resolve({
            id: "c5",
            author: viewer,
            body: "Yes",
            createdAt: "2026-11-02T10:00:00Z",
          });
      }),
    );
    const source: CommentSource = {
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceId: `source-${(thread += 1)}`,
      capability: {},
    };
    render(
      <BacklogItemComments
        itemId="item-1"
        source={source}
        draftInReply={false}
      />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave a comment…" }),
    );
    const editor = screen.getByRole("textbox", { name: "New comment" });
    fireEvent.change(editor, { target: { value: "Yes" } });

    submit(editor);
    await waitFor(() => expect(mocks.post).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    // An Undo puts a reply back in the draft meanwhile.
    setCommentDraft("item-1", "Yes, use A4.");
    land();

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(getCommentDraft("item-1")).toBe("Yes, use A4.");
  });

  it("keeps a plain comment while the reply leaves and Undo brings it back (#1083)", async () => {
    const { getCommentDraft, setCommentDraft } =
      await import("@/lib/comment-drafts");
    setCommentDraft("item-1", "Use A4.");
    const source: CommentSource = {
      pluginId: "azure_devops",
      connectionId: "ado-1",
      sourceId: `source-${(thread += 1)}`,
      capability: {},
    };
    const { rerender } = render(
      <BacklogItemComments itemId="item-1" source={source} draftInReply />,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Leave a comment…" }),
    );
    const editor = screen.getByRole("textbox", { name: "New comment" });
    fireEvent.change(editor, { target: { value: "Waiting on the client" } });

    // Reply and hand back: the reply leaves the draft and the item leaves
    // Needs you.
    setCommentDraft("item-1", "");
    rerender(<BacklogItemComments itemId="item-1" source={source} />);
    expect(editor).toHaveProperty("value", "Waiting on the client");
    // Undo: the reply is the draft again, and the item is back in Needs you.
    setCommentDraft("item-1", "Use A4.");
    rerender(
      <BacklogItemComments itemId="item-1" source={source} draftInReply />,
    );

    expect(editor).toHaveProperty("value", "Waiting on the client");
    expect(getCommentDraft("item-1")).toBe("Use A4.");
  });

  it("stays when the snooze picker closes without a time", async () => {
    const editor = await openEditor();

    submit(editor, { altKey: true });

    expect(mocks.snooze).toHaveBeenCalledOnce();
    expect(editor).toHaveProperty("value", "Waiting on the client");
    expect(localStorage.getItem("ajour.comment-outcome")).toBeNull();
  });

  it("stays, with an error, when the snooze is made but its comment couldn't go", async () => {
    const editor = await openEditor();
    submit(editor, { altKey: true });

    snoozed()({ commentQueued: false });

    await waitFor(() =>
      expect(mocks.error).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Your comment wasn't posted" }),
      ),
    );
    expect(editor).toHaveProperty("value", "Waiting on the client");
    expect(localStorage.getItem("ajour.comment-outcome")).toBe("snooze");
  });
});
