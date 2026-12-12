// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import type { AjourEvent } from "@ajour/wide-events/catalog.ts";
import { createRecordingSink } from "@ajour/wide-events/sinks.ts";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { recordCaughtError } from "@/features/feedback/app-error-handler";
import { RouteErrorPage } from "@/features/feedback/route-error-page";
import { reloadWindow } from "@/lib/reload-window";
import { replaceEventSink } from "@/lib/wide-events";
import { installDomShims, renderRoutes } from "@/test-support/dom";

/*
 * A click that makes the page throw while it renders. Ajour's error page
 * takes the page's place, as the router shows it for every route, and the
 * shell around the page stays. The error never reaches the window's
 * handler, so the React root's `onCaughtError` records it.
 */

vi.mock("@/lib/reload-window", () => ({ reloadWindow: vi.fn() }));

beforeAll(installDomShims);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** A page whose menu throws as it opens, as Base UI does in production. */
function Broken() {
  const [open, setOpen] = useState(false);
  if (open) {
    throw new Error(
      "Base UI error #31; visit https://base-ui.com/production-error?code=31 for the full message.",
    );
  }
  return <button onClick={() => setOpen(true)}>Recent chats</button>;
}

/** The app shell around every page, here its navigation alone. */
const Shell = ({ children }: { children: ReactNode }) => (
  <>
    <nav aria-label="Sections" />
    <main>{children}</main>
  </>
);

async function openBrokenMenu() {
  await renderRoutes({
    shell: Shell,
    routes: { "/": Broken },
    defaultErrorComponent: RouteErrorPage,
    onCaughtError: recordCaughtError,
  });
  fireEvent.click(screen.getByRole("button", { name: "Recent chats" }));
}

it("shows Ajour's error page in the page's place, keeps the shell, and reloads", async () => {
  await openBrokenMenu();

  const main = screen.getByRole("main");
  expect(main.textContent).toContain("Ajour couldn't show this page");
  expect(screen.getByRole("navigation", { name: "Sections" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Reload" }));
  expect(reloadWindow).toHaveBeenCalledOnce();
});

it("records the error the error page caught", async () => {
  const sink = createRecordingSink<AjourEvent>();
  replaceEventSink(sink);

  await openBrokenMenu();

  const errors = sink.events.filter((event) => event.name === "app.error");
  expect(errors).toMatchObject([
    {
      name: "app.error",
      kind: "crash",
      trigger: "system",
      outcome: "error",
      crash: { origin: "error_boundary", handled_by: "error_page" },
    },
  ]);
  // Base UI's code names the error; the message stays out, as for every
  // error the window records.
  expect(errors[0]!.error).toEqual({ type: "Error", code: "base-ui#31" });
});
