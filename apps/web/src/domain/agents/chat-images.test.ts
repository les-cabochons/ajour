import { describe, expect, it } from "vitest";
import {
  TIMESHEET_CHAT_IMAGE_BASE64_MAX,
  TIMESHEET_CHAT_IMAGE_EDGE_MAX,
} from "@ajour/shared/agent-runs";
import {
  IMAGES_MAX_MESSAGE,
  admitImages,
  base64Length,
  calendarPrompt,
  fitImage,
  fitsMessage,
  imageOnlyMessage,
  planImage,
} from "./chat-images";

const file = (name: string, type: string) => ({ name, type });

describe("admitImages", () => {
  it("takes images up to four per message and says why the rest stay out", () => {
    const four = [1, 2, 3, 4].map((n) => file(`${n}.png`, "image/png"));
    expect(admitImages(0, four)).toEqual({ admitted: four });
    expect(admitImages(3, four)).toEqual({
      admitted: [four[0]],
      refusal: IMAGES_MAX_MESSAGE,
    });
    expect(admitImages(4, [four[0]!])).toEqual({
      admitted: [],
      refusal: "Up to 4 images per message.",
    });
  });

  it("leaves out a file that isn't one of the four image types", () => {
    expect(
      admitImages(0, [
        file("shot.png", "image/png"),
        file("notes.pdf", "application/pdf"),
        file("icon.svg", "image/svg+xml"),
      ]),
    ).toEqual({
      admitted: [file("shot.png", "image/png")],
      refusal:
        "notes.pdf isn't an image Ajour can send. Use PNG, JPEG, WebP or GIF.",
    });
  });
});

describe("image sizes", () => {
  it("fits the longest edge, keeping the shape, and never enlarges", () => {
    expect(fitImage(3136, 1764)).toEqual({ width: 1568, height: 882 });
    expect(fitImage(1000, 4000)).toEqual({ width: 392, height: 1568 });
    expect(fitImage(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitImage(10_000, 1)).toEqual({ width: 1568, height: 1 });
    expect(TIMESHEET_CHAT_IMAGE_EDGE_MAX).toBe(1568);
  });

  it("counts base64 as four characters for every three bytes", () => {
    expect(base64Length(3)).toBe(4);
    expect(base64Length(4)).toBe(8);
    expect(fitsMessage((TIMESHEET_CHAT_IMAGE_BASE64_MAX / 4) * 3)).toBe(true);
    expect(fitsMessage((TIMESHEET_CHAT_IMAGE_BASE64_MAX / 4) * 3 + 1)).toBe(
      false,
    );
  });

  it("keeps an image that fits and draws one that doesn't as PNG", () => {
    expect(
      planImage({
        mediaType: "image/png",
        width: 1200,
        height: 800,
        bytes: 9e5,
      }),
    ).toEqual({ kind: "keep" });
    expect(
      planImage({
        mediaType: "image/png",
        width: 2880,
        height: 1800,
        bytes: 9e5,
      }),
    ).toEqual({
      kind: "draw",
      width: 1568,
      height: 980,
      mediaType: "image/png",
    });
    expect(
      planImage({
        mediaType: "image/jpeg",
        width: 800,
        height: 600,
        bytes: 4e6,
      }),
    ).toEqual({
      kind: "draw",
      width: 800,
      height: 600,
      mediaType: "image/png",
    });
    // A GIF goes as its first frame.
    expect(
      planImage({ mediaType: "image/gif", width: 10, height: 10, bytes: 100 }),
    ).toMatchObject({ kind: "draw", mediaType: "image/png" });
  });
});

describe("words", () => {
  it("names the images a message sends without text, and the calendar request", () => {
    expect(imageOnlyMessage(1)).toBe("See the attached image.");
    expect(imageOnlyMessage(2)).toBe("See the attached images.");
    expect(calendarPrompt("the week of Nov 23")).toMatch(
      /^Fill the week of Nov 23 from this calendar screenshot\./,
    );
  });
});
