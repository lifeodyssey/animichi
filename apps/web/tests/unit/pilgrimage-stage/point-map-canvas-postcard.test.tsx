/**
 * @vitest-environment jsdom
 *
 * SUT: `PointMapCanvas` postcard fit padding — with the Act 2 postcard open
 * the fitted bounds reserve the bottom-right pixels so the route line never
 * hides behind the floating card; closed, the raw bounds fit untouched.
 */

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapSurfacePort } from "../../../src/platform/ports";
import { PointMapCanvas } from "../../../src/features/pilgrimage-stage/PointMapCanvas";
import type { PointMapCanvasProps } from "../../../src/features/pilgrimage-stage/PointMapCanvas";
import { mapCanvasLabels } from "../../../src/features/pilgrimage-stage/stories-copy";
import { ujiClusters } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function fakeMapSurface(): MapSurfacePort & { calls: { mount: number; unmount: number; syncPoints: number; focus: number; fitBounds: number } } {
  const calls = { mount: 0, unmount: 0, syncPoints: 0, focus: 0, fitBounds: 0 };
  return {
    calls,
    mount: () => { calls.mount += 1; return Promise.resolve(); },
    unmount: () => { calls.unmount += 1; },
    status: () => "ready",
    syncPoints: () => { calls.syncPoints += 1; },
    focus: () => { calls.focus += 1; },
    fitBounds: () => { calls.fitBounds += 1; },
  };
}

function propsOf(overrides?: Partial<PointMapCanvasProps>): PointMapCanvasProps {
  return { clusters: ujiClusters(), labels: mapCanvasLabels("en"), ...overrides };
}

function sizeContainers(width: number, height: number): () => void {
  const widthSpy = vi.spyOn(HTMLDivElement.prototype, "clientWidth", "get").mockReturnValue(width);
  const heightSpy = vi.spyOn(HTMLDivElement.prototype, "clientHeight", "get").mockReturnValue(height);
  return () => { widthSpy.mockRestore(); heightSpy.mockRestore(); };
}

describe("PointMapCanvas postcard fit padding", () => {
  it("a wide canvas reserves the larger desktop postcard card in the fitted padding", async () => {
    const restore = sizeContainers(1440, 900);
    const surface = fakeMapSurface();
    const fitSpy = vi.spyOn(surface, "fitBounds");
    render(<PointMapCanvas {...propsOf({ mapSurface: surface, postcardOpen: true })} />);
    await waitFor(() => { expect(surface.calls.fitBounds).toBe(1); });
    const call = fitSpy.mock.calls[0];
    restore();
    if (call === undefined) throw new Error("fit never ran");
    const padding = (call[0] as { padding?: { right: number; bottom: number } }).padding;
    if (padding === undefined) throw new Error("padding missing");
    expect(padding.right).toBe(448 + 28);
    expect(padding.bottom).toBe(330 + 28);
  });

  it("an open postcard reserves bottom-right padding in the fitted bounds", async () => {
    const surface = fakeMapSurface();
    const fitSpy = vi.spyOn(surface, "fitBounds");
    render(<PointMapCanvas {...propsOf({ mapSurface: surface, postcardOpen: true })} />);
    await waitFor(() => { expect(surface.calls.fitBounds).toBe(1); });
    const call = fitSpy.mock.calls[0];
    if (call === undefined) throw new Error("fit never ran");
    const padding = (call[0] as { padding?: { right: number; bottom: number } }).padding;
    if (padding === undefined) throw new Error("padding missing");
    expect(padding.right).toBeGreaterThanOrEqual(24);
    expect(padding.bottom).toBeGreaterThanOrEqual(24);
  });

  it("a closed postcard fits raw bounds without any padding key", async () => {
    const surface = fakeMapSurface();
    const fitSpy = vi.spyOn(surface, "fitBounds");
    render(<PointMapCanvas {...propsOf({ mapSurface: surface, postcardOpen: false })} />);
    await waitFor(() => { expect(surface.calls.fitBounds).toBe(1); });
    const call = fitSpy.mock.calls[0];
    if (call === undefined) throw new Error("fit never ran");
    expect((call[0] as { padding?: unknown }).padding).toBeUndefined();
  });
});
