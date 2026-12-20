import { afterEach, describe, expect, it, vi } from "vitest";
import { stripExif, stripExifFromJpeg } from "../../../src/platform/share/exif-strip";
import { bytesToText, makeJpegBlobWithExif, makeJpegWithExif, makeMalformedJpegBlob } from "../shiori/_jpeg-fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("platform share EXIF stripping", () => {
  it("drops EXIF/GPS bytes from a JPEG and keeps a re-encoded Blob type", async () => {
    const stripped = stripExifFromJpeg(makeJpegWithExif());
    expect(bytesToText(stripped)).not.toContain("Exif");
    expect(bytesToText(stripped)).not.toContain("GPSLAT");
    const blob = await stripExif(makeJpegBlobWithExif());
    expect(blob.type).toBe("image/jpeg");
    expect(bytesToText(new Uint8Array(await blob.arrayBuffer()))).not.toContain("GPSLAT");
  });

  it("fails closed on a malformed JPEG and on a non-image Blob", async () => {
    await expect(stripExif(makeMalformedJpegBlob())).rejects.toThrow("truncated");
    await expect(stripExif(new Blob(["text"], { type: "text/plain" }))).rejects.toThrow("requires an image blob");
  });

  it("redraws other images through a canvas, and fails closed without canvas support", async () => {
    const drawImage = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 4, height: 3, close: vi.fn() }));
    vi.stubGlobal("OffscreenCanvas", class {
      getContext = () => ({ drawImage });
      convertToBlob = () => Promise.resolve(new Blob(["clean"], { type: "image/png" }));
    });
    const redrawn = await stripExif(new Blob(["raw"], { type: "image/png" }));
    expect(redrawn.type).toBe("image/png");
    expect(drawImage).toHaveBeenCalledTimes(1);
    vi.stubGlobal("OffscreenCanvas", undefined);
    await expect(stripExif(new Blob(["raw"], { type: "image/png" }))).rejects.toThrow("canvas redraw is unavailable");
  });
});
