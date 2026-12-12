import { describe, expect, it } from "vitest";
import { getSourceToolName } from "./source-tool-name";

const plugins = [
  { id: "github", displayName: "GitHub" },
  { id: "azure_devops", displayName: "Azure DevOps" },
];

describe("source tool name", () => {
  it("is the display name of the plugin the item came from", () => {
    expect(getSourceToolName({ source: "github" }, plugins)).toBe("GitHub");
    expect(getSourceToolName({ source: "azure_devops" }, plugins)).toBe(
      "Azure DevOps",
    );
  });

  it("says source while the plugins are unknown, or for a plugin that is gone", () => {
    expect(getSourceToolName({ source: "jira" }, undefined)).toBe("source");
    expect(getSourceToolName({ source: "jira" }, plugins)).toBe("source");
  });
});
