import { describe, expect, it } from "vitest";
import { pluginApi4ManifestSchema } from "../plugin-api-4";
import { pluginManifestSchema } from "../plugins";
import { gitHubManifest } from "./fixtures/api-4-manifests";

/** The GitHub plugin's "Matt Pocock skills" profile, as its manifest ships it. */
function skillsProfile() {
  return {
    id: "matt-pocock-skills",
    name: "Matt Pocock skills",
    description: "Specs from /to-spec, backlog items from /to-tickets.",
    spec: { treeTop: true },
    with: [
      { when: { labels: ["ready-for-human"] }, with: "you" },
      { when: { labels: ["needs-info"] }, with: "someoneElse" },
      { when: { labels: ["ready-for-agent"] }, with: "agent" },
      { when: { assignee: "agent" }, with: "agent" },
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
      },
      nobody: { removeLabels: ["ready-for-agent", "ready-for-human"] },
    },
    reasonMarker: "Needs you:",
    stateBuckets: { Open: "notStarted", Closed: "done" },
    createAs: {
      spec: { labels: ["ready-for-agent"] },
      item: { labels: ["ready-for-agent"] },
    },
    handoffPrompts: {
      spec: "/implement-spec {{item.url}}",
      item: "/implement {{item.url}}",
    },
  };
}

/** The GitHub plugin's "Wayfinder" profile: a map is the spec. */
function wayfinderProfile() {
  return {
    id: "wayfinder",
    name: "Wayfinder",
    spec: { labels: ["wayfinder:map"], showAs: "Map" },
    with: [
      {
        when: {
          labels: ["wayfinder:grilling", "wayfinder:prototype"],
          assignee: "me",
        },
        with: "you",
      },
      { when: { labels: ["wayfinder:research"] }, with: "agent" },
    ],
  };
}

function withProfiles(profiles: unknown[]) {
  const manifest = gitHubManifest() as {
    capabilities: { connector: Record<string, unknown> };
  };
  return {
    ...manifest,
    capabilities: {
      ...manifest.capabilities,
      connector: {
        ...manifest.capabilities.connector,
        processProfiles: profiles,
      },
    },
  };
}

function issuesOf(manifest: unknown) {
  const result = pluginApi4ManifestSchema.safeParse(manifest);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.message);
}

describe("process profiles in a backlog plugin's manifest", () => {
  it("keeps the profiles a backlog plugin ships, in order", () => {
    const manifest = pluginApi4ManifestSchema.parse(
      withProfiles([skillsProfile(), wayfinderProfile()]),
    );
    const profiles = manifest.capabilities.connector?.processProfiles ?? [];
    expect(profiles.map((profile) => profile.name)).toEqual([
      "Matt Pocock skills",
      "Wayfinder",
    ]);
    expect(profiles[1]?.spec).toEqual({
      labels: ["wayfinder:map"],
      showAs: "Map",
    });
    expect(profiles[0]?.withChanges?.agent.assignee).toBe("unchanged");
  });

  it("reads them on plugin API 3 too", () => {
    const manifest = pluginManifestSchema.parse({
      id: "ajc-github",
      version: "3.0.0",
      apiVersion: 3,
      displayName: "GitHub",
      iconSvg: "<svg></svg>",
      entrypoint: "dist/index.js",
      connectionFields: [{ id: "token", label: "Token", type: "password" }],
      capabilities: { connector: { processProfiles: [wayfinderProfile()] } },
    });
    expect(manifest.capabilities.connector?.processProfiles).toHaveLength(1);
  });

  it("refuses two profiles with the same id", () => {
    expect(issuesOf(withProfiles([skillsProfile(), skillsProfile()]))).toEqual([
      expect.stringContaining("matt-pocock-skills"),
    ]);
  });

  it.each([
    ["no spec rule", {}],
    ["two spec rules", { treeTop: true, labels: ["spec"] }],
  ])("refuses a profile with %s", (_case, spec) => {
    expect(
      issuesOf(withProfiles([{ ...wayfinderProfile(), spec }])),
    ).not.toEqual([]);
  });

  it("refuses a misspelt key, so a typo is not silently ignored", () => {
    expect(
      issuesOf(
        withProfiles([{ ...wayfinderProfile(), reasonMarkr: "Needs you:" }]),
      ),
    ).not.toEqual([]);
  });

  it("refuses a With nobody can read", () => {
    expect(
      issuesOf(
        withProfiles([
          { ...wayfinderProfile(), with: [{ when: {}, with: "robot" }] },
        ]),
      ),
    ).not.toEqual([]);
  });
});
