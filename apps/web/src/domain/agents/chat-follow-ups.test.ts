import { describe, expect, it } from "vitest";
import { splitFollowUps } from "./chat-follow-ups";

describe("splitFollowUps", () => {
  it("takes the last line's follow-ups off a finished reply", () => {
    expect(
      splitFollowUps(
        "Done. I renamed 5 entries.\n\nFollow-ups: Split Thursday's 1:30 | Same for November\n",
        { done: true },
      ),
    ).toEqual({
      text: "Done. I renamed 5 entries.",
      followUps: ["Split Thursday's 1:30", "Same for November"],
    });
  });

  it("reads the prefix in any case and drops empty, repeated or long parts", () => {
    const long = "x".repeat(121);
    expect(
      splitFollowUps(`Ok\nfollow-ups: a | | a | ${long} | b | c | d`, {
        done: true,
      }).followUps,
    ).toEqual(["a", "b", "c"]);
  });

  it("leaves a reply without the line as it is", () => {
    expect(
      splitFollowUps("Follow-ups are up to you.\nThat's all.", { done: true }),
    ).toEqual({
      text: "Follow-ups are up to you.\nThat's all.",
      followUps: [],
    });
  });

  it("holds back a last line that may still become the follow-ups while streaming", () => {
    expect(splitFollowUps("Done.\nFollow", { done: false })).toEqual({
      text: "Done.",
      followUps: [],
    });
    expect(splitFollowUps("Done.\nFollow-ups: a | b", { done: false })).toEqual(
      { text: "Done.", followUps: [] },
    );
    expect(splitFollowUps("Done.\nFound it", { done: false }).text).toBe(
      "Done.\nFound it",
    );
  });

  it("shows a reply that is only the line as no text", () => {
    expect(splitFollowUps("Follow-ups: a", { done: true })).toEqual({
      text: "",
      followUps: ["a"],
    });
  });
});
