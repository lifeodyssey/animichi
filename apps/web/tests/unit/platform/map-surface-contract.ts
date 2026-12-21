import { describe, expect, it, vi } from "vitest";
import type { Point } from "@animichi/contract";
import type { MapSurfacePort } from "../../../src/platform/ports";

const POINT_A: Point = { id: "a", name: "A", bangumi_id: "b", screenshot_url: "", latitude: 35, longitude: 135 };
const POINT_B: Point = { id: "b", name: "B", bangumi_id: "b", screenshot_url: "", latitude: 35.01, longitude: 135.01 };

/** The shared MapSurfacePort behavioral contract every adapter must pass. */
export function defineMapSurfaceContract(name: string, create: () => MapSurfacePort): void {
  describe(`${name} — MapSurfacePort conformance`, () => {
    it("mounts to ready, accepts discrete camera/overlay commands, and unmounts back to loading", async () => {
      const adapter = create();
      expect(adapter.status()).toBe("loading");
      const container = document.createElement("div");
      await adapter.mount(container);
      await vi.waitFor(() => { expect(adapter.status()).toBe("ready"); });
      adapter.syncPoints([POINT_A, POINT_B], "labels");
      adapter.focus({ center: [135, 35], zoom: 12 });
      adapter.fitBounds({ west: 135, south: 35, east: 136, north: 36 });
      adapter.unmount();
      expect(adapter.status()).toBe("loading");
    });
  });
}
