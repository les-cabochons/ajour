// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SubitemRow } from "@/features/backlog/subitem-row";

afterEach(cleanup);

describe("a subitem row", () => {
  it("shows an open subitem's hours left", () => {
    render(
      <SubitemRow
        subitem={{
          title: "Undo a cell edit",
          closed: false,
          remainingHours: 2,
        }}
        showHours
        leading={null}
        render={<button type="button" />}
      />,
    );

    const row = screen.getByRole("button", { name: /Undo a cell edit/ });
    expect(row.textContent).toContain("2h");
  });

  it("dims a closed subitem and shows nothing left", () => {
    render(
      <SubitemRow
        subitem={{ title: "Redo", closed: true, remainingHours: 3 }}
        showHours
        leading={null}
        render={<button type="button" />}
      />,
    );

    expect(screen.getByText("Redo").className).toContain(
      "text-muted-foreground",
    );
    expect(screen.getByText("–")).toBeTruthy();
  });

  it("leaves the hours out of the hover card's compact row", () => {
    render(
      <SubitemRow
        subitem={{ title: "Copy", closed: false, remainingHours: 3 }}
        compact
        leading={null}
        render={<button type="button" />}
      />,
    );

    expect(screen.getByRole("button").textContent).toBe("Copy");
  });
});
