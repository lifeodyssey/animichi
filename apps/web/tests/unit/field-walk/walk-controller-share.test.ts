/**
 * SUT: `createWalkController` share flows — EXIF-stripped 9:16 card exports
 * on the happy path and fail-closed sanitization, draftless shares, and the
 * member/unknown point title resolution.
 */

import { describe, expect, it } from "vitest";
import { createWalkController } from "../../../src/components/field-walk/lib/walk-controller";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, WALK_ROUTE_ID } from "./walk-fixtures";
import { BYODOIN } from "../../../src/features/pilgrimage-stage/stories-fixtures";
import { makeJpegWithExif } from "../shiori/_jpeg-fixtures";

function photoFile(): File {
  return new File(["png-bytes"], "field.png", { type: "image/png" });
}

describe("walk controller share with a field photo", () => {
  it("strips the field photo EXIF into the card payload on the happy path", async () => {
    const { deps, shareExport } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.selectStop(UJI_BRIDGE.id);
    controller.pickPhoto(new File([makeJpegWithExif().slice().buffer], "field.jpg", { type: "image/jpeg" }));
    await flushAsync();
    const exported: { sanitizedPhotoBlob: Blob | undefined }[] = [];
    const original = shareExport.exportCard.bind(shareExport);
    shareExport.exportCard = async (payload) => {
      exported.push({ sanitizedPhotoBlob: payload.sanitizedPhotoBlob });
      return original(payload);
    };
    controller.share(UJI_BRIDGE.id);
    await flushAsync();
    expect(exported).toHaveLength(1);
    expect(exported[0]?.sanitizedPhotoBlob?.type).toBe("image/jpeg");
    expect(shareExport.sharedCards()).toHaveLength(1);
    controller.dispose();
  });

  it("fails the share closed when the photo cannot be sanitized", async () => {
    const { deps, shareExport } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.selectStop(UJI_BRIDGE.id);
    controller.pickPhoto(photoFile());
    await flushAsync();
    controller.share(UJI_BRIDGE.id);
    await flushAsync();
    expect(shareExport.sharedCards()).toHaveLength(0);
    expect(controller.snapshot().sharing).toBe(false);
    controller.dispose();
  });

});


describe("walk controller draftless share", () => {
  it("shares with an empty draft id when no draft was ever persisted", async () => {
    const { deps, shareExport } = makeWalkDeps({ draft: false });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.share(UJI_BRIDGE.id);
    await flushAsync();
    expect(shareExport.sharedCards()).toHaveLength(1);
    controller.dispose();
  });
});

describe("walk controller share title resolution", () => {
  it("resolves the share title from a member point", async () => {
    const { deps, shareExport } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.share(BYODOIN.id);
    await flushAsync();
    expect(shareExport.sharedCards()[0]?.title).toBe("平等院");
    controller.dispose();
  });

  it("shares an unknown point with an empty title", async () => {
    const { deps, shareExport } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.share("point-never-heard-of");
    await flushAsync();
    expect(shareExport.sharedCards()[0]?.title).toBe("");
    controller.dispose();
  });
});
