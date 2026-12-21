/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserGeoAdapter, FakeGeoAdapter, createFakeGeoAdapter, type GeoPermission, type GeoPlatform } from "../../../src/platform/geo";

const GRANTED: GeoPermission = { status: "granted", lat: 34.9, lng: 135.8 };
const DENIED: GeoPermission = { status: "denied" };
const POSITION = { coords: { latitude: 34.9, longitude: 135.8 } } as GeolocationPosition;

afterEach(() => {
  vi.unstubAllGlobals();
});

function defineGeoContract(name: string, create: (permission: GeoPermission) => GeoPlatform): void {
  describe(`${name} — GeoPlatform conformance`, () => {
    it("returns the granted permission deterministically", async () => {
      const adapter = create(GRANTED);
      const first = await adapter.requestPermission();
      expect(first).toEqual(GRANTED);
      expect(await adapter.requestPermission()).toEqual(first);
    });

    it("returns denied deterministically", async () => {
      const adapter = create(DENIED);
      expect(await adapter.requestPermission()).toEqual(DENIED);
      expect(await adapter.requestPermission()).toEqual(DENIED);
    });
  });
}

defineGeoContract("browser geo", (permission) => {
  vi.stubGlobal("navigator", {
    geolocation: {
      getCurrentPosition: permission.status === "granted"
        ? (ok: (position: GeolocationPosition) => void) => { ok(POSITION); }
        : (_ok: unknown, fail: () => void) => { fail(); },
    },
  });
  return BrowserGeoAdapter;
});

defineGeoContract("fake geo", (permission) => createFakeGeoAdapter(permission));

describe("geo adapter details", () => {
  it("degrades to denied when the browser has no geolocation", async () => {
    vi.stubGlobal("navigator", {});
    expect(await BrowserGeoAdapter.requestPermission()).toEqual(DENIED);
  });

  it("copies fixed fake permissions so callers cannot mutate adapter state", async () => {
    const adapter = new FakeGeoAdapter({ ...GRANTED });
    expect(await adapter.requestPermission()).toEqual(GRANTED);
    vi.stubGlobal("navigator", {});
    expect(await new FakeGeoAdapter().requestPermission()).toEqual(DENIED);
  });
});
