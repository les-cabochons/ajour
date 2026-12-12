import { expect, type Page } from "@playwright/test";
import { createBdd } from "playwright-bdd";

const { Given, When, Then } = createBdd();
const apiUrl = "http://127.0.0.1:8787";
const cors = { "access-control-allow-origin": "*" };

interface ChatMockState {
  /** Bodies of the `POST /api/agent-runs` requests. */
  chatRequests: {
    task: string;
    chat: string;
    message: string;
    context?: { selectedEntryIds?: string[]; weekOf?: string };
    permission?: string;
  }[];
  /** Bodies of the Ask cards' answers, by their approval id (#1040). */
  approvals: { id: string; answer: string }[];
  /** What the next connection of the window's stream sends. */
  queued: { event: string; data: unknown }[];
  postedResults: { requestId: string; ok: boolean }[];
}

const snapshot = () => ({
  sessions: [],
  openQuestions: [],
  activity: [],
  errors: [],
  seenAt: Date.now(),
});

/**
 * Stubs the local API with MCP off and Claude Code picked in Settings ›
 * Agents. The window's stream is the handoff route, which ends each
 * answer at once: the window reconnects every 200 ms and gets what was
 * queued since.
 */
async function mockChat(page: Page) {
  const state: ChatMockState = {
    chatRequests: [],
    queued: [],
    postedResults: [],
    approvals: [],
  };
  await page.route(`${apiUrl}/api/mcp/settings`, (route) =>
    route.fulfill({ json: { enabled: false, clients: [] }, headers: cors }),
  );
  await page.route(`${apiUrl}/api/agents`, (route) =>
    route.fulfill({
      json: {
        settings: {
          cli: "claude-code",
          browserMode: "ajour-chrome",
          model: "",
        },
        clis: [
          {
            id: "claude-code",
            label: "Claude Code",
            supported: true,
            installed: true,
            version: "2.1.0",
          },
        ],
        tasks: [],
        currentRun: null,
      },
      headers: cors,
    }),
  );
  await page.route(`${apiUrl}/api/handoffs/bridge`, (route) => {
    const events = state.queued.splice(0);
    return route.fulfill({
      status: 200,
      headers: { ...cors, "content-type": "text/event-stream" },
      body:
        "retry: 200\n\n" +
        events
          .map(
            ({ event, data }) =>
              `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
          )
          .join(""),
    });
  });
  await page.route(`${apiUrl}/api/handoffs/visibility`, (route) =>
    route.fulfill({ json: { ok: true }, headers: cors }),
  );
  await page.route(`${apiUrl}/api/mcp/bridge/results`, async (route) => {
    state.postedResults.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true }, headers: cors });
  });
  await page.route(`${apiUrl}/api/agent-turns/*/approvals/*`, async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").pop()!;
    const { answer } = route.request().postDataJSON() as { answer: string };
    state.approvals.push({ id, answer });
    await route.fulfill({ json: { answered: true }, headers: cors });
  });
  await page.route(`${apiUrl}/api/mcp/seen`, (route) =>
    route.fulfill({ json: snapshot(), headers: cors }),
  );
  await page.route(`${apiUrl}/api/agent-runs`, async (route) => {
    const body = route
      .request()
      .postDataJSON() as ChatMockState["chatRequests"][number];
    state.chatRequests.push(body);
    await route.fulfill({
      status: 201,
      json: {
        id: "turn-1",
        conversationId: "conv-1",
        task: "timesheet.chat",
        chat: body.chat,
        state: "running",
      },
      headers: cors,
    });
  });
  return state;
}

let chat: ChatMockState;

/**
 * The docked panel, or in a narrow window the sheet it opens as, which an
 * open chat names by its title.
 */
const panel = (page: Page) =>
  page.getByRole("complementary", { name: "Agent" }).or(
    page.getByRole("dialog").filter({
      has: page.getByRole("combobox", { name: "Message" }),
    }),
  );

Given("MCP is off and Claude Code is picked for the chat", async ({ page }) => {
  chat = await mockChat(page);
});

When("I open the agent panel with Ctrl+J", async ({ page }) => {
  await page.keyboard.press("ControlOrMeta+j");
  await expect(panel(page)).toBeVisible();
});

Then(
  "the composer carries {string} and {string}",
  async ({ page }, selection: string, week: string) => {
    await expect(
      panel(page).getByText(selection, { exact: true }),
    ).toBeVisible();
    await expect(panel(page).getByText(week, { exact: true })).toBeVisible();
  },
);

When("I ask the agent {string}", async ({ page }, text: string) => {
  const field = panel(page).getByRole("combobox", { name: "Message" });
  await field.fill(text);
  await field.press("Enter");
});

Then(
  "the chat's message names the {int} selected entries and the week of {word}",
  async ({}, count: number, weekOf: string) => {
    await expect.poll(() => chat.chatRequests.length).toBe(1);
    const [request] = chat.chatRequests;
    expect(request).toMatchObject({
      task: "timesheet.chat",
      message: "Call these Daily standup",
      context: { weekOf },
    });
    expect(request!.context!.selectedEntryIds).toHaveLength(count);
    expect([...request!.context!.selectedEntryIds!].sort()).toEqual([
      "mon-dev-1",
      "mon-dev-2",
    ]);
  },
);

When("the agent renames them to {string}", async ({}, note: string) => {
  const turn = { turnId: "turn-1", conversationId: "conv-1" };
  chat.queued.push(
    { event: "agent-turn", data: { type: "started", ...turn } },
    {
      event: "tool-call",
      data: {
        requestId: "call-1",
        tool: "edit_entries",
        input: {
          changes: [
            { entryId: "mon-dev-1", note },
            { entryId: "mon-dev-2", note },
          ],
        },
        client: { id: "chat-client", name: "Claude Code, timesheet chat" },
        turn,
      },
    },
    {
      event: "agent-turn",
      data: {
        type: "text",
        ...turn,
        index: 0,
        text: "Done: both are “Daily standup” now.\nFollow-ups: Same for Tuesday",
      },
    },
    {
      event: "agent-turn",
      data: { type: "ended", ...turn, outcome: "done" },
    },
  );
  await expect
    .poll(() => chat.postedResults)
    .toEqual([expect.objectContaining({ requestId: "call-1", ok: true })]);
});

const receipt = (page: Page, title: string) =>
  panel(page).getByRole("listitem").filter({ hasText: title });

Then(
  "the chat shows the receipt {string} with {int} changed notes",
  async ({ page }, title: string, count: number) => {
    const card = receipt(page, title);
    await expect(card).toBeVisible();
    await expect(card.locator("mark")).toHaveCount(count);
    await expect(
      panel(page).getByRole("button", { name: "Same for Tuesday" }),
    ).toBeVisible();
  },
);

Then(
  "the Day list shows {string} {int} times",
  async ({ page }, text: string, count: number) => {
    await expect(
      page.locator(".time-entry-row", { hasText: text }),
    ).toHaveCount(count);
  },
);

When("I undo the receipt", async ({ page }) => {
  await receipt(page, "Edited 2 entries")
    .getByRole("button", { name: "Undo", exact: true })
    .click();
});

Then("the receipt says {string}", async ({ page }, text: string) => {
  await expect(receipt(page, "Edited 2 entries")).toContainText(text);
});

When("I paste a screenshot into the composer", async ({ page }) => {
  const field = panel(page).getByRole("combobox", { name: "Message" });
  await field.focus();
  // A screenshot on the clipboard, as the OS puts one there: a PNG file.
  await field.evaluate(async (element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 40;
    canvas.height = 30;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#4f46e5";
    context.fillRect(0, 0, 40, 30);
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((png) => resolve(png!), "image/png"),
    );
    const clipboardData = new DataTransfer();
    clipboardData.items.add(
      new File([blob], "screenshot.png", { type: "image/png" }),
    );
    element.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(
    panel(page).getByRole("button", { name: "Remove image 1" }),
  ).toBeVisible();
});

When("I choose {string} in the composer", async ({ page }, label: string) => {
  await panel(page).getByRole("button", { name: label, exact: true }).click();
});

When("I send the message", async ({ page }) => {
  await panel(page).getByRole("button", { name: "Send", exact: true }).click();
});

Then(
  "the chat's message carries {int} PNG image and asks to fill the week of {word} {int}",
  async ({}, count: number, month: string, day: number) => {
    await expect.poll(() => chat.chatRequests.length).toBe(1);
    const [request] = chat.chatRequests as {
      message: string;
      images?: { mediaType: string; data: string }[];
    }[];
    expect(request!.message).toContain(
      `Fill the week of ${month} ${day} from this calendar screenshot.`,
    );
    expect(request!.images).toHaveLength(count);
    expect(request!.images![0]!.mediaType).toBe("image/png");
    expect(request!.images![0]!.data).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
  },
);

When(
  "the agent adds {string} and {string} on Monday",
  async ({}, first: string, second: string) => {
    const turn = { turnId: "turn-1", conversationId: "conv-1" };
    const entry = (note: string, minutes: number) => ({
      date: "2026-10-05",
      projectId: "project-atlas",
      taskId: "task-dev",
      note,
      minutes,
    });
    chat.queued.push(
      { event: "agent-turn", data: { type: "started", ...turn } },
      {
        event: "tool-call",
        data: {
          requestId: "call-2",
          tool: "create_entries",
          input: { entries: [entry(first, 30), entry(second, 45)] },
          client: { id: "chat-client", name: "Claude Code, timesheet chat" },
          turn,
        },
      },
      {
        event: "agent-turn",
        data: { type: "ended", ...turn, outcome: "done" },
      },
    );
    await expect
      .poll(() => chat.postedResults)
      .toEqual([expect.objectContaining({ requestId: "call-2", ok: true })]);
  },
);

Then(
  "the chat shows the receipt {string} with {int} rows",
  async ({ page }, title: string, count: number) => {
    const card = receipt(page, title);
    await expect(card).toBeVisible();
    await expect(card.locator(".agent-receipt-row")).toHaveCount(count);
  },
);

// An Ask chat (#1040): the agent's write waits for the card's answer.
const askTurn = { turnId: "turn-1", conversationId: "conv-1" };
const askCard = (page: Page) =>
  panel(page)
    .getByRole("group")
    .filter({ has: page.getByText(/\?$/) });

Given("my window is {int} pixels wide", async ({ page }, width: number) => {
  await page.setViewportSize({ width, height: 740 });
});

When(
  "I set the chat's permissions to {string}",
  async ({ page }, mode: string) => {
    await panel(page)
      .getByRole("button", { name: /^Permissions:/ })
      .click();
    const modes = page.getByRole("group", { name: "Permissions" });
    await modes.getByRole("button", { name: mode, exact: true }).click();
    await expect(
      panel(page).getByRole("button", { name: `Permissions: ${mode}` }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  },
);

Then("the chat's turn runs in {string}", async ({}, permission: string) => {
  await expect.poll(() => chat.chatRequests.length).toBe(1);
  expect(chat.chatRequests[0]).toMatchObject({ permission });
});

When(
  "the agent asks to delete the {string} entry",
  async ({}, entryId: string) => {
    chat.queued.push(
      { event: "agent-turn", data: { type: "started", ...askTurn } },
      {
        event: "agent-turn",
        data: {
          type: "approval",
          ...askTurn,
          approval: {
            id: "approval-1",
            tool: "delete_entries",
            input: { entryIds: [entryId] },
            expiresAt: Date.now() + 50_000,
          },
        },
      },
    );
  },
);

Then(
  "the chat asks {string} inside the window",
  async ({ page }, question: string) => {
    const card = panel(page).getByRole("group", { name: question });
    await expect(card).toBeVisible();
    const width = page.viewportSize()!.width;
    for (const name of ["Allow", "Deny"]) {
      const box = (await card.getByRole("button", { name }).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
  },
);

When("I allow the agent's change", async ({ page }) => {
  await askCard(page).getByRole("button", { name: "Allow" }).click();
});

Then("Ajour answers {string} for that change", async ({}, answer: string) => {
  await expect
    .poll(() => chat.approvals)
    .toEqual([{ id: "approval-1", answer }]);
});

When("the local API allows it and the agent deletes the entry", async ({}) => {
  chat.queued.push(
    {
      event: "agent-turn",
      data: {
        type: "approval-settled",
        ...askTurn,
        id: "approval-1",
        outcome: "allowed",
      },
    },
    {
      event: "tool-call",
      data: {
        requestId: "call-3",
        tool: "delete_entries",
        input: { entryIds: ["mon-dev-2"] },
        client: { id: "chat-client", name: "Claude Code, timesheet chat" },
        turn: askTurn,
      },
    },
    {
      event: "agent-turn",
      data: { type: "ended", ...askTurn, outcome: "done" },
    },
  );
  await expect
    .poll(() => chat.postedResults)
    .toEqual([expect.objectContaining({ requestId: "call-3", ok: true })]);
});

Then("the agent's change says {string}", async ({ page }, text: string) => {
  await expect(askCard(page)).toContainText(text);
});
