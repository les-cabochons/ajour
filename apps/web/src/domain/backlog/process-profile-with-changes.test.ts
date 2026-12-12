import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  processProfilesCapabilitySchema,
  type ProcessProfile,
} from "@ajour/shared";
import {
  planWithChange,
  type ProcessAssignee,
  type ProcessWithFacts,
  type ProcessWithTarget,
} from "@/domain/backlog/process-profiles";

/**
 * The guard on the profiles a plugin really ships: each With change must
 * put an item with the With it names, under the same profile's With rules,
 * wherever those rules allow it. Where they don't, Ajour refuses the
 * change, and this guard lists those refusals. The GitHub plugin's
 * plugin.json is read from the fixture the desktop catalog test installs,
 * a copy of the plugins commit the entry was built from.
 */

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

/**
 * The changes a profile's rules don't allow, by asked With: the labels of
 * the items Ajour refuses it on. Wayfinder decides who has a ticket by its
 * kind: a claimed research ticket is an agent's, and a claimed grilling,
 * prototype or task ticket is yours.
 */
const expectedRefusals: Record<
  string,
  Partial<Record<ProcessWithTarget, readonly string[]>>
> = {
  wayfinder: {
    you: ["wayfinder:research"],
    agent: ["wayfinder:grilling", "wayfinder:prototype", "wayfinder:task"],
  },
};

const assignees: readonly ProcessAssignee[] = [
  "me",
  "agent",
  "someoneElse",
  "nobody",
];
const targets: readonly ProcessWithTarget[] = ["agent", "you", "nobody"];

function itemsOf(profile: ProcessProfile): ProcessWithFacts[] {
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
      "puts every item with %s, or refuses where its rules don't allow it",
      (target) => {
        const refusedOn = expectedRefusals[profile.id]?.[target] ?? [];
        const unexpected = itemsOf(profile)
          .map((item) => ({
            item,
            plan: planWithChange(profile, item, target),
          }))
          .filter(({ item, plan }) => {
            const refused = item.labels.some((l) => refusedOn.includes(l));
            return refused ? plan.kind !== "refused" : plan.kind !== "write";
          })
          .map(({ item, plan }) => ({
            before: { labels: item.labels, assignee: item.assignee },
            plan,
          }));
        expect(unexpected).toEqual([]);
      },
    );

    it("names a reason for each refusal", () => {
      for (const target of targets) {
        for (const item of itemsOf(profile)) {
          const plan = planWithChange(profile, item, target);
          if (plan.kind === "refused") {
            expect(plan.reason).toMatch(
              new RegExp(`^${profile.name} can't put this item with `),
            );
          }
        }
      }
    });
  });
});
