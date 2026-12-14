// @vitest-environment jsdom
import { act, cleanup, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import { readProcess } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { cachePluginsOverview } from "@/lib/app-api";
import { setHandoffs } from "@/lib/handoffs";
import { installDomShims, renderRoutes } from "@/test-support/dom";
import { AgentsCard } from "./agents-card";
import {
  handoffOverview,
  handoffRecord,
} from "../../../tests/fixtures/handoffs";

/* A spec page's Agents card (#1088). */

beforeAll(installDomShims);
beforeEach(() => {
  // Tools are named in the desktop app, where hand offs run.
  window.ajourDesktop = { chooseFolder: vi.fn() };
});
afterEach(() => {
  cleanup();
  setHandoffs([]);
  delete window.ajourDesktop;
});

const profile: ProcessProfile = {
  id: "feature-pbi-task",
  name: "Feature → PBI → Task",
  spec: { itemTypes: ["Feature"] },
  with: [],
};

const synced = (sourceId: string, title: string, extra = {}) =>
  ({
    _id: `ado-${sourceId}`,
    title,
    status: "active",
    source: "azure_devops",
    sourceConnectionId: "ado-1",
    sourceId,
    sourceProjectName: "Billing",
    sourceWorkItemType: "Product Backlog Item",
    parentSourceId: "100",
    createdAt: 0,
    ...extra,
  }) as LocalWorkItem;

const spec = synced("100", "Invoice export", {
  sourceWorkItemType: "Feature",
  parentSourceId: undefined,
});
const ledger = synced("1", "Read the ledger");
const elsewhere = synced("9", "Unrelated", { parentSourceId: undefined });
const items = [spec, ledger, elsewhere];
const HOUR = 3_600_000;

async function renderCard(open = true) {
  const process = readProcess({
    connections: [
      {
        connectionId: "ado-1",
        available: [profile],
        settings: { profileIds: [profile.id] },
      },
    ],
    items,
  });
  await renderRoutes({
    routes: {
      "/": () => (
        <AgentsCard
          spec={spec}
          process={process}
          workItems={items}
          now={5 * HOUR}
          from={undefined}
          open={open}
          onOpenChange={() => {}}
        />
      ),
      "/backlog/$itemId": () => <p>Item page</p>,
    },
  });
}

it("lists the threads working on the spec and its items, the one waiting on you first", async () => {
  cachePluginsOverview(handoffOverview());
  act(() =>
    setHandoffs([
      handoffRecord({ id: "a", workItemId: spec._id, changedAt: 4 * HOUR }),
      handoffRecord({
        id: "b",
        toolId: "claude",
        workItemId: ledger._id,
        state: "needs-you",
        changedAt: 2 * HOUR,
      }),
      handoffRecord({ id: "c", workItemId: elsewhere._id }),
      handoffRecord({ id: "d", workItemId: ledger._id, state: "done" }),
    ]),
  );
  await renderCard();
  const card = screen.getByRole("region", { name: "Agents" });
  expect(
    within(card)
      .getAllByRole("link")
      .map((link) => link.textContent),
  ).toEqual([
    "Read the ledgerClaude Code · Needs you3h",
    "Invoice exportT3 Code · Working1h",
  ]);
});

it("counts them when closed, and says when none works", async () => {
  act(() =>
    setHandoffs([
      handoffRecord({ id: "a", workItemId: spec._id }),
      handoffRecord({ id: "b", workItemId: ledger._id, state: "needs-you" }),
    ]),
  );
  await renderCard(false);
  expect(screen.getByText("1 thread works, 1 waits on you.")).toBeTruthy();
  cleanup();
  act(() => setHandoffs([]));
  await renderCard(false);
  expect(screen.getByText("No thread works on this spec.")).toBeTruthy();
});
