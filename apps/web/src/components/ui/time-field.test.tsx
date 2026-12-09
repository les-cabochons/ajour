// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { TimeField } from "@/components/ui/time-field";
import { installDomShims } from "@/test-support/dom";

function Host({ initial = "18:00" }: { initial?: string }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <TimeField aria-label="Time" value={value} onChange={setValue} />
      <output data-testid="value">{value}</output>
    </>
  );
}

const field = () => screen.getByRole("combobox", { name: "Time" });
const list = () => screen.queryByRole("listbox", { name: "Times" });
const active = () =>
  document.getElementById(field().getAttribute("aria-activedescendant") ?? "")
    ?.textContent;
const value = () => screen.getByTestId("value").textContent;

beforeEach(() => {
  installDomShims();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

describe("TimeField (#1045)", () => {
  it("leaves the list closed on focus alone, so an error under the field stays in sight", () => {
    render(<Host />);

    field().focus();

    expect(document.activeElement).toBe(field());
    expect(list()).toBeNull();
  });

  it("opens the list of times on a click, on the current value", () => {
    render(<Host />);
    expect(list()).toBeNull();

    fireEvent.click(field());

    expect(field().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("option")).toHaveLength(48);
    expect(active()).toBe("18:00");
    expect(
      screen
        .getByRole("option", { name: "18:00" })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("moves with the arrows and picks with Enter", () => {
    render(<Host />);
    fireEvent.click(field());

    fireEvent.keyDown(field(), { key: "ArrowDown" });
    fireEvent.keyDown(field(), { key: "ArrowDown" });
    expect(active()).toBe("19:00");
    fireEvent.keyDown(field(), { key: "ArrowUp" });
    fireEvent.keyDown(field(), { key: "Enter" });

    expect(value()).toBe("18:30");
    expect(list()).toBeNull();
  });

  it("opens with ArrowDown after a pick closed it", () => {
    render(<Host />);
    fireEvent.click(field());
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(list()).toBeNull();

    fireEvent.keyDown(field(), { key: "ArrowDown" });

    expect(list()).not.toBeNull();
    expect(active()).toBe("18:00");
  });

  it("keeps a typed time on Enter, closes the list and lets the form submit", () => {
    const onSubmit = vi.fn((event: { preventDefault(): void }) =>
      event.preventDefault(),
    );
    render(
      <form onSubmit={onSubmit}>
        <Host />
      </form>,
    );
    fireEvent.click(field());
    fireEvent.change(field(), { target: { value: "7:45" } });

    const enter = fireEvent.keyDown(field(), { key: "Enter" });

    expect(enter).toBe(true);
    expect(value()).toBe("7:45");
    expect(list()).toBeNull();
  });

  it("picks the hovered time on Enter", () => {
    render(<Host />);
    fireEvent.click(field());
    fireEvent.mouseMove(screen.getByRole("option", { name: "09:00" }));

    fireEvent.keyDown(field(), { key: "Enter" });

    expect(value()).toBe("09:00");
  });

  it("picks a time with the mouse", () => {
    render(<Host />);
    fireEvent.click(field());

    fireEvent.click(screen.getByRole("option", { name: "07:30" }));

    expect(value()).toBe("07:30");
    expect(list()).toBeNull();
  });

  it("keeps a typed time off the list and moves the list to the time before it", () => {
    render(<Host />);
    fireEvent.click(field());

    fireEvent.change(field(), { target: { value: "7:45" } });

    expect(value()).toBe("7:45");
    expect(active()).toBe("07:30");
    // Typing never filters the list.
    expect(screen.getAllByRole("option")).toHaveLength(48);
  });

  it("has no active time for text that can't become one", () => {
    render(<Host />);
    fireEvent.click(field());

    fireEvent.change(field(), { target: { value: "soon" } });
    fireEvent.keyDown(field(), { key: "Enter" });

    expect(field().getAttribute("aria-activedescendant")).toBeNull();
    expect(value()).toBe("soon");
  });

  it("closes the list on Escape without closing the dialog around it", () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Task</DialogTitle>
          <Host />
        </DialogContent>
      </Dialog>,
    );
    fireEvent.click(field());

    fireEvent.keyDown(field(), { key: "Escape" });

    expect(list()).toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).not.toBeNull();
  });

  it("leaves a list the user scrolled or hovered where they left it", () => {
    render(<Host />);
    fireEvent.click(field());
    const scrolled = vi.mocked(Element.prototype.scrollIntoView);
    expect(scrolled).toHaveBeenLastCalledWith({ block: "center" });
    scrolled.mockClear();

    fireEvent.scroll(list()!);
    fireEvent.mouseMove(screen.getByRole("option", { name: "08:00" }));

    expect(active()).toBe("08:00");
    expect(scrolled).not.toHaveBeenCalled();
  });

  it("closes the list when the field loses the focus", () => {
    render(<Host />);
    fireEvent.click(field());

    fireEvent.blur(field());

    expect(list()).toBeNull();
    expect(field().getAttribute("aria-expanded")).toBe("false");
  });
});
