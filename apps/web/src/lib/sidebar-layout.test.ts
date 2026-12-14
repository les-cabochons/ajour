import { describe, expect, it } from "vitest";
import { parseSidebarLayout } from "@/lib/sidebar-layout";

describe("parseSidebarLayout", () => {
  it("keeps a saved project filter", () => {
    expect(parseSidebarLayout('{"projectId":"ajour"}').projectId).toBe("ajour");
  });

  it("keeps a saved client filter, and drops one that is not a name", () => {
    expect(parseSidebarLayout('{"client":"Acme inc."}').client).toBe(
      "Acme inc.",
    );
    for (const client of ['""', "42", "null"]) {
      expect(parseSidebarLayout(`{"client":${client}}`).client).toBeUndefined();
    }
  });

  it("keeps one list unless By project was saved, and its collapsed projects", () => {
    expect(parseSidebarLayout(null).grouping).toBe("list");
    expect(parseSidebarLayout('{"grouping":"tags"}').grouping).toBe("list");
    const layout = parseSidebarLayout(
      '{"grouping":"project","collapsedProjects":["atlas","",7,"none"]}',
    );
    expect(layout.grouping).toBe("project");
    expect(layout.collapsedProjects).toEqual(["atlas", "none"]);
  });

  it("keeps Needs you open unless this device closed it", () => {
    expect(parseSidebarLayout(null).needsYouOpen).toBe(true);
    expect(parseSidebarLayout('{"needsYouOpen":"no"}').needsYouOpen).toBe(true);
    expect(parseSidebarLayout('{"needsYouOpen":false}').needsYouOpen).toBe(
      false,
    );
  });

  it("drops a project filter that is not a project id", () => {
    for (const projectId of ['""', "42", "null"]) {
      expect(
        parseSidebarLayout(`{"projectId":${projectId}}`).projectId,
      ).toBeUndefined();
    }
  });
});
