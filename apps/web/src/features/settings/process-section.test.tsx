// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProcessProfile } from "@ajour/shared";
import type { ProcessSettings } from "@/domain/backlog/process-profiles";
import { installDomShims } from "@/test-support/dom";
import { ProcessSection } from "./process-section";

installDomShims();
afterEach(cleanup);

const profiles: ProcessProfile[] = [
  {
    id: "matt-pocock-skills",
    name: "Matt Pocock skills",
    description: "Specs from /to-spec, backlog items from /to-tickets.",
    spec: { treeTop: true },
    with: [],
  },
  {
    id: "wayfinder",
    name: "Wayfinder",
    spec: { labels: ["wayfinder:map"], showAs: "Map" },
    with: [],
  },
];

let latest: ProcessSettings | undefined;

function Harness({
  initial,
  sourceProjects = ["acme/site", "les-cabochons/ajour"],
}: {
  initial?: ProcessSettings;
  sourceProjects?: string[];
}) {
  const [value, setValue] = useState(initial);
  latest = value;
  return (
    <ProcessSection
      profiles={profiles}
      value={value}
      sourceProjects={sourceProjects}
      disabled={false}
      onChange={(next) => {
        latest = next;
        setValue(next);
      }}
    />
  );
}

function connectionList() {
  return screen.getByRole("group", { name: "Profiles for this connection" });
}

it("lists the plugin's profiles with none on, and turns one on", () => {
  render(<Harness />);
  expect(screen.getByRole("heading", { name: "Process" })).toBeTruthy();
  const skills = screen.getByRole("checkbox", { name: "Matt Pocock skills" });
  expect(skills.getAttribute("aria-checked")).toBe("false");
  expect(
    screen
      .getByRole("checkbox", { name: "Wayfinder" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(screen.getByText(/Nothing changes in Backlog until/)).toBeTruthy();

  fireEvent.click(skills);
  expect(latest).toEqual({ profileIds: ["matt-pocock-skills"] });
});

it("orders the profiles turned on, first match first", () => {
  render(
    <Harness initial={{ profileIds: ["matt-pocock-skills", "wayfinder"] }} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Move Wayfinder up" }));
  expect(latest).toEqual({ profileIds: ["wayfinder", "matt-pocock-skills"] });
  const boxes = connectionList().querySelectorAll('[role="checkbox"]');
  expect([...boxes].map((box) => box.getAttribute("aria-label"))).toEqual([
    "Wayfinder",
    "Matt Pocock skills",
  ]);
});

it("turns a profile off", () => {
  render(<Harness initial={{ profileIds: ["wayfinder"] }} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Wayfinder" }));
  expect(latest).toBeUndefined();
});

it("lets a source project follow its own list, and go back to the connection's", async () => {
  render(<Harness initial={{ profileIds: ["matt-pocock-skills"] }} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Override for a source project" }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "acme/site" }));
  expect(latest).toEqual({
    profileIds: ["matt-pocock-skills"],
    projects: { "acme/site": ["matt-pocock-skills"] },
  });

  const site = screen.getByRole("group", { name: "Profiles for acme/site" });
  const siteSkills = site.querySelector(
    '[role="checkbox"][aria-label="Matt Pocock skills"]',
  )!;
  fireEvent.click(siteSkills);
  expect(latest).toEqual({
    profileIds: ["matt-pocock-skills"],
    projects: { "acme/site": [] },
  });

  fireEvent.click(
    screen.getByRole("button", {
      name: "Use the connection's list for acme/site",
    }),
  );
  expect(latest).toEqual({ profileIds: ["matt-pocock-skills"] });
});

it("offers a source project named like an object's member, and keeps its override", async () => {
  render(
    <Harness
      initial={{
        profileIds: ["wayfinder"],
        projects: { "acme/site": ["matt-pocock-skills"] },
      }}
      sourceProjects={["__proto__", "acme/site", "constructor", "toString"]}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Override for a source project" }),
  );
  for (const name of ["__proto__", "constructor", "toString"]) {
    expect(await screen.findByRole("menuitem", { name })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("menuitem", { name: "__proto__" }));
  expect(Object.keys(latest?.projects ?? {})).toEqual([
    "acme/site",
    "__proto__",
  ]);
  expect(
    screen.getByRole("group", { name: "Profiles for __proto__" }),
  ).toBeTruthy();
});
