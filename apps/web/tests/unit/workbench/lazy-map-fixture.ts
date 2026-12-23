/** Shared lazy-map harness: a scripted surface plus the module-mock rig
 * `workbench-runtime`'s lazy proxy is exercised through. */

import { vi } from "vitest";

export function fakeSurface() {
  const calls: string[] = [];
  return {
    calls,
    surface: {
      mount: () => { calls.push("mount"); return Promise.resolve(); },
      unmount: () => { calls.push("unmount"); },
      status: () => "ready" as const,
      syncPoints: () => { calls.push("syncPoints"); },
      focus: () => { calls.push("focus"); },
      fitBounds: () => { calls.push("fitBounds"); },
    },
  };
}

export async function lazyPorts() {
  const { surface, calls } = fakeSurface();
  const loads: number[] = [];
  vi.doMock("../../../src/platform/map-surface/maplibre", () => ({
    createMapLibreSurfaceAdapter: () => { loads.push(1); return surface; },
  }));
  vi.doMock("../../../src/lib/map/map-style", () => ({ createMapStyleInput: () => ({}) }));
  vi.resetModules();
  const runtime = await import("../../../src/components/workbench/workbench-runtime");
  return { ports: runtime.createBrowserWorkbenchPorts(), calls, loads };
}

export function mockLazyFailure(): void {
  vi.doMock("../../../src/platform/map-surface/maplibre", () => { throw new Error("chunk offline"); });
  vi.doMock("../../../src/lib/map/map-style", () => ({ createMapStyleInput: () => ({}) }));
  vi.resetModules();
}

export function unmockLazyPorts(): void {
  vi.doUnmock("../../../src/platform/map-surface/maplibre");
  vi.doUnmock("../../../src/lib/map/map-style");
  vi.resetModules();
}
