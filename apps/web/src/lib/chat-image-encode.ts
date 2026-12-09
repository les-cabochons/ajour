import type { TimesheetChatImage } from "@ajour/shared/agent-runs";
import {
  JPEG_QUALITIES,
  fitImage,
  fitsMessage,
  isChatImageType,
  planImage,
} from "@/domain/agents/chat-images";

/*
 * Makes an image the user attached to a timesheet chat message ready to
 * send: as it is when it already fits, else drawn again at the size
 * `domain/agents/chat-images.ts` decides, as PNG, then JPEG when PNG is too
 * large. It runs as the image is attached, off the send's path, and the
 * bytes stay in memory: they go to the agent with the message and nowhere
 * else.
 */

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/**
 * The image whose base64 bytes are `data`, decoded here: the page's CSP may
 * refuse to fetch a data URL. Throws when `data` isn't base64.
 */
export function base64Blob(data: string, mediaType: string): Blob {
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: mediaType });
}

function draw(bitmap: ImageBitmap, width: number, height: number) {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
    return (type: string, quality?: number) =>
      canvas.convertToBlob({ type, ...(quality ? { quality } : {}) });
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
  return (type: string, quality?: number) =>
    new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("No image."))),
        type,
        quality,
      ),
    );
}

/** The image as the message sends it. Rejects when the browser can't read it. */
export async function encodeChatImage(blob: Blob): Promise<TimesheetChatImage> {
  if (!isChatImageType(blob.type)) throw new Error("Not an image.");
  const bitmap = await createImageBitmap(blob);
  try {
    const plan = planImage({
      mediaType: blob.type,
      width: bitmap.width,
      height: bitmap.height,
      bytes: blob.size,
    });
    if (plan.kind === "keep") {
      return { mediaType: blob.type, data: await base64Of(blob) };
    }
    // Smaller and smaller until it fits: PNG first, then JPEG.
    let { width, height } = plan;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const encode = draw(bitmap, width, height);
      const png = await encode("image/png");
      if (fitsMessage(png.size)) {
        return { mediaType: "image/png", data: await base64Of(png) };
      }
      for (const quality of JPEG_QUALITIES) {
        const jpeg = await encode("image/jpeg", quality);
        if (fitsMessage(jpeg.size)) {
          return { mediaType: "image/jpeg", data: await base64Of(jpeg) };
        }
      }
      ({ width, height } = fitImage(
        width,
        height,
        Math.round(Math.max(width, height) * 0.75),
      ));
    }
    throw new Error("The image is too large.");
  } finally {
    bitmap.close();
  }
}
