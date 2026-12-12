import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  processProfilesCapabilitySchema,
  type ProcessProfile,
  type ProcessWith,
  type ProcessWithChange,
} from "@ajour/shared";

/**
 * The guard on the profiles a plugin really ships: each With change must
 * put an item with the With it names, under the same profile's With rules.
 * The GitHub plugin's plugin.json is read from the fixture the desktop
 * catalog test installs, a copy of the plugins commit the entry was built
 * from.
 *
 * Until the process profile module reads With and applies changes, the two
 * small helpers below do it the way ADR 0033 and the profile schema
 * describe: rules in order, first match wins, no match is nobody.
 */

type Assignee = "me" | "agent" | "someoneElse" | "nobody";

interface Item {
  labels: readonly string[];
  state: string;
  assignee: Assignee;
  itemType: string;
  done: boolean;
}

function withOf(profile: ProcessProfile, item: Item): ProcessWith {
  const rule = profile.with.find(({ when }) => {
    if (when.labels && !when.labels.some((l) => item.labels.includes(l))) {
      return false;
    }
    if (when.states && !when.states.includes(item.state)) return false;
    if (when.assignee && when.assignee !== item.assignee) return false;
    if (when.itemTypes && !when.itemTypes.includes(item.itemType)) {
      return false;
    }
    if (when.done !== undefined && when.done !== item.done) return false;
    return true;
  });
  return rule?.with ?? "nobody";
}

function applyChange(item: Item, change: ProcessWithChange): Item {
  const removed = item.labels.filter(
    (label) => !change.removeLabels?.includes(label),
  );
  const labels = [
    ...removed,
    ...(change.addLabels ?? []).filter((label) => !removed.includes(label)),
  ];
  const assignee: Assignee =
    change.assignee === "unchanged"
      ? item.assignee
      : change.assignee === "unassigned"
        ? "nobody"
        : change.assignee;
  return { ...item, labels, assignee, state: change.state ?? item.state };
}

const shippedGitHubProfiles = processProfilesCapabilitySchema.parse(
  (
    JSON.parse(
      readFileSync(
        new URL(
          "../../../../desktop/fixtures/ajour-plugins-github-process-profiles-plugin.json",
          import.meta.url,
        ),
        "utf8",
      ),
    ) as {
      capabilities: { connector: { processProfiles: unknown } };
    }
  ).capabilities.connector.processProfiles,
);

/**
 * The labels an item of each profile carries before the change: none, each
 * label the process writes, and the ones that compete.
 */
const representativeLabels: Record<string, readonly (readonly string[])[]> = {
  "matt-pocock-skills": [
    [],
    ["ready-for-human"],
    ["needs-info"],
    ["ready-for-agent"],
    ["needs-info", "ready-for-agent"],
    ["ready-for-human", "ready-for-agent"],
    ["ready-for-human", "needs-info"],
    ["bug"],
  ],
  wayfinder: [
    ["wayfinder:grilling"],
    ["wayfinder:prototype"],
    ["wayfinder:research"],
    ["wayfinder:task"],
  ],
};

const assignees: readonly Assignee[] = ["me", "agent", "someoneElse", "nobody"];
const targets = ["agent", "you", "nobody"] as const;

function itemsOf(profile: ProcessProfile): Item[] {
  return (representativeLabels[profile.id] ?? []).flatMap((labels) =>
    assignees.map((assignee) => ({
      labels,
      state: "Open",
      assignee,
      itemType: "Issue",
      done: false,
    })),
  );
}

describe("the GitHub plugin's process profiles", () => {
  it("ships the profiles this guard covers", () => {
    expect(shippedGitHubProfiles.map((profile) => profile.id)).toEqual(
      Object.keys(representativeLabels),
    );
  });

  describe.each(
    shippedGitHubProfiles.map((profile) => [profile.name, profile]),
  )("%s", (_name, profile) => {
    it.each(targets)(
      "puts every item with %s through its With change",
      (target) => {
        const change = profile.withChanges?.[target];
        expect(change).toBeDefined();
        const wrong = itemsOf(profile)
          .map((item) => ({ item, after: applyChange(item, change!) }))
          .filter(({ after }) => withOf(profile, after) !== target)
          .map(({ item, after }) => ({
            before: { labels: item.labels, assignee: item.assignee },
            after: { labels: after.labels, assignee: after.assignee },
            with: withOf(profile, after),
          }));
        expect(wrong).toEqual([]);
      },
    );
  });
});
