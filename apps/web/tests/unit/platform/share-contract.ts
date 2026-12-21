import { describe, expect, it } from "vitest";
import type { ShareCardPayload, ShareExportPort } from "../../../src/platform/ports";

const PAYLOAD: ShareCardPayload = { draftId: "draft-1", title: "Kyoto walk", sanitizedPhotoBlob: undefined };
const PHOTO_PAYLOAD: ShareCardPayload = { ...PAYLOAD, sanitizedPhotoBlob: new Blob(["clean"], { type: "image/png" }) };

/** The shared ShareExportPort behavioral contract every adapter must pass. */
export function defineShareExportContract(name: string, create: () => ShareExportPort): void {
  describe(`${name} — ShareExportPort conformance`, () => {
    it("exports a 9:16 card Blob with and without a sanitized photo", async () => {
      const adapter = create();
      const plain = await adapter.exportCard(PAYLOAD);
      expect(plain.type).toBe("image/png");
      expect(plain.size).toBeGreaterThan(0);
      const withPhoto = await adapter.exportCard(PHOTO_PAYLOAD);
      expect(withPhoto.type).toBe("image/png");
    });

    it("shares the exported Blob under the title", async () => {
      const adapter = create();
      const blob = await adapter.exportCard(PAYLOAD);
      await expect(adapter.shareCard(blob, PAYLOAD.title)).resolves.toBeUndefined();
    });
  });
}
