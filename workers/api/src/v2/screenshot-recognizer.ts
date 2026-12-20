/**
 * Injectable screenshot recognition port for the v2 Session stream and
 * `POST /v1/v2/screenshots/recognize`. The default recognizer has no vision
 * model bound and honestly answers zero candidates (so the caller receives
 * the clarification fallback); a Worker env injects the real recognizer.
 */

import type { RecognizedPoint } from "@animichi/contract";

/** One bounded screenshot payload as sent by the edge HTTP adapter. */
export interface V2ScreenshotImage {
  readonly mediaType: string;
  readonly byteLength: number;
  readonly dataBase64: string;
}

/** Vision-model seam: returns the Point candidates recognized in the images. */
export interface V2ScreenshotRecognizer {
  recognize(
    images: readonly V2ScreenshotImage[],
  ): Promise<readonly RecognizedPoint[]> | readonly RecognizedPoint[];
}

/** Honest zero-candidate recognizer used when no vision model is bound. */
export const EMPTY_SCREENSHOT_RECOGNIZER: V2ScreenshotRecognizer = {
  recognize: () => [],
};
