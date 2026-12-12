import { expect, it } from "vitest";
import { parseDeckView } from "./deck-view";

it("keeps folded section ids, and maps the old sections' to their new ones", () => {
  const stored = JSON.stringify({
    folded: ["mentions", "review", "yours", "settled", "custom-1", 4, ""],
  });
  expect(parseDeckView(stored).folded).toEqual([
    "review",
    "settled",
    "custom-1",
  ]);
});
