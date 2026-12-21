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

  it("browser adapter falls back to a DOM canvas and reports a null blob export", async () => {
    const context = {
      fillStyle: "", font: "",
      fillRect: vi.fn(), fillText: vi.fn(), drawImage: vi.fn(),
    };
    let nextBlob: Blob | null = new Blob(["html-card"], { type: "image/png" });
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
      toBlob: (callback: (blob: Blob | null) => void) => { callback(nextBlob); },
    };
    vi.stubGlobal("OffscreenCanvas", undefined);
    vi.stubGlobal("document", { createElement: () => canvas as unknown as HTMLCanvasElement });
    const adapter = createBrowserShareExportAdapter();
    const blob = await adapter.exportCard({ draftId: "d-1", title: "Kyoto", sanitizedPhotoBlob: undefined });
    expect(blob.size).toBeGreaterThan(0);
    nextBlob = null;
    await expect(adapter.exportCard({ draftId: "d-1", title: "Kyoto", sanitizedPhotoBlob: undefined }))
      .rejects.toThrow("Canvas export produced no blob");
  });

  it("browser adapter fails closed when no canvas implementation exists", async () => {
    vi.stubGlobal("OffscreenCanvas", undefined);
    vi.stubGlobal("document", undefined);
    const adapter = createBrowserShareExportAdapter();
    await expect(adapter.exportCard({ draftId: "d-1", title: "Kyoto", sanitizedPhotoBlob: undefined }))
      .rejects.toThrow("Share card canvas is unavailable");
  });

});

describe("browser share adapter edge cases", () => {
  it("fails closed on a null 2d context and shares an untyped blob as PNG", async () => {
    class NullContextCanvas {
      getContext(): null { return null; }
    }
    vi.stubGlobal("OffscreenCanvas", NullContextCanvas);
    const adapter = createBrowserShareExportAdapter();
    await expect(adapter.exportCard({ draftId: "d-1", title: "Kyoto", sanitizedPhotoBlob: undefined }))
      .rejects.toThrow("2d canvas context unavailable");
    await adapter.shareCard(new Blob(["raw"]), "Kyoto");
    const files = shareMock.mock.calls.at(-1)?.[0] as { files: File[] };
    expect(files.files[0]?.type).toBe("image/png");
    vi.stubGlobal("navigator", undefined);
    await expect(adapter.shareCard(new Blob(["raw"]), "Kyoto")).rejects.toThrow("Web Share is unavailable");
  });

  it("capture adapter records each shared card", async () => {
    const adapter = createCaptureShareExportAdapter();
    const blob = await adapter.exportCard({ draftId: "d-1", title: "Kyoto", sanitizedPhotoBlob: undefined });
    await adapter.shareCard(blob, "Kyoto");
    expect(adapter.sharedCards()).toHaveLength(1);
    expect(adapter.sharedCards()[0]?.title).toBe("Kyoto");
  });
});
