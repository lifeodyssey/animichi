/**
 * @vitest-environment jsdom
 */
import type { MapOptions } from "maplibre-gl";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachBasemap, attachBubbleMap } from "../../../src/features/bubble-map/bubble-map-controller";
import { bubbleMapCopyFor } from "../../../src/features/bubble-map/copy";
import { LOCALES } from "../../../src/i18n/locales";

interface StubMap {
  readonly options: MapOptions;
  readonly canvas: HTMLCanvasElement;
  readonly triggerLoad: () => void;
}

const createdMaps: StubMap[] = [];

vi.mock("pmtiles", () => ({ Protocol: class { readonly tile = () => undefined; } }));

vi.mock("maplibre-gl", () => ({
  addProtocol: () => undefined,
  setWorkerUrl: () => undefined,
  Map: class MapStub {
    readonly listeners = new Map<string, (() => void)[]>();
    readonly canvas = document.createElement("canvas");
    readonly container: HTMLElement;

    constructor(options: MapOptions) {
      this.container = options.container as HTMLElement;
      createdMaps.push({
        options,
        canvas: this.canvas,
        triggerLoad: () => {
          for (const listener of this.listeners.get("load") ?? []) listener();
        },
      });
    }

    on(event: string, listener: () => void): void {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    }

    off(): void { /* noop */ }
    getCanvas(): HTMLCanvasElement { return this.canvas; }
    getContainer(): HTMLElement { return this.container; }
    fitBounds(): void { /* noop */ }
    project(): { x: number; y: number } { return { x: 10, y: 10 }; }
    remove(): void { /* noop */ }
  },
}));

afterEach(() => {
  createdMaps.length = 0;
});

async function latestMap(): Promise<StubMap> {
  await vi.waitFor(() => {
    expect(createdMaps.length).toBeGreaterThan(0);
  });
  const stub = createdMaps.at(-1);
  if (!stub) throw new Error("expected a mounted map stub");
  return stub;
}

describe("bubble-map-controller accessibility", () => {
  it("hides the canvas on load for every non-interactive basemap, even without closeReading", async () => {
    const onStatus = vi.fn();
    const detach = attachBasemap({
      container: document.createElement("div"),
      points: [{ lat: 34.89, lng: 135.8 }],
      onStatus,
      interactive: false,
      creditsLabel: "地図の出典",
    });
    const stub = await latestMap();
    expect(stub.options.interactive).toBe(false);
    expect(stub.options.locale).toEqual({ "AttributionControl.ToggleAttribution": "地図の出典" });
    stub.triggerLoad();
    expect(stub.canvas.getAttribute("aria-hidden")).toBe("true");
    expect(onStatus).toHaveBeenCalledWith("ready");
    detach();
  });

  it("leaves the canvas visible to assistive tech when interactive is true", async () => {
    const detach = attachBasemap({
      container: document.createElement("div"),
      points: [{ lat: 34.89, lng: 135.8 }],
      onStatus: vi.fn(),
      interactive: true,
    });
    const stub = await latestMap();
    stub.triggerLoad();
    expect(stub.canvas.getAttribute("aria-hidden")).toBeNull();
    detach();
  });

  it.each(LOCALES)("mounts attachBubbleMap non-interactive with localized credits for %s", async (locale) => {
    const copy = bubbleMapCopyFor(locale);
    const detach = attachBubbleMap({
      container: document.createElement("div"),
      circles: [{ region: "Tokyo", count: 3, lat: 35.68, lng: 139.76 }],
      onStatus: vi.fn(),
      creditsLabel: copy.mapCredits,
    });
    const stub = await latestMap();
    expect(stub.options.interactive).toBe(false);
    expect(stub.options.locale).toEqual({ "AttributionControl.ToggleAttribution": copy.mapCredits });
    stub.triggerLoad();
    expect(stub.canvas.getAttribute("aria-hidden")).toBe("true");
    detach();
  });
});
