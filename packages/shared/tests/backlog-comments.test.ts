import { describe, expect, it } from "vitest";
import {
  backlogEditItemCommentRequestSchema,
  backlogPostItemCommentRequestSchema,
} from "../backlog-comments";

/*
 * A comment's text reaches the source tool as written: leading spaces make a
 * Markdown code block, so only a comment with no text at all is refused.
 */

const indented =
  "    const limit = 100;\n    run(limit);\n\nThat is the change.";

describe.each([
  ["post", backlogPostItemCommentRequestSchema, {}],
  ["edit", backlogEditItemCommentRequestSchema, { commentId: "c1" }],
] as const)("the %s request", (_name, schema, extra) => {
  it("keeps the body as written", () => {
    expect(
      schema.parse({ sourceId: "s1", body: indented, ...extra }).body,
    ).toBe(indented);
    expect(
      schema.parse({ sourceId: "s1", body: "Thanks.\n", ...extra }).body,
    ).toBe("Thanks.\n");
  });

  it.each(["", "   ", " \n\t \n"])(
    "refuses a body with no text (%j)",
    (body) => {
      expect(schema.safeParse({ sourceId: "s1", body, ...extra }).success).toBe(
        false,
      );
    },
  );
});
