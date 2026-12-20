/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserShareExportAdapter } from "../../../src/platform/share/browser";
import { createCaptureShareExportAdapter } from "../../../src/platform/share/capture";
import { defineShareExportContract } from "./share-contract";

const shareMock = vi.fn().mockResolvedValue(undefined);

class FakeOffscreenCanvas {
  private readonly context = {
    fillStyle: "",
    font: "",
    fillRect: vi.fn(),
    fillText: vi.fn(),
    drawImage: vi.fn(),
  };

  constructor(readonly width: number, readonly height: number) {}

  getContext(): typeof this.context {
    return this.context;
  }

  convertToBlob(options?: { type?: string }): Promise<Blob> {
    return Promise.resolve(new Blob(["card-bytes"], { type: options?.type ?? "image/png" }));
  }
}

beforeEach(() => {
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 100, height: 200, close: vi.fn() }));
  vi.stubGlobal("navigator", { share: shareMock });
  shareMock.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

defineShareExportContract("capture share export", () => createCaptureShareExportAdapter());
defineShareExportContract("browser share export", () => createBrowserShareExportAdapter());

describe("share adapter details", () => {
  it("browser adapter draws a 1080x1920 card, invokes Web Share, and fails without it", async () => {
    const adapter = createBrowserShareExportAdapter();
    const blob = await adapter.exportCard({ draftId: "d-1", title: "Kyoto", sanitizedPhotoBlob: new Blob(["clean"], { type: "image/png" }) });
    await adapter.shareCard(blob, "Kyoto");
    expect(shareMock).toHaveBeenCalledWith(expect.objectContaining({ title: "Kyoto" }));
    vi.stubGlobal("navigator", {});
    await expect(adapter.shareCard(blob, "Kyoto")).rejects.toThrow("Web Share is unavailable");
  });

  it("browser adapter fails closed when createImageBitmap is unavailable for a photo", async () => {
    vi.stubGlobal("createImageBitmap", undefined);
    const adapter = createBrowserShareExportAdapter();
    await expect(adapter.exportCard({ draftId: "d-1", title: "Kyoto", sanitizedPhotoBlob: new Blob(["x"]) })).rejects.toThrow("createImageBitmap");
  });

  it("capture adapter records each shared card", async () => {
    const adapter = createCaptureShareExportAdapter();
    const blob = await adapter.exportCard({ draftId: "d-1", title: "Kyoto", sanitizedPhotoBlob: undefined });
    await adapter.shareCard(blob, "Kyoto");
    expect(adapter.sharedCards()).toHaveLength(1);
    expect(adapter.sharedCards()[0]?.title).toBe("Kyoto");
  });
});
