// @vitest-environment jsdom
import { useState } from "react";
import type { AjourEvent } from "@ajour/wide-events/catalog.ts";
import { createRecordingSink } from "@ajour/wide-events/sinks.ts";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it } from "vitest";
import { recordCaughtError } from "@/features/feedback/app-error-handler";
import { replaceEventSink } from "@/lib/wide-events";
import { installDomShims, renderRoutes } from "@/test-support/dom";

/*
 * A click that makes the page throw while it renders: the router's error
 * page replaces the app, and the error never reaches the window's handler.
 * The React root's `onCaughtError` records it.
 */

beforeAll(installDomShims);
afterEach(cleanup);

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

it("records an error the router's error page caught", async () => {
  const sink = createRecordingSink<AjourEvent>();
  replaceEventSink(sink);
  await renderRoutes({
    routes: { "/": Broken },
    onCaughtError: recordCaughtError,
  });

  fireEvent.click(screen.getByRole("button", { name: "Recent chats" }));

  expect(screen.getByText("Something went wrong!")).toBeTruthy();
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
