// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { BacklogPerson, ProcessProfile } from "@ajour/shared";
import {
  copyProfile,
  type ProcessSettings,
} from "@/domain/backlog/process-profiles";
import { installDomShims } from "@/test-support/dom";
import { ProcessCopiesChangedLine, ProcessSection } from "./process-section";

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
  shipped = profiles,
  agentAccounts,
}: {
  initial?: ProcessSettings;
  sourceProjects?: string[];
  shipped?: ProcessProfile[];
  agentAccounts?: { search?: (query: string) => Promise<BacklogPerson[]> };
}) {
  const [value, setValue] = useState(initial);
  latest = value;
  return (
    <ProcessSection
      profiles={shipped}
      value={value}
      sourceProjects={sourceProjects}
      agentAccounts={agentAccounts}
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
  reveal("Wayfinder");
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

/** A row mounts its menu and tooltips once the pointer or focus is on it. */
function reveal(name: string) {
  const row = screen
    .getByRole("checkbox", { name })
    .closest('[data-slot="field"]');
  fireEvent.pointerEnter(row!);
}

async function openActions(name: string) {
  reveal(name);
  fireEvent.click(screen.getByRole("button", { name: `Actions for ${name}` }));
  return screen.findByRole("menu");
}

it("copies a profile to edit it, and the copy takes its place, marked Customized", async () => {
  render(<Harness initial={{ profileIds: ["wayfinder"] }} />);
  fireEvent.click(
    within(await openActions("Wayfinder")).getByRole("menuitem", {
      name: "Copy and edit",
    }),
  );

  const dialog = await screen.findByRole("dialog", { name: "Edit Wayfinder" });
  const name = within(dialog).getByRole("textbox", { name: "Name" });
  expect((name as HTMLInputElement).value).toBe("Wayfinder");
  fireEvent.change(name, { target: { value: "Our Wayfinder" } });
  const rules = within(dialog).getByRole("textbox", { name: "Rules" });
  fireEvent.change(rules, {
    target: {
      value: JSON.stringify({
        spec: { labels: ["team:map"], showAs: "Map" },
        with: [],
      }),
    },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  const [copyId] = latest!.profileIds;
  expect(copyId).toMatch(/^copy:/);
  expect(latest!.copies?.[0]?.profile).toMatchObject({
    id: copyId,
    name: "Our Wayfinder",
    spec: { labels: ["team:map"], showAs: "Map" },
  });
  const copy = screen.getByRole("checkbox", {
    name: "Our Wayfinder, customized",
  });
  expect(copy.getAttribute("aria-checked")).toBe("true");
  expect(
    screen
      .getByRole("checkbox", { name: "Wayfinder" })
      .getAttribute("aria-checked"),
  ).toBe("false");
  expect(within(connectionList()).getByText("Customized")).toBeTruthy();
});

it("says what's wrong with an edit, and saves nothing", async () => {
  const { settings } = copyProfile(
    { profileIds: ["wayfinder"] },
    profiles,
    "wayfinder",
  );
  render(<Harness initial={settings} />);
  fireEvent.click(
    within(await openActions("Wayfinder, customized")).getByRole("menuitem", {
      name: "Edit",
    }),
  );
  const dialog = await screen.findByRole("dialog", { name: "Edit Wayfinder" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "Rules" }), {
    target: { value: '{ "spec": { "labels": [] } }' },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

  expect(within(dialog).getByRole("alert").textContent).toContain(
    "spec.labels",
  );
  expect(
    within(dialog)
      .getByRole("textbox", { name: "Rules" })
      .getAttribute("aria-invalid"),
  ).toBe("true");

  fireEvent.change(within(dialog).getByRole("textbox", { name: "Name" }), {
    target: { value: " " },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  const name = within(dialog).getByRole("textbox", { name: "Name" });
  expect(name.getAttribute("aria-invalid")).toBe("true");
  expect(
    document.getElementById(name.getAttribute("aria-describedby")!)
      ?.textContent,
  ).toBe("Give the profile a name.");
  expect(latest).toEqual(settings);
});

it("says when the plugin changed a profile the user copied, with Compare and Reset", async () => {
  const { settings, copyId } = copyProfile(
    { profileIds: ["wayfinder"] },
    profiles,
    "wayfinder",
  );
  const edited: ProcessSettings = {
    ...settings,
    copies: settings.copies!.map((copy) => ({
      ...copy,
      profile: { ...copy.profile, name: "Our Wayfinder" },
    })),
  };
  const wayfinderV2: ProcessProfile = {
    ...profiles[1]!,
    reasonMarker: "Needs you:",
  };
  render(<Harness initial={edited} shipped={[profiles[0]!, wayfinderV2]} />);

  expect(screen.getByText("The plugin's version changed.")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Compare Our Wayfinder, customized" }),
  );
  const dialog = await screen.findByRole("dialog", {
    name: "Wayfinder changed in the plugin",
  });
  const changes = within(dialog).getByLabelText("The plugin's changes");
  expect([...changes.children].map((line) => line.textContent)).toContain(
    '+  "reasonMarker": "Needs you:"',
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Keep my copy" }));
  expect(screen.queryByText("The plugin's version changed.")).toBeNull();
  expect(latest!.copies?.[0]?.base).toEqual(wayfinderV2);
  expect(latest!.copies?.[0]?.profile.name).toBe("Our Wayfinder");

  cleanup();
  render(<Harness initial={edited} shipped={[profiles[0]!, wayfinderV2]} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Reset Our Wayfinder, customized" }),
  );
  expect(latest!.profileIds).toEqual([copyId]);
  expect(latest!.copies?.[0]?.profile).toEqual({ ...wayfinderV2, id: copyId });
  expect(screen.queryByText("The plugin's version changed.")).toBeNull();
});

it("deletes a copy, and the plugin's profile comes back where it was on", async () => {
  const { settings } = copyProfile(
    { profileIds: ["wayfinder"] },
    profiles,
    "wayfinder",
  );
  render(<Harness initial={settings} />);
  fireEvent.click(
    within(await openActions("Wayfinder, customized")).getByRole("menuitem", {
      name: "Delete copy",
    }),
  );
  expect(latest).toEqual({ profileIds: ["wayfinder"] });
  expect(screen.queryByText("Customized")).toBeNull();
});

it("tells the connection's row when the plugin changed a profile the user copied", () => {
  const { settings } = copyProfile(
    { profileIds: ["wayfinder"] },
    profiles,
    "wayfinder",
  );
  const changed = [
    profiles[0]!,
    { ...profiles[1]!, reasonMarker: "Needs you:" },
  ];
  const { rerender } = render(
    <ProcessCopiesChangedLine profiles={profiles} settings={settings} />,
  );
  expect(document.body.textContent).toBe("");
  rerender(<ProcessCopiesChangedLine profiles={changed} settings={settings} />);
  expect(document.body.textContent).toBe(
    "The plugin changed Wayfinder, which you copied. Edit the connection to compare.",
  );
});

it("keeps a copy reachable when the plugin ships no profile at all", () => {
  const { settings } = copyProfile(
    { profileIds: ["wayfinder"] },
    profiles,
    "wayfinder",
  );
  render(<Harness initial={settings} shipped={[]} />);
  expect(screen.getByRole("heading", { name: "Process" })).toBeTruthy();
  expect(
    screen
      .getByRole("checkbox", { name: "Wayfinder, customized" })
      .getAttribute("aria-checked"),
  ).toBe("true");
});

it("shows nothing when the plugin ships no profile and none is copied", () => {
  render(<Harness shipped={[]} />);
  expect(screen.queryByRole("heading", { name: "Process" })).toBeNull();
});

it("opens a row's menu when its button is activated with no hover or focus", async () => {
  // A screen reader's virtual cursor activates the button without either.
  render(<Harness initial={{ profileIds: ["wayfinder"] }} />);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Actions for Wayfinder" }),
  );
  const menu = await screen.findByRole("menu");
  expect(
    within(menu).getByRole("menuitem", { name: "Copy and edit" }),
  ).toBeTruthy();
  await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
});

it("moves a profile when its Move button is activated with no hover or focus", () => {
  render(
    <Harness initial={{ profileIds: ["matt-pocock-skills", "wayfinder"] }} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Move Wayfinder up" }));
  expect(latest).toEqual({ profileIds: ["wayfinder", "matt-pocock-skills"] });
});

it("still moves a profile after the row mounts its tooltips", () => {
  render(
    <Harness initial={{ profileIds: ["matt-pocock-skills", "wayfinder"] }} />,
  );
  reveal("Wayfinder");
  fireEvent.click(screen.getByRole("button", { name: "Move Wayfinder up" }));
  expect(latest).toEqual({ profileIds: ["wayfinder", "matt-pocock-skills"] });
});

const bot: BacklogPerson = { id: "ajour-bot", displayName: "Ajour bot" };
const sam: BacklogPerson = { id: "sam", displayName: "Sam" };

it("adds agent accounts picked from the tracker's people, and removes one", async () => {
  const asked: string[] = [];
  render(
    <Harness
      initial={{ profileIds: ["matt-pocock-skills"] }}
      agentAccounts={{
        search: async (query) => {
          asked.push(query);
          return [bot, sam];
        },
      }}
    />,
  );
  const group = screen.getByRole("group", { name: "Agent accounts" });
  fireEvent.click(
    within(group).getByRole("combobox", { name: "Add agent account" }),
  );
  fireEvent.click(await screen.findByRole("option", { name: /Ajour bot/ }));
  expect(latest?.agentAccounts).toEqual([bot]);
  expect(asked).toEqual([""]);
  expect(within(group).getByText("Ajour bot")).toBeTruthy();

  // Someone already listed isn't offered again.
  fireEvent.click(
    within(group).getByRole("combobox", { name: "Add agent account" }),
  );
  await screen.findByRole("option", { name: /Sam/ });
  expect(screen.queryByRole("option", { name: /Ajour bot/ })).toBeNull();
  expect(screen.queryByRole("option", { name: /Unassigned/ })).toBeNull();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  fireEvent.click(
    within(group).getByRole("button", { name: "Remove Ajour bot" }),
  );
  expect(latest?.agentAccounts).toBeUndefined();
  expect(latest?.profileIds).toEqual(["matt-pocock-skills"]);
});

it("doesn't offer an account already listed in another case", async () => {
  render(
    <Harness
      initial={{
        profileIds: ["matt-pocock-skills"],
        agentAccounts: [{ id: "Ajour-Bot", displayName: "Ajour bot" }],
      }}
      agentAccounts={{ search: async () => [bot, sam] }}
    />,
  );
  const group = screen.getByRole("group", { name: "Agent accounts" });
  fireEvent.click(
    within(group).getByRole("combobox", { name: "Add agent account" }),
  );
  await screen.findByRole("option", { name: /Sam/ });
  expect(screen.queryByRole("option", { name: /Ajour bot/ })).toBeNull();
});

it("asks for a sync before agent accounts can be picked", () => {
  render(<Harness agentAccounts={{}} />);
  const group = screen.getByRole("group", { name: "Agent accounts" });
  expect(within(group).getByText(/Sync this connection/)).toBeTruthy();
  expect(within(group).queryByRole("combobox")).toBeNull();
});

it("offers no agent accounts when the plugin doesn't assign", () => {
  render(<Harness />);
  expect(screen.queryByRole("group", { name: "Agent accounts" })).toBeNull();
});
