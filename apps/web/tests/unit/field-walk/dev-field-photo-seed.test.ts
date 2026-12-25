/**
 * @vitest-environment jsdom
 *
 * SUT: `dev-field-photo-seed` — the pure registry through which the dev-mock
 * bootstrap hands the walk compare its seeded reality photos. Contracts:
 * default is empty, a registered seed surfaces in the merge, a visitor's own
 * capture always wins over the seed key, and reset returns to empty.
 */

import { afterEach, describe, expect, it } from "vitest";
import { getDevFieldPhotoSeed, mergeFieldPhotos, setDevFieldPhotoSeed } from "../../../src/components/field-walk/dev-field-photo-seed";

afterEach(() => { setDevFieldPhotoSeed(undefined); });

describe("dev-field-photo-seed", () => {
  it("defaults to no seed — production and unregistered lanes read nothing", () => {
    expect(getDevFieldPhotoSeed()).toBeUndefined();
    expect(mergeFieldPhotos(undefined, {})).toEqual({});
  });

  it("surfaces the registered seed through the merge", () => {
    setDevFieldPhotoSeed({ "uji-bridge": "/images/landing/route-uji.webp?shot=bridge-reality" });
    expect(getDevFieldPhotoSeed()).toEqual({ "uji-bridge": "/images/landing/route-uji.webp?shot=bridge-reality" });
    const merged = mergeFieldPhotos(getDevFieldPhotoSeed(), {});
    expect(merged["uji-bridge"]).toBe("/images/landing/route-uji.webp?shot=bridge-reality");
  });

  it("a visitor's own capture always wins over the seed key", () => {
    setDevFieldPhotoSeed({ "uji-bridge": "/seed.jpg" });
    const merged = mergeFieldPhotos(getDevFieldPhotoSeed(), { "uji-bridge": "blob:captured" });
    expect(merged["uji-bridge"]).toBe("blob:captured");
  });

  it("captures for other stops survive alongside the seed", () => {
    setDevFieldPhotoSeed({ "uji-bridge": "/seed.jpg" });
    const merged = mergeFieldPhotos(getDevFieldPhotoSeed(), { "uji-shrine": "blob:other" });
    expect(merged["uji-bridge"]).toBe("/seed.jpg");
    expect(merged["uji-shrine"]).toBe("blob:other");
  });

  it("reset returns the registry to its empty production posture", () => {
    setDevFieldPhotoSeed({ "uji-bridge": "/seed.jpg" });
    setDevFieldPhotoSeed(undefined);
    expect(getDevFieldPhotoSeed()).toBeUndefined();
    expect(mergeFieldPhotos(undefined, { "uji-bridge": "blob:captured" })).toEqual({ "uji-bridge": "blob:captured" });
  });
});
