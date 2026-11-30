import {
  TIMESHEET_CHAT_IMAGE_BASE64_MAX,
  TIMESHEET_CHAT_IMAGE_EDGE_MAX,
  TIMESHEET_CHAT_IMAGES_MAX,
  type TimesheetChatImage,
} from "@ajour/shared/agent-runs";

/*
 * Images in a timesheet chat message (the agent panel), such as a
 * screenshot of the user's calendar: which files the composer takes, how
 * many, and how big each may go to the agent. The window scales a large
 * image down before it sends it (`lib/chat-image-encode.ts`); the sizes are
 * decided here.
 */

export type ChatImageType = TimesheetChatImage["mediaType"];

export const CHAT_IMAGE_TYPES: readonly ChatImageType[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];

export const CHAT_IMAGE_ACCEPT = CHAT_IMAGE_TYPES.join(",");

export const IMAGES_MAX_MESSAGE = `Up to ${TIMESHEET_CHAT_IMAGES_MAX} images per message.`;

export function isChatImageType(type: string): type is ChatImageType {
  return (CHAT_IMAGE_TYPES as readonly string[]).includes(type);
}

/** Why a file can't go with a message, in the composer's words. */
export const notAnImageMessage = (name: string) =>
  `${name || "That file"} isn't an image Ajour can send. Use PNG, JPEG, WebP or GIF.`;

export const unreadableImageMessage = (name: string) =>
  `Ajour couldn't read ${name || "that image"}.`;

/**
 * Which of `files` join the `held` attachments: images only, up to the
 * message's limit, and why any were left out.
 */
export function admitImages<File extends { type: string; name: string }>(
  held: number,
  files: readonly File[],
): { admitted: File[]; refusal?: string } {
  const images = files.filter((file) => isChatImageType(file.type));
  const room = Math.max(0, TIMESHEET_CHAT_IMAGES_MAX - held);
  const admitted = images.slice(0, room);
  const other = files.find((file) => !isChatImageType(file.type));
  if (images.length > room) return { admitted, refusal: IMAGES_MAX_MESSAGE };
  if (other) return { admitted, refusal: notAnImageMessage(other.name) };
  return { admitted };
}

/** The base64 length of `bytes` bytes. */
export const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);

/** The size that fits `maxEdge` on its longest side, never larger than the image. */
export function fitImage(
  width: number,
  height: number,
  maxEdge: number = TIMESHEET_CHAT_IMAGE_EDGE_MAX,
): { width: number; height: number } {
  const edge = Math.max(width, height);
  if (edge <= maxEdge) return { width, height };
  const scale = maxEdge / edge;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * How an image goes to the agent: as it is, when its type, edge and size
 * already fit; else drawn again at the fitting size, as PNG, which keeps a
 * screenshot's text sharp. A GIF goes as its first frame. The encoder falls
 * back to JPEG at JPEG_QUALITIES when the PNG is too large.
 */
export function planImage(image: {
  mediaType: ChatImageType;
  width: number;
  height: number;
  bytes: number;
}):
  | { kind: "keep" }
  | { kind: "draw"; width: number; height: number; mediaType: "image/png" } {
  const size = fitImage(image.width, image.height);
  const fits =
    size.width === image.width &&
    size.height === image.height &&
    base64Length(image.bytes) <= TIMESHEET_CHAT_IMAGE_BASE64_MAX;
  if (fits && image.mediaType !== "image/gif") return { kind: "keep" };
  return { kind: "draw", ...size, mediaType: "image/png" };
}

/** The JPEG qualities the encoder tries, in order, for an image too large as PNG. */
export const JPEG_QUALITIES = [0.85, 0.75, 0.6] as const;

/** Whether base64 of `bytes` bytes fits one image of a message. */
export const fitsMessage = (bytes: number) =>
  base64Length(bytes) <= TIMESHEET_CHAT_IMAGE_BASE64_MAX;

/** The words a message with images and no text sends. */
export const imageOnlyMessage = (count: number) =>
  count === 1 ? "See the attached image." : "See the attached images.";

/** The request a calendar screenshot fills the composer with. */
export const calendarPrompt = (week: string) =>
  `Fill ${week} from this calendar screenshot. Pick each project and task from what I entered for the same meetings in previous weeks, and ask me about the ones you can't match.`;
