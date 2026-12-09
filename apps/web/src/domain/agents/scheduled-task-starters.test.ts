import { describe, expect, it } from "vitest";
import {
  SCHEDULED_TASK_PROMPT_MAX,
  scheduledTaskInputSchema,
} from "@ajour/shared/scheduled-tasks";
import {
  CALENDAR_STARTER_PROMPT,
  OUTLOOK_STARTER_PROMPT,
  SCHEDULED_TASK_STARTERS,
} from "./scheduled-task-starters";
import { DAILY_COMMITS_STARTER } from "./scheduled-tasks";

/*
 * The empty Scheduled tasks page's starters (#1024, #1025): each fills the
 * Add dialog with a task the local API takes as it is.
 */

describe("the scheduled task starters", () => {
  it("offer today's commits, and today's meetings from the web calendar and from Outlook", () => {
    expect(SCHEDULED_TASK_STARTERS.map((starter) => starter.label)).toEqual([
      "Turn today's commits into entries",
      "Add today's meetings from my calendar",
      "Add today's meetings from Outlook",
    ]);
  });

  it("read commits with neither, the calendar with the browser, and Outlook from its window's capture", () => {
    const [commits, calendar, outlook] = SCHEDULED_TASK_STARTERS;
    expect(commits!.draft).toBe(DAILY_COMMITS_STARTER);
    expect(commits!.draft.browser).toBeFalsy();
    expect(commits!.draft.capture).toBeUndefined();
    expect(calendar!.draft).toMatchObject({ browser: true });
    expect(calendar!.draft.capture).toBeUndefined();
    expect(outlook!.draft.browser).toBeFalsy();
    expect(outlook!.draft.capture).toEqual({
      window: "Calendar",
      app: "Outlook",
    });
  });

  it("each make a task the local API takes", () => {
    for (const { draft } of SCHEDULED_TASK_STARTERS) {
      expect(
        scheduledTaskInputSchema.safeParse({
          time: "18:00",
          ...draft,
          days: [...(draft.days ?? [1, 2, 3, 4, 5])],
          timeZone: "America/Montreal",
        }).success,
      ).toBe(true);
      expect(draft.prompt.length).toBeLessThan(SCHEDULED_TASK_PROMPT_MAX);
    }
  });

  it("map today's meetings to projects, skip time already entered, and add them in one create_entries call", () => {
    for (const prompt of [CALENDAR_STARTER_PROMPT, OUTLOOK_STARTER_PROMPT]) {
      expect(prompt).toContain("list_projects");
      expect(prompt).toContain(
        "Read today's entries with list_time_entries, and skip each meeting whose time an entry already covers.",
      );
      expect(prompt).toContain("one create_entries call");
      expect(prompt).toMatch(/End with one short paragraph/);
    }
  });

  it("read the calendar without changing it, and the capture only as an image", () => {
    expect(CALENDAR_STARTER_PROMPT).toContain(
      "Only read: don't accept, decline, create or change anything there.",
    );
    expect(CALENDAR_STARTER_PROMPT).toContain(
      "https://outlook.office.com/calendar",
    );
    expect(OUTLOOK_STARTER_PROMPT).toContain(
      "The attached image is a screenshot of my Outlook calendar",
    );
    expect(OUTLOOK_STARTER_PROMPT).toContain(
      "If it doesn't show today's calendar, or you can't read it, say so and add nothing.",
    );
  });
});
