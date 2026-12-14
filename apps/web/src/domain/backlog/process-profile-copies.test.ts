import { describe, expect, it } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import {
  copyProfile,
  copiesThePluginChanged,
  copyStatus,
  deleteCopy,
  editCopy,
  foldUnchanged,
  compareProfiles,
  keepCopy,
  listedProfiles,
  normalizeProcessSettings,
  profileRulesText,
  readProcess,
  resetCopy,
  type ProcessConnection,
  type ProcessSettings,
} from "@/domain/backlog/process-profiles";

/*
 * Copies of a plugin's process profiles (#1089, spec #1067): stored on
 * this computer, marked Customized, with Reset; the plugin's later
 * changes show with Compare and Reset; profiles not copied follow the
 * plugin.
 */

const wayfinder: ProcessProfile = {
  id: "wayfinder",
  name: "Wayfinder",
  spec: { labels: ["wayfinder:map"], showAs: "Map" },
  with: [{ when: { labels: ["ready-for-agent"] }, with: "agent" }],
};
const skills: ProcessProfile = {
  id: "matt-pocock-skills",
  name: "Matt Pocock skills",
  spec: { treeTop: true },
  with: [],
};
const shipped = [skills, wayfinder];

function gitHub(
  settings?: ProcessSettings,
  available: readonly ProcessProfile[] = shipped,
): ProcessConnection {
  return {
    connectionId: "github-1",
    available,
    ...(settings ? { settings } : {}),
  };
}

const ajour = {
  sourceConnectionId: "github-1",
  sourceProjectName: "les-cabochons/ajour",
};

describe("copying a plugin's profile", () => {
  it("puts the copy where the plugin's profile was on, and reads with the copy", () => {
    const { settings, copyId } = copyProfile(
      {
        profileIds: ["matt-pocock-skills", "wayfinder"],
        projects: { "acme/site": ["wayfinder"] },
      },
      shipped,
      "wayfinder",
    );

    expect(copyId).toMatch(/^copy:/);
    expect(settings.profileIds).toEqual(["matt-pocock-skills", copyId]);
    expect(settings.projects?.["acme/site"]).toEqual([copyId]);
    const [, copy] = readProcess({
      connections: [gitHub(settings)],
    }).profilesFor(ajour);
    expect(copy).toMatchObject({
      id: copyId,
      name: "Wayfinder",
      spec: wayfinder.spec,
      with: wayfinder.with,
    });
  });
});

describe("editing a copy", () => {
  const copied = () =>
    copyProfile({ profileIds: ["wayfinder"] }, shipped, "wayfinder");

  it("saves the name, description and rules the user typed", () => {
    const { settings, copyId } = copied();
    const rules = JSON.parse(
      profileRulesText(settings.copies![0]!.profile),
    ) as Record<string, unknown>;
    expect(rules).not.toHaveProperty("id");
    expect(rules).not.toHaveProperty("name");

    const result = editCopy(settings, copyId, {
      name: "Wayfinder, our labels",
      description: "Maps carry our team's label.",
      rules: JSON.stringify({
        ...rules,
        spec: { labels: ["team:map"], showAs: "Map" },
      }),
    });

    expect(result.kind).toBe("saved");
    if (result.kind !== "saved") return;
    const [copy] = readProcess({
      connections: [gitHub(result.settings)],
    }).profilesFor(ajour);
    expect(copy).toMatchObject({
      id: copyId,
      name: "Wayfinder, our labels",
      description: "Maps carry our team's label.",
      spec: { labels: ["team:map"], showAs: "Map" },
    });
  });

  it("refuses rules a plugin couldn't ship, saying where", () => {
    const { settings, copyId } = copied();
    expect(
      editCopy(settings, copyId, {
        name: "Wayfinder",
        description: "",
        rules: '{ "spec": { "labels": [] }, "colour": "red" }',
      }),
    ).toEqual({
      kind: "invalid",
      problems: expect.arrayContaining([
        {
          field: "rules",
          message: expect.stringContaining("spec.labels"),
        },
        { field: "rules", message: expect.stringContaining("colour") },
      ]),
    });
    expect(
      editCopy(settings, copyId, {
        name: "",
        description: "x".repeat(241),
        rules: "{",
      }),
    ).toEqual({
      kind: "invalid",
      problems: [
        { field: "name", message: "Give the profile a name." },
        { field: "rules", message: expect.stringContaining("JSON") },
      ],
    });
    expect(
      editCopy(settings, copyId, {
        name: "Wayfinder",
        description: "x".repeat(241),
        rules: profileRulesText(settings.copies![0]!.profile),
      }),
    ).toEqual({
      kind: "invalid",
      problems: [{ field: "description", message: expect.any(String) }],
    });
  });
});

describe("a copy's hand off prompts (#1088)", () => {
  const copied = () =>
    copyProfile({ profileIds: ["wayfinder"] }, shipped, "wayfinder");
  it("refuses a prompt with a slot a hand off doesn't fill, saying where", () => {
    const { settings, copyId } = copied();
    expect(
      editCopy(settings, copyId, {
        name: "Wayfinder",
        description: "",
        rules: JSON.stringify({
          spec: { labels: ["wayfinder:map"] },
          handoffPrompts: { item: "/implement {{item.nope}}" },
        }),
      }),
    ).toEqual({
      kind: "invalid",
      problems: [
        {
          field: "rules",
          message:
            "handoffPrompts.item: The template uses {{item.nope}}, which Ajour does not fill.",
        },
      ],
    });
  });

  it("keeps a copy saved before Ajour checked its prompts", () => {
    const { settings, copyId } = copied();
    const stored = JSON.parse(JSON.stringify({ c: settings }));
    stored.c.copies[0].profile.handoffPrompts = { item: "{{item.nope}}" };
    const restored = normalizeProcessSettings(stored)!.c!;
    expect(restored.copies?.[0]?.profile).toMatchObject({
      id: copyId,
      handoffPrompts: { item: "{{item.nope}}" },
    });
  });
});

describe("when the plugin changes a profile the user copied", () => {
  const wayfinderV2: ProcessProfile = {
    ...wayfinder,
    with: [
      ...wayfinder.with,
      { when: { labels: ["ready-for-human"] }, with: "you" },
    ],
  };

  function editedCopy() {
    const { settings, copyId } = copyProfile(
      { profileIds: ["wayfinder"] },
      shipped,
      "wayfinder",
    );
    const edited = editCopy(settings, copyId, {
      name: "Our Wayfinder",
      description: "",
      rules: profileRulesText(settings.copies![0]!.profile),
    });
    if (edited.kind !== "saved") throw new Error("edit refused");
    return { settings: edited.settings, copyId };
  }

  it("says nothing changed while the plugin ships what the user copied", () => {
    const { settings, copyId } = editedCopy();
    expect(copyStatus(settings, copyId, shipped)).toEqual({
      kind: "unchanged",
      plugin: wayfinder,
    });
  });

  it("says nothing changed after a restart fills in the manifest's defaults", () => {
    const bare = {
      id: "wayfinder",
      name: "Wayfinder",
      spec: { labels: ["wayfinder:map"] },
      withChanges: {
        agent: { addLabels: ["ready-for-agent"] },
        you: { addLabels: ["ready-for-human"] },
        nobody: {},
      },
    } as ProcessProfile;
    const { settings, copyId } = copyProfile(
      { profileIds: ["wayfinder"] },
      [bare],
      "wayfinder",
    );
    const restored = normalizeProcessSettings(
      JSON.parse(JSON.stringify({ c: settings })),
    )!.c!;
    expect(restored.copies![0]!.base).toMatchObject({
      with: [],
      withChanges: { nobody: { assignee: "unchanged" } },
    });
    expect(copyStatus(restored, copyId, [bare]).kind).toBe("unchanged");
  });

  it("says the plugin's version changed, and the copy keeps reading", () => {
    const { settings, copyId } = editedCopy();
    expect(copyStatus(settings, copyId, [skills, wayfinderV2])).toEqual({
      kind: "pluginChanged",
      was: wayfinder,
      plugin: wayfinderV2,
    });
    const [copy] = readProcess({
      connections: [gitHub(settings, [skills, wayfinderV2])],
    }).profilesFor(ajour);
    expect(copy).toMatchObject({ name: "Our Wayfinder", with: wayfinder.with });
  });

  it("resets the copy to the plugin's version, keeping it on", () => {
    const { settings, copyId } = editedCopy();
    const reset = resetCopy(settings, copyId, [skills, wayfinderV2]);
    expect(reset.profileIds).toEqual([copyId]);
    expect(copyStatus(reset, copyId, [skills, wayfinderV2]).kind).toBe(
      "unchanged",
    );
    const [copy] = readProcess({
      connections: [gitHub(reset, [skills, wayfinderV2])],
    }).profilesFor(ajour);
    expect(copy).toEqual({ ...wayfinderV2, id: copyId });
  });

  it("keeps the user's copy and stops saying the plugin changed", () => {
    const { settings, copyId } = editedCopy();
    const kept = keepCopy(settings, copyId, [skills, wayfinderV2]);
    expect(copyStatus(kept, copyId, [skills, wayfinderV2]).kind).toBe(
      "unchanged",
    );
    const [copy] = readProcess({
      connections: [gitHub(kept, [skills, wayfinderV2])],
    }).profilesFor(ajour);
    expect(copy).toMatchObject({ name: "Our Wayfinder", with: wayfinder.with });
  });

  it("keeps a copy of a profile the plugin no longer ships, without Reset", () => {
    const { settings, copyId } = editedCopy();
    expect(copyStatus(settings, copyId, [skills])).toEqual({ kind: "gone" });
    expect(
      readProcess({ connections: [gitHub(settings, [skills])] }).profilesFor(
        ajour,
      ),
    ).toMatchObject([{ id: copyId, name: "Our Wayfinder" }]);
  });
});

describe("deleting a copy", () => {
  it("puts the plugin's profile back where the copy was on", () => {
    const { settings, copyId } = copyProfile(
      {
        profileIds: ["wayfinder", "matt-pocock-skills"],
        projects: { "acme/site": ["matt-pocock-skills", "wayfinder"] },
      },
      shipped,
      "wayfinder",
    );
    expect(deleteCopy(settings, copyId, shipped)).toEqual({
      profileIds: ["wayfinder", "matt-pocock-skills"],
      projects: { "acme/site": ["matt-pocock-skills", "wayfinder"] },
    });
  });

  it("only drops the copy where the plugin's profile is on too", () => {
    const { settings, copyId } = copyProfile(
      { profileIds: ["wayfinder"] },
      shipped,
      "wayfinder",
    );
    const both = { ...settings, profileIds: [copyId, "wayfinder"] };
    expect(deleteCopy(both, copyId, shipped)).toEqual({
      profileIds: ["wayfinder"],
    });
  });

  it("keeps the order of a plugin's profile that is on already", () => {
    const { settings, copyId } = copyProfile(
      { profileIds: ["wayfinder"], projects: { "acme/site": ["wayfinder"] } },
      shipped,
      "wayfinder",
    );
    const lists = {
      ...settings,
      profileIds: [copyId, "matt-pocock-skills", "wayfinder"],
      projects: { "acme/site": [copyId, "matt-pocock-skills", "wayfinder"] },
    };
    expect(deleteCopy(lists, copyId, shipped)).toEqual({
      profileIds: ["matt-pocock-skills", "wayfinder"],
      projects: { "acme/site": ["matt-pocock-skills", "wayfinder"] },
    });
  });

  it("doesn't put back a profile the plugin no longer ships", () => {
    const { settings, copyId } = copyProfile(
      { profileIds: ["matt-pocock-skills", "wayfinder"] },
      shipped,
      "wayfinder",
    );
    expect(deleteCopy(settings, copyId, [skills])).toEqual({
      profileIds: ["matt-pocock-skills"],
    });
  });
});

describe("profiles not copied", () => {
  it("follow the plugin", () => {
    const { settings } = copyProfile(
      { profileIds: ["matt-pocock-skills", "wayfinder"] },
      shipped,
      "wayfinder",
    );
    const skillsV2 = { ...skills, description: "Now with maps." };
    const [first] = readProcess({
      connections: [gitHub(settings, [skillsV2, wayfinder])],
    }).profilesFor(ajour);
    expect(first).toEqual(skillsV2);
  });
});

describe("stored copies", () => {
  it("come back as saved, and a copy that can't be read is dropped", () => {
    const { settings, copyId } = copyProfile(
      { profileIds: ["wayfinder"] },
      shipped,
      "wayfinder",
    );
    const stored = JSON.parse(
      JSON.stringify({
        "github-1": {
          ...settings,
          copies: [
            ...settings.copies!,
            { from: "wayfinder", base: wayfinder, profile: { name: "Broken" } },
            {
              from: "wayfinder",
              base: wayfinder,
              // Not a copy's id: it would stand in for the plugin's profile.
              profile: { ...wayfinder, name: "Impostor" },
            },
            "nonsense",
          ],
        },
        "github-2": {
          profileIds: [],
          copies: [{ from: "skills", base: skills, profile: skills }],
        },
      }),
    ) as unknown;

    expect(normalizeProcessSettings(stored)).toEqual({
      "github-1": { profileIds: [copyId], copies: settings.copies },
    });
  });

  it("keep a connection whose only setting is a copy", () => {
    const { settings } = copyProfile(undefined, shipped, "wayfinder");
    expect(settings.profileIds).toEqual([]);
    expect(
      normalizeProcessSettings(JSON.parse(JSON.stringify({ c: settings }))),
    ).toEqual({ c: settings });
  });
});

describe("comparing the plugin's versions", () => {
  it("lists the lines the plugin added and removed, between unchanged ones", () => {
    const before: ProcessProfile = {
      ...wayfinder,
      description: "Maps and tickets.",
    };
    const after: ProcessProfile = {
      ...wayfinder,
      description: "Maps, research and grilling.",
      reasonMarker: "Needs you:",
    };
    const lines = compareProfiles(before, after);
    const changed = lines.filter((line) => line.kind !== "same");
    expect(changed).toEqual([
      { kind: "removed", text: '  "description": "Maps and tickets.",' },
      {
        kind: "added",
        text: '  "description": "Maps, research and grilling.",',
      },
      { kind: "added", text: '  "reasonMarker": "Needs you:"' },
    ]);
    expect(lines[0]).toEqual({ kind: "same", text: "{" });
    expect(lines.at(-1)).toEqual({ kind: "same", text: "}" });
  });
});

describe("the profiles the Process section lists", () => {
  it("puts each copy after the plugin's profile, and a copy whose profile is gone last", () => {
    let settings = copyProfile(undefined, shipped, "wayfinder").settings;
    settings = copyProfile(settings, shipped, "matt-pocock-skills").settings;
    settings = copyProfile(settings, shipped, "wayfinder").settings;
    const listed = (available: readonly ProcessProfile[]) =>
      listedProfiles(available, settings).map((entry) => entry.id);

    expect(listed(shipped)).toEqual([
      "matt-pocock-skills",
      "copy:matt-pocock-skills",
      "wayfinder",
      "copy:wayfinder",
      "copy:wayfinder-2",
    ]);
    expect(listed([wayfinder])).toEqual([
      "wayfinder",
      "copy:wayfinder",
      "copy:wayfinder-2",
      "copy:matt-pocock-skills",
    ]);
  });
});

describe("folding a comparison", () => {
  it("keeps three lines around each change and counts the rest", () => {
    const same = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        kind: "same" as const,
        text: `line ${i}`,
      }));
    const lines = [
      ...same(10),
      { kind: "added" as const, text: "new" },
      ...same(5),
    ];
    expect(foldUnchanged(lines)).toEqual([
      { kind: "folded", count: 7 },
      ...lines.slice(7, 14),
      { kind: "folded", count: 2 },
    ]);
    expect(foldUnchanged(same(4))).toEqual([{ kind: "folded", count: 4 }]);
  });
});

describe("a copy's id", () => {
  it("is never one a list still names, even after its copy was dropped", () => {
    const { settings } = copyProfile(
      { profileIds: ["copy:wayfinder"], projects: { a: ["copy:wayfinder-2"] } },
      shipped,
      "wayfinder",
    );
    expect(settings.copies?.map((copy) => copy.profile.id)).toEqual([
      "copy:wayfinder-3",
    ]);
  });
});

describe("the copies the plugin changed, for the connection's row", () => {
  it("names each copy whose plugin version changed", () => {
    let settings = copyProfile(undefined, shipped, "wayfinder").settings;
    settings = copyProfile(settings, shipped, "matt-pocock-skills").settings;
    const wayfinderV2 = { ...wayfinder, reasonMarker: "Needs you:" };
    expect(copiesThePluginChanged(settings, shipped)).toEqual([]);
    expect(
      copiesThePluginChanged(settings, [skills, wayfinderV2]).map(
        (entry) => entry.name,
      ),
    ).toEqual(["Wayfinder"]);
    expect(copiesThePluginChanged(undefined, shipped)).toEqual([]);
  });
});
