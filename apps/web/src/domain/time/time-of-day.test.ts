import { describe, expect, it } from "vitest";
import { timeOfDayIndex, timesOfDay } from "./time-of-day";

describe("timesOfDay", () => {
  it("lists the day every 30 minutes from midnight", () => {
    const times = timesOfDay();
    expect(times).toHaveLength(48);
    expect(times.slice(0, 3)).toEqual(["00:00", "00:30", "01:00"]);
    expect(times.at(-1)).toBe("23:30");
  });

  it("takes another step", () => {
    expect(timesOfDay(60)).toHaveLength(24);
    expect(timesOfDay(15).slice(0, 2)).toEqual(["00:00", "00:15"]);
  });
});

describe("timeOfDayIndex", () => {
  const times = timesOfDay();

  it("finds a time on the list", () => {
    expect(times[timeOfDayIndex("18:00")]).toBe("18:00");
    expect(times[timeOfDayIndex("7:30")]).toBe("07:30");
  });

  it("lands on the last time at or before one off the list", () => {
    expect(times[timeOfDayIndex("07:45")]).toBe("07:30");
    expect(times[timeOfDayIndex("23:59")]).toBe("23:30");
    expect(times[timeOfDayIndex("00:10")]).toBe("00:00");
  });

  it("follows a time while it is typed", () => {
    expect(times[timeOfDayIndex("7")]).toBe("07:00");
    expect(times[timeOfDayIndex("07:")]).toBe("07:00");
    expect(times[timeOfDayIndex("7:4")]).toBe("07:30");
    expect(times[timeOfDayIndex(" 9:05 ")]).toBe("09:00");
  });

  it("finds nothing for text that can't become a time", () => {
    for (const text of ["", "24:00", "7:60", "7:65", "abc", "7pm", "123"]) {
      expect(timeOfDayIndex(text)).toBe(-1);
    }
  });

  it("takes the list's step", () => {
    expect(timesOfDay(15)[timeOfDayIndex("07:20", 15)]).toBe("07:15");
  });
});
