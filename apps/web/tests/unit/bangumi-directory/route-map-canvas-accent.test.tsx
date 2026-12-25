/**
 * @vitest-environment jsdom
 *
 * SUT: `RouteMapCanvas` accent re-sync — the MutationObserver on `<html>`
 * that re-resolves `--v4-accent` when the appearance or theme attribute
 * flips, because a theme toggle re-derives the token without remounting the
 * map. Contract: the mutation re-invokes `syncPoints` with the newly
 * resolved paint, unrelated attribute noise does not, and unmount disconnects
 * the observer so nothing fires after teardown.
 */

import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouteMapCanvas } from "../../../src/features/bangumi-directory/RouteMapCanvas";
import type { MapSurfacePort } from "../../../src/platform/ports";
import type { Point } from "@animichi/contract";

const mock = vi.hoisted(() => {
  const surface = {
    mount: vi.fn<(container: HTMLElement) => Promise<void>>(() => Promise.resolve()),
    unmount: vi.fn<() => void>(),
    syncPoints: vi.fn<MapSurfacePort["syncPoints"]>(),
    fitBounds: vi.fn<MapSurfacePort["fitBounds"]>(),
    focus: vi.fn<MapSurfacePort["focus"]>(),
    status: vi.fn<MapSurfacePort["status"]>(() => "ready"),
  };
  return { surface, createAdapter: vi.fn<(options: unknown) => MapSurfacePort>(() => surface) };
});

vi.mock("../../../src/platform/map-surface/maplibre", () => ({ createMapLibreSurfaceAdapter: mock.createAdapter }));
vi.mock("../../../src/lib/map/map-style", () => ({ createMapStyleInput: (mode: string) => ({ mode }) }));

function pointOf(id: string, latitude: number, longitude: number): Point {
  return { id, name: id, bangumi_id: "bg", screenshot_url: "", latitude, longitude };
}

const POINTS = [pointOf("p1", 34.89, 135.8), pointOf("p2", 34.91, 135.84)];
const RESOLVED_ACCENT = "oklch(0.55 0.19 27)";

function stubResolvedPaint(): void {
  /* jsdom's computed style never resolves the `var(--v4-accent)` probe, so
   * the mount's first sync reads the adapter fallback; this spy answers the
   * accent the way Chromium does once the token resolves. */
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
    const styles = real(el, pseudo);
    if (el instanceof HTMLElement && el.style.color.includes("var(")) {
      Object.defineProperty(styles, "color", { value: RESOLVED_ACCENT, configurable: true });
    }
    return styles;
  });
}

beforeEach(() => {
  vi.stubGlobal("WebGL2RenderingContext", {});
  mock.createAdapter.mockClear();
  for (const fn of Object.values(mock.surface)) fn.mockClear();
  mock.surface.mount.mockResolvedValue(undefined);
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.theme;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.appearance;
  delete document.documentElement.dataset.theme;
});

async function settleMount(): Promise<void> {
  await waitFor(() => { expect(mock.surface.syncPoints).toHaveBeenCalledTimes(1); });
}

describe("RouteMapCanvas accent re-sync", () => {
  it("re-syncs with the resolved accent when the appearance attribute flips", async () => {
    render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    await settleMount();
    stubResolvedPaint();
    act(() => { document.documentElement.dataset.appearance = "dark"; });
    await waitFor(() => { expect(mock.surface.syncPoints).toHaveBeenCalledTimes(2); });
    expect(mock.surface.syncPoints).toHaveBeenNthCalledWith(2, POINTS, undefined, undefined, RESOLVED_ACCENT);
  });

  it("re-syncs on the theme attribute too, but ignores unrelated attribute noise", async () => {
    render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    await settleMount();
    act(() => { document.documentElement.dataset.lang = "ja"; });
    await act(async () => { await Promise.resolve(); });
    expect(mock.surface.syncPoints).toHaveBeenCalledTimes(1);
    act(() => { document.documentElement.dataset.theme = "shinryoku"; });
    await waitFor(() => { expect(mock.surface.syncPoints).toHaveBeenCalledTimes(2); });
  });

  it("disconnects the observer on unmount so no sync fires after teardown", async () => {
    const view = render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    await settleMount();
    view.unmount();
    act(() => { document.documentElement.dataset.appearance = "dark"; });
    await act(async () => { await Promise.resolve(); });
    expect(mock.surface.syncPoints).toHaveBeenCalledTimes(1);
  });

  it("mounts cleanly when MutationObserver is unavailable — no watcher, no crash", async () => {
    /* testing-library's own waitFor leans on MutationObserver, so this test
     * settles through flushed microtasks instead. */
    vi.stubGlobal("MutationObserver", undefined);
    render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    for (let step = 0; step < 12 && mock.surface.syncPoints.mock.calls.length === 0; step += 1) {
      await act(async () => { await Promise.resolve(); });
    }
    expect(mock.surface.syncPoints).toHaveBeenCalledTimes(1);
    act(() => { document.documentElement.dataset.appearance = "dark"; });
    await act(async () => { await Promise.resolve(); });
    expect(mock.surface.syncPoints).toHaveBeenCalledTimes(1);
  });

  it("mounts cleanly when requestAnimationFrame is unavailable — the spread probe simply never runs", async () => {
    vi.stubGlobal("requestAnimationFrame", undefined);
    render(<RouteMapCanvas points={POINTS} label="順路マップ" locale="ja" />);
    await settleMount();
    expect(mock.surface.fitBounds).toHaveBeenCalled();
  });
});
