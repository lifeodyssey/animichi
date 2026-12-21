/**
 * SUT: `createWalkController` media flows — field-photo object URLs (revoked
 * on replace and on dispose, never leaked), the EXIF-stripped share through
 * the injected ShareExportPort, and the geo fix the proximity badge reads.
 */

import { describe, expect, it } from "vitest";
import { createWalkController } from "../../../src/components/field-walk/lib/walk-controller";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, WALK_ROUTE_ID } from "./walk-fixtures";

function photoFile(name = "field.jpg"): File {
  return new File(["jpeg-bytes"], name, { type: "image/jpeg" });
}

describe("walk controller field photos", () => {
  it("mints an object URL for the selected stop's photo", async () => {
    const { deps, objectUrls } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.selectStop(UJI_BRIDGE.id);
    controller.pickPhoto(photoFile());
    await flushAsync();
    expect(controller.snapshot().fieldPhotoUrls[UJI_BRIDGE.id]).toMatch(/^blob:fake-photo/u);
    expect(objectUrls.revoked).toEqual([]);
    controller.dispose();
  });

  it("revokes the replaced object URL on a retake", async () => {
    const { deps, objectUrls } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.selectStop(UJI_BRIDGE.id);
    controller.pickPhoto(photoFile());
    const first = controller.snapshot().fieldPhotoUrls[UJI_BRIDGE.id];
    controller.pickPhoto(photoFile("retake.jpg"));
    await flushAsync();
    expect(objectUrls.revoked).toEqual([first]);
    expect(controller.snapshot().fieldPhotoUrls[UJI_BRIDGE.id]).not.toBe(first);
    controller.dispose();
  });

  it("revokes every live object URL on dispose", async () => {
    const { deps, objectUrls } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.selectStop(UJI_BRIDGE.id);
    controller.pickPhoto(photoFile());
    const url = controller.snapshot().fieldPhotoUrls[UJI_BRIDGE.id] ?? "";
    controller.dispose();
    expect(objectUrls.revoked).toEqual([url]);
  });

  it("ignores a photo when nothing is selected yet", async () => {
    const { deps } = makeWalkDeps({ draft: false });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.pickPhoto(photoFile());
    expect(controller.snapshot().fieldPhotoUrls).toEqual({});
    controller.dispose();
  });
});

describe("walk controller share", () => {
  it("shares a 9:16 card titled with the point name", async () => {
    const { deps, shareExport } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    controller.share(UJI_BRIDGE.id);
    await flushAsync();
    expect(shareExport.sharedCards()).toHaveLength(1);
    expect(shareExport.sharedCards()[0]?.title).toBe("宇治橋");
    expect(controller.snapshot().sharing).toBe(false);
    controller.dispose();
  });

  it("drops the sharing flag even when the adapter throws", async () => {
    const { deps, shareExport } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    shareExport.shareCard = () => Promise.reject(new Error("sheet dismissed"));
    controller.share(UJI_BRIDGE.id);
    await flushAsync().catch(() => undefined);
    await flushAsync();
    expect(controller.snapshot().sharing).toBe(false);
    controller.dispose();
  });
});

describe("walk controller geo fix and subscription", () => {
  it("resolves a granted geo fix with coordinates", async () => {
    const { deps } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    expect(controller.snapshot().geo).toEqual({ status: "granted", latitude: 34.8844, longitude: 135.7998 });
    controller.dispose();
  });

  it("records a denied geo fix", async () => {
    const { deps } = makeWalkDeps({ geoGranted: false });
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    expect(controller.snapshot().geo).toEqual({ status: "denied" });
    controller.dispose();
  });

  it("notifies subscribers on each committed revision", async () => {
    const { deps } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    let calls = 0;
    const unsubscribe = controller.subscribe(() => { calls += 1; });
    await flushAsync();
    expect(calls).toBeGreaterThan(0);
    unsubscribe();
    controller.dispose();
  });

  it("stops answering after dispose", async () => {
    const { deps } = makeWalkDeps();
    const controller = createWalkController({ routeId: WALK_ROUTE_ID, deps });
    await flushAsync();
    const revision = controller.snapshot().revision;
    controller.dispose();
    controller.checkIn(UJI_BRIDGE.id);
    await flushAsync();
    expect(controller.snapshot().revision).toBe(revision);
  });
});
