/**
 * Browser ShareExportPort adapter: draws a 9:16 card on Canvas and shares it
 * through Web Share. The payload's photo is already EXIF-stripped upstream.
 */

import type { ShareCardPayload, ShareExportPort } from "../ports";

export const SHARE_CARD_WIDTH = 1080;
export const SHARE_CARD_HEIGHT = 1920;
const CARD_BACKGROUND = "#f7f1e3";
const CARD_INK = "#2b2118";
const CARD_MARGIN = 72;
const CARD_TITLE_HEIGHT = 220;
const TITLE_FONT = "bold 56px sans-serif";

type CardCanvas = OffscreenCanvas | HTMLCanvasElement;
type CardContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;

interface ShareNavigator {
  readonly share?: (data: { title: string; files: File[] }) => Promise<void>;
}

/** Create the browser Canvas + Web Share adapter. */
export function createBrowserShareExportAdapter(): ShareExportPort {
  return new BrowserShareExportAdapter();
}

class BrowserShareExportAdapter implements ShareExportPort {
  async exportCard(payload: ShareCardPayload): Promise<Blob> {
    const canvas = createCardCanvas();
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("2d canvas context unavailable");
    drawBackground(context);
    drawTitle(context, payload.title);
    if (payload.sanitizedPhotoBlob !== undefined) await drawPhoto(context, payload.sanitizedPhotoBlob);
    return await canvasToBlob(canvas);
  }

  async shareCard(blob: Blob, title: string): Promise<void> {
    await shareBlob(blob, title);
  }
}

function createCardCanvas(): CardCanvas {
  if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT);
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = SHARE_CARD_WIDTH;
    canvas.height = SHARE_CARD_HEIGHT;
    return canvas;
  }
  throw new Error("Share card canvas is unavailable");
}

function drawBackground(context: CardContext): void {
  context.fillStyle = CARD_BACKGROUND;
  context.fillRect(0, 0, SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT);
}

function drawTitle(context: CardContext, title: string): void {
  context.fillStyle = CARD_INK;
  context.font = TITLE_FONT;
  context.fillText(title.slice(0, 80), CARD_MARGIN, CARD_MARGIN + 56, SHARE_CARD_WIDTH - CARD_MARGIN * 2);
}

async function drawPhoto(context: CardContext, blob: Blob): Promise<void> {
  if (typeof createImageBitmap !== "function") throw new Error("createImageBitmap is unavailable");
  const bitmap = await createImageBitmap(blob);
  try {
    drawImageContain(context, bitmap, bitmap.width, bitmap.height);
  } finally {
    bitmap.close();
  }
}

function drawImageContain(context: CardContext, image: CanvasImageSource, width: number, height: number): void {
  const boxX = CARD_MARGIN;
  const boxY = CARD_TITLE_HEIGHT;
  const boxWidth = SHARE_CARD_WIDTH - CARD_MARGIN * 2;
  const boxHeight = SHARE_CARD_HEIGHT - CARD_TITLE_HEIGHT - CARD_MARGIN;
  const scale = Math.min(boxWidth / width, boxHeight / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  context.drawImage(image, boxX + (boxWidth - drawWidth) / 2, boxY + (boxHeight - drawHeight) / 2, drawWidth, drawHeight);
}

function canvasToBlob(canvas: CardCanvas): Promise<Blob> {
  if ("toBlob" in canvas) return htmlCanvasToBlob(canvas);
  return canvas.convertToBlob({ type: "image/png" });
}

function htmlCanvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new Error("Canvas export produced no blob"));
      else resolve(blob);
    }, "image/png");
  });
}

async function shareBlob(blob: Blob, title: string): Promise<void> {
  const nav: ShareNavigator | undefined = typeof navigator === "undefined" ? undefined : navigator;
  if (typeof nav?.share !== "function") throw new Error("Web Share is unavailable");
  const file = new File([blob], "animichi-share.png", { type: blob.type === "" ? "image/png" : blob.type });
  await nav.share({ title, files: [file] });
}
