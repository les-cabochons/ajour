import { describe, expect, it } from "vitest";
import type { ProcessProfile } from "@ajour/shared";
import {
  createdTopApplies,
  moveTurnedOnProfile,
  normalizeProcessSettings,
  overridableSourceProjects,
  planWithChange,
  projectOverride,
  readProcess,
  setTurnedOnProfiles,
  specTreeScopeOf,
  turnProfile,
  type ProcessConnection,
  type ProcessWithFacts,
} from "@/domain/backlog/process-profiles";

function profile(id: string, name: string): ProcessProfile {
  return { id, name, spec: { treeTop: true }, with: [] };
}

const skills = profile("matt-pocock-skills", "Matt Pocock skills");
const wayfinder: ProcessProfile = {
  ...profile("wayfinder", "Wayfinder"),
  spec: { labels: ["wayfinder:map"], showAs: "Map" },
};

function gitHub(settings?: ProcessConnection["settings"]): ProcessConnection {
  return {
    connectionId: "github-1",
    available: [skills, wayfinder],
    ...(settings ? { settings } : {}),
  };
}

const names = (profiles: readonly ProcessProfile[]) =>
  profiles.map((entry) => entry.name);

describe("the process profiles a connection turns on", () => {
  it("turns none on until the user does", () => {
    const process = readProcess({ connections: [gitHub()] });
    expect(process.isOn("github-1")).toBe(false);
    expect(
      process.profilesFor({
        sourceConnectionId: "github-1",
        sourceProjectName: "les-cabochons/ajour",
      }),
    ).toEqual([]);
  });

  it("gives a connection's profiles in the user's order", () => {
    const process = readProcess({
      connections: [
        gitHub({ profileIds: ["wayfinder", "matt-pocock-skills"] }),
      ],
    });
    expect(process.isOn("github-1")).toBe(true);
    expect(
      names(process.profilesFor({ sourceConnectionId: "github-1" })),
    ).toEqual(["Wayfinder", "Matt Pocock skills"]);
  });

  it("lets a source project override the connection's list", () => {
    const process = readProcess({
      connections: [
        gitHub({
          profileIds: ["matt-pocock-skills"],
          projects: { "acme/site": ["wayfinder"], "acme/legacy": [] },
        }),
      ],
    });
    const of = (sourceProjectName: string) =>
      names(
        process.profilesFor({
          sourceConnectionId: "github-1",
          sourceProjectName,
        }),
      );
    expect(of("acme/site")).toEqual(["Wayfinder"]);
    expect(of("acme/legacy")).toEqual([]);
    expect(of("les-cabochons/ajour")).toEqual(["Matt Pocock skills"]);
  });

  it("counts a connection on when only one of its source projects turns a profile on", () => {
    const process = readProcess({
      connections: [
        gitHub({ profileIds: [], projects: { "acme/site": ["wayfinder"] } }),
      ],
    });
    expect(process.isOn("github-1")).toBe(true);
  });

  it("skips a profile the plugin no longer ships, and keeps the user's choice", () => {
    const process = readProcess({
      connections: [gitHub({ profileIds: ["retired", "wayfinder"] })],
    });
    expect(
      names(process.profilesFor({ sourceConnectionId: "github-1" })),
    ).toEqual(["Wayfinder"]);
  });

  it("turns nothing on for an item outside every connection", () => {
    const process = readProcess({
      connections: [gitHub({ profileIds: ["wayfinder"] })],
    });
    expect(process.profilesFor({})).toEqual([]);
    expect(process.profilesFor({ sourceConnectionId: "jira-1" })).toEqual([]);
    expect(process.isOn("jira-1")).toBe(false);
  });
});

describe("turning profiles on and off", () => {
  it("sets the connection's ordered list", () => {
    expect(
      setTurnedOnProfiles(undefined, {}, ["wayfinder", "matt-pocock-skills"]),
    ).toEqual({ profileIds: ["wayfinder", "matt-pocock-skills"] });
  });

  it("sets a source project's override, and removes it", () => {
    const withOverride = setTurnedOnProfiles(
      { profileIds: ["matt-pocock-skills"] },
      { sourceProjectName: "acme/site" },
      [],
    );
    expect(withOverride).toEqual({
      profileIds: ["matt-pocock-skills"],
      projects: { "acme/site": [] },
    });
    expect(
      setTurnedOnProfiles(
        withOverride,
        { sourceProjectName: "acme/site" },
        undefined,
      ),
    ).toEqual({ profileIds: ["matt-pocock-skills"] });
  });

  it("stores nothing once every profile is off and no override is left", () => {
    expect(
      setTurnedOnProfiles({ profileIds: ["wayfinder"] }, {}, []),
    ).toBeUndefined();
  });

  it("drops a repeated profile", () => {
    expect(
      setTurnedOnProfiles(undefined, {}, ["wayfinder", "wayfinder"]),
    ).toEqual({ profileIds: ["wayfinder"] });
  });
});

describe("stored process settings", () => {
  it("keeps what it can read and drops the rest", () => {
    expect(
      normalizeProcessSettings({
        "github-1": {
          profileIds: ["wayfinder", 3, "wayfinder"],
          projects: { "acme/site": ["matt-pocock-skills"], bad: "x" },
        },
        "github-2": { profileIds: [] },
        "github-3": "nonsense",
      }),
    ).toEqual({
      "github-1": {
        profileIds: ["wayfinder"],
        projects: { "acme/site": ["matt-pocock-skills"] },
      },
    });
    expect(normalizeProcessSettings(undefined)).toBeUndefined();
    expect(normalizeProcessSettings([])).toBeUndefined();
  });
});

describe("the source projects that can override a connection's list", () => {
  it("names each synced source project of the connection once, in order", () => {
    const item = (sourceConnectionId: string, sourceProjectName?: string) => ({
      sourceConnectionId,
      ...(sourceProjectName ? { sourceProjectName } : {}),
    });
    expect(
      overridableSourceProjects(
        [
          item("github-1", "les-cabochons/ajour"),
          item("github-1", "acme/site"),
          item("github-1", "acme/site"),
          item("github-1"),
          item("github-2", "other/repo"),
        ],
        "github-1",
      ),
    ).toEqual(["acme/site", "les-cabochons/ajour"]);
  });
});

describe("editing one scope's ordered list", () => {
  it("turns a profile on at the end, and off where it was", () => {
    expect(turnProfile(["wayfinder"], "matt-pocock-skills", true)).toEqual([
      "wayfinder",
      "matt-pocock-skills",
    ]);
    expect(
      turnProfile(["wayfinder", "matt-pocock-skills"], "wayfinder", false),
    ).toEqual(["matt-pocock-skills"]);
    expect(turnProfile(["wayfinder"], "wayfinder", true)).toEqual([
      "wayfinder",
    ]);
  });

  it("moves a profile past the next one the plugin ships, keeping a retired id in place", () => {
    const shipped = new Set(["matt-pocock-skills", "wayfinder"]);
    expect(
      moveTurnedOnProfile(
        ["matt-pocock-skills", "retired", "wayfinder"],
        shipped,
        "wayfinder",
        -1,
      ),
    ).toEqual(["wayfinder", "retired", "matt-pocock-skills"]);
    expect(
      moveTurnedOnProfile(
        ["wayfinder", "matt-pocock-skills"],
        shipped,
        "wayfinder",
        -1,
      ),
    ).toEqual(["wayfinder", "matt-pocock-skills"]);
  });
});

describe("source projects named like an object's members", () => {
  const memberNames = ["constructor", "toString", "__proto__"];

  it.each(memberNames)(
    "follows the connection's list in %s until it has its own",
    (name) => {
      const settings = setTurnedOnProfiles(
        { profileIds: ["wayfinder"] },
        { sourceProjectName: "les-cabochons/ajour" },
        ["matt-pocock-skills"],
      );
      const process = readProcess({ connections: [gitHub(settings)] });
      expect(
        names(
          process.profilesFor({
            sourceConnectionId: "github-1",
            sourceProjectName: name,
          }),
        ),
      ).toEqual(["Wayfinder"]);
      expect(projectOverride(settings, name)).toBeUndefined();
    },
  );

  it.each(memberNames)("keeps an override saved for %s", (name) => {
    const saved = setTurnedOnProfiles(
      { profileIds: ["wayfinder"] },
      { sourceProjectName: name },
      ["matt-pocock-skills"],
    );
    expect(projectOverride(saved, name)).toEqual(["matt-pocock-skills"]);
    expect(Object.keys(saved?.projects ?? {})).toEqual([name]);

    const stored = normalizeProcessSettings(
      JSON.parse(JSON.stringify({ "github-1": saved })),
    );
    expect(projectOverride(stored?.["github-1"], name)).toEqual([
      "matt-pocock-skills",
    ]);
    const process = readProcess({
      connections: [gitHub(stored?.["github-1"])],
    });
    expect(
      names(
        process.profilesFor({
          sourceConnectionId: "github-1",
          sourceProjectName: name,
        }),
      ),
    ).toEqual(["Matt Pocock skills"]);

    expect(
      setTurnedOnProfiles(saved, { sourceProjectName: name }, undefined),
    ).toEqual({ profileIds: ["wayfinder"] });
  });
});

describe("putting an item with agent, you or nobody", () => {
  const triage: ProcessProfile = {
    ...profile("triage", "Triage"),
    with: [
      { when: { labels: ["ready-for-human"] }, with: "you" },
      { when: { labels: ["ready-for-agent"] }, with: "agent" },
      { when: { assignee: "someoneElse" }, with: "someoneElse" },
    ],
    withChanges: {
      you: {
        addLabels: ["ready-for-human"],
        removeLabels: ["ready-for-agent"],
        assignee: "me",
      },
      agent: {
        addLabels: ["ready-for-agent"],
        removeLabels: ["ready-for-human"],
        assignee: "unchanged",
      },
      nobody: {
        removeLabels: ["ready-for-agent", "ready-for-human"],
        assignee: "unassigned",
      },
    },
  };
  const open: ProcessWithFacts = {
    labels: ["bug", "ready-for-agent"],
    state: "Open",
    assignee: "nobody",
    done: false,
  };

  it("gives the change to write and the item as it will read", () => {
    expect(planWithChange(triage, open, "you")).toEqual({
      kind: "write",
      change: triage.withChanges!.you,
      after: {
        labels: ["bug", "ready-for-human"],
        state: "Open",
        assignee: "me",
        done: false,
      },
    });
  });

  it("refuses a change that leaves the item with someone else", () => {
    const assigned = {
      ...open,
      labels: ["bug"],
      assignee: "someoneElse" as const,
    };
    expect(planWithChange(triage, assigned, "nobody")).toEqual({
      kind: "write",
      change: triage.withChanges!.nobody,
      after: { ...assigned, assignee: "nobody" },
    });
    const broken: ProcessProfile = {
      ...triage,
      withChanges: {
        ...triage.withChanges!,
        nobody: { removeLabels: ["ready-for-agent"], assignee: "unchanged" },
      },
    };
    expect(planWithChange(broken, assigned, "nobody")).toEqual({
      kind: "refused",
      reason:
        "Triage can't put this item with nobody: its rules would leave it with someone else.",
    });
  });

  it("refuses when the profile writes no With changes", () => {
    expect(planWithChange(skills, open, "agent")).toEqual({
      kind: "refused",
      reason:
        "Matt Pocock skills doesn't say how to put an item with an agent.",
    });
  });

  it("reads done from the state a change writes", () => {
    const closing: ProcessProfile = {
      ...profile("closing", "Closing"),
      with: [
        { when: { done: true }, with: "nobody" },
        { when: {}, with: "you" },
      ],
      withChanges: {
        you: { state: "Open", assignee: "unchanged" },
        agent: { assignee: "unchanged" },
        nobody: { state: "Closed", assignee: "unchanged" },
      },
      stateBuckets: { Open: "notStarted", Closed: "done" },
    };
    expect(planWithChange(closing, open, "nobody")).toMatchObject({
      kind: "write",
      after: { state: "Closed", done: true },
    });
    expect(
      planWithChange(closing, { ...open, state: "Closed", done: true }, "you"),
    ).toMatchObject({ kind: "write", after: { state: "Open", done: false } });
  });

  it("falls back to the plugin's state category for a state the profile doesn't bucket", () => {
    const closing: ProcessProfile = {
      ...profile("closing", "Closing"),
      with: [
        { when: { done: true }, with: "nobody" },
        { when: {}, with: "you" },
      ],
      withChanges: {
        you: { state: "Open", assignee: "unchanged" },
        agent: { assignee: "unchanged" },
        nobody: { state: "Closed", assignee: "unchanged" },
      },
    };
    const stateDone = (state: string) =>
      state === "Closed" ? true : state === "Open" ? false : undefined;

    expect(planWithChange(closing, open, "nobody", stateDone)).toMatchObject({
      kind: "write",
      after: { state: "Closed", done: true },
    });
    expect(
      planWithChange(
        closing,
        { ...open, state: "Closed", done: true },
        "you",
        stateDone,
      ),
    ).toMatchObject({ kind: "write", after: { state: "Open", done: false } });
    expect(planWithChange(closing, open, "nobody")).toMatchObject({
      kind: "refused",
    });
  });
});

describe("the spec trees a sync asks for (ADR 0036)", () => {
  it("asks for none while no profile is on", () => {
    expect(specTreeScopeOf(gitHub())).toBeUndefined();
    expect(specTreeScopeOf(gitHub({ profileIds: [] }))).toBeUndefined();
    expect(
      specTreeScopeOf(gitHub({ profileIds: ["retired"] })),
    ).toBeUndefined();
  });

  it("sends the spec rules of the profiles on, in order, without how they show", () => {
    expect(
      specTreeScopeOf(
        gitHub({ profileIds: ["wayfinder", "matt-pocock-skills"] }),
      ),
    ).toEqual({ rules: [{ labels: ["wayfinder:map"] }, { treeTop: true }] });
  });

  it("sends each source project's own rules, none where it turns every profile off", () => {
    const projects = Object.create(null) as Record<string, string[]>;
    projects["acme/web"] = ["wayfinder"];
    projects["acme/legacy"] = [];
    expect(
      specTreeScopeOf(gitHub({ profileIds: ["matt-pocock-skills"], projects })),
    ).toEqual({
      rules: [{ treeTop: true }],
      projects: {
        "acme/web": [{ labels: ["wayfinder:map"] }],
        "acme/legacy": [],
      },
    });
  });

  it("asks for a source project's trees when only its override turns a profile on", () => {
    const projects = Object.create(null) as Record<string, string[]>;
    projects["acme/web"] = ["wayfinder"];
    expect(specTreeScopeOf(gitHub({ profileIds: [], projects }))).toEqual({
      rules: [],
      projects: { "acme/web": [{ labels: ["wayfinder:map"] }] },
    });
  });

  it("reads a copy's own spec rule, once when two profiles share it", () => {
    const copy: ProcessProfile = {
      ...skills,
      id: "copy:matt-pocock-skills",
      spec: { itemTypes: ["Spec"] },
    };
    expect(
      specTreeScopeOf(
        gitHub({
          profileIds: ["copy:matt-pocock-skills", "matt-pocock-skills"],
          copies: [{ from: skills.id, base: skills, profile: copy }],
        }),
      ),
    ).toEqual({ rules: [{ itemTypes: ["Spec"] }, { treeTop: true }] });
    expect(
      specTreeScopeOf({
        ...gitHub({ profileIds: ["matt-pocock-skills", "other"] }),
        available: [skills, profile("other", "Other")],
      }),
    ).toEqual({ rules: [{ treeTop: true }] });
  });

  it("sends a spec an agent created while its profile, or a copy of it, applies to its project (#1091)", () => {
    const copy: ProcessProfile = { ...skills, id: "copy:matt-pocock-skills" };
    const created = [
      { sourceId: "pdf", profileId: skills.id, sourceProject: "acme/api" },
      { sourceId: "map", profileId: "wayfinder", sourceProject: "acme/api" },
    ];
    const createdOf = (settings: Parameters<typeof gitHub>[0]) =>
      specTreeScopeOf(gitHub(settings), created)?.created;

    expect(
      createdOf({ profileIds: ["matt-pocock-skills", "wayfinder"] }),
    ).toEqual(["pdf", "map"]);
    expect(createdOf({ profileIds: ["wayfinder"] })).toEqual(["map"]);
    expect(
      createdOf({
        profileIds: ["copy:matt-pocock-skills"],
        copies: [{ from: skills.id, base: skills, profile: copy }],
      }),
    ).toEqual(["pdf"]);
  });

  it("counts a created spec's profile only while the plugin still ships it, as the sync's scope does (#1091)", () => {
    const pdf = {
      sourceId: "pdf",
      profileId: skills.id,
      sourceProject: "acme/api",
    };
    const map = {
      sourceId: "map",
      profileId: wayfinder.id,
      sourceProject: "acme/api",
    };
    // Both are still turned on, but the plugin no longer ships Wayfinder.
    const connection = {
      ...gitHub({ profileIds: [skills.id, wayfinder.id] }),
      available: [skills],
    };

    expect(createdTopApplies(connection, pdf)).toBe(true);
    expect(createdTopApplies(connection, map)).toBe(false);
    expect(specTreeScopeOf(connection, [pdf, map])?.created).toEqual(["pdf"]);
    expect(createdTopApplies(gitHub(), pdf)).toBe(false);
  });

  it("matches a created spec's project to the connection's per-project profiles without case (#1091)", () => {
    // The agent wrote acme/API; the user's override names the repository as GitHub spells it.
    const created = [
      { sourceId: "pdf", profileId: skills.id, sourceProject: "acme/API" },
    ];

    expect(
      specTreeScopeOf(
        gitHub({ profileIds: [], projects: { "Acme/Api": [skills.id] } }),
        created,
      )?.created,
    ).toEqual(["pdf"]);
  });
});
