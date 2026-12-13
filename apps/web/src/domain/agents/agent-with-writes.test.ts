import { describe, expect, it } from "vitest";
import { markedReason, peopleNamed } from "@/domain/agents/agent-with-writes";

describe("the reason's comment (#1085)", () => {
  it("starts with the profile's marker, once", () => {
    expect(markedReason("Needs you:", "Which format?")).toBe(
      "Needs you: Which format?",
    );
  });

  it("drops the spaces before a marker the reason already starts with", () => {
    expect(markedReason("Needs you:", "  Needs you: Which format?")).toBe(
      "Needs you: Which format?",
    );
  });

  it("is the reason as written when the profile has no marker", () => {
    expect(markedReason(undefined, "Which format?")).toBe("Which format?");
  });
});

describe("the people a name means (#1085)", () => {
  const sam = { id: "sam1", displayName: "Sam Lee", email: "sam@example.com" };
  const samToo = { id: "sam2", displayName: "Sam Lee" };

  it("matches an id, an email or a name exactly, in any case", () => {
    expect(peopleNamed([sam], "SAM1")).toEqual([sam]);
    expect(peopleNamed([sam], "Sam@Example.com")).toEqual([sam]);
    expect(peopleNamed([sam], "sam lee")).toEqual([sam]);
    expect(peopleNamed([sam], "Sam")).toEqual([]);
  });

  it("names each person once, and everyone who shares the name", () => {
    expect(peopleNamed([sam, sam, samToo], "Sam Lee")).toEqual([sam, samToo]);
  });
});
