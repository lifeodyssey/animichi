/**
 * Capture ShareExportPort stub: records every exported card and share call,
 * returning a deterministic PNG-ish Blob for tests and 0-mock workshops.
 */

import type { ShareCardPayload, ShareExportPort } from "../ports";

export interface SharedCapture {
  readonly blob: Blob;
  readonly title: string;
}

/** The capture stub plus its recorded share calls. */
export interface CaptureShareExportAdapter extends ShareExportPort {
  sharedCards(): readonly SharedCapture[];
}

/** Create one deterministic capture adapter. */
export function createCaptureShareExportAdapter(): CaptureShareExportAdapter {
  return new CaptureShareExportAdapterImpl();
}

class CaptureShareExportAdapterImpl implements CaptureShareExportAdapter {
  private readonly captures: SharedCapture[] = [];

  exportCard(payload: ShareCardPayload): Promise<Blob> {
    return Promise.resolve(new Blob([`share-card:${payload.draftId}:${payload.title}`], { type: "image/png" }));
  }

  shareCard(blob: Blob, title: string): Promise<void> {
    this.captures.push({ blob, title });
    return Promise.resolve();
  }

  sharedCards(): readonly SharedCapture[] {
    return this.captures;
  }
}
