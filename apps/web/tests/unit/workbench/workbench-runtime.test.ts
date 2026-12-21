/**
 * @vitest-environment jsdom
 *
 * SUT: the browser wiring helpers of `workbench-runtime`. Behavioral
 * contracts: session ids are unique and monotone per page lifetime, the
 * magic-link seam returns to the current workbench URL, and a structured
 * auth error rejects instead of resolving silently.
 */

import { describe, expect, it, vi } from "vitest";
import { createBrowserWorkbenchPorts, nextWorkbenchSessionId, sendWorkbenchMagicLink } from "../../../src/components/workbench/workbench-runtime";

vi.mock("../../../src/lib/auth/neon-auth", () => ({
  sendMagicLink: vi.fn(() => Promise.resolve("sent")),
}));

import { sendMagicLink } from "../../../src/lib/auth/neon-auth";

describe("nextWorkbenchSessionId", () => {
  it("mints distinct canonical UUIDs — the id both session stores key on verbatim", () => {
    /* A counter or a page-scoped salt hands every visitor in every browser
     * the same id and the second one is refused entry to the first's
     * session; canonical UUIDs are what `POST /v1/chat`'s id door and the
     * v2 stores both accept, and they never collide. */
    const first = nextWorkbenchSessionId();
    const second = nextWorkbenchSessionId();
    expect(first).not.toBe(second);
    const canonical = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
    expect(first).toMatch(canonical);
    expect(second).toMatch(canonical);
  });
});

describe("sendWorkbenchMagicLink", () => {
  it("sends the link with a callback returning to the current workbench URL", async () => {
    await sendWorkbenchMagicLink("fox@example.com");
    const calls = (sendMagicLink as ReturnType<typeof vi.fn>).mock.calls;
    const args = calls[0]?.[0] as { email: string; callbackURL: string } | undefined;
    expect(args?.email).toBe("fox@example.com");
    expect(args?.callbackURL).toContain(location.origin);
    expect(args?.callbackURL).toContain(location.pathname);
  });

  it("rejects with the structured error message instead of resolving silently", async () => {
    (sendMagicLink as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ error: "rate limited" });
    await expect(sendWorkbenchMagicLink("fox@example.com")).rejects.toThrow("rate limited");
  });
});


describe("the lazy map-surface proxy", () => {
  it("degrades to status failed when the chunk cannot load, without breaking the workbench mount", async () => {
    /* The pmtiles/maplibre chunks load when the canvas mounts, not with the
     * ports bundle: a network failure there degrades the port to "failed"
     * without throwing, exactly as a basemap outage does, so the workbench
     * mount stays intact and the accessible point list keeps working while
     * calls against the degraded surface drop quietly. */
    vi.doMock("../../../src/platform/map-surface/maplibre", () => { throw new Error("chunk offline"); });
    vi.resetModules();
    const runtime = await import("../../../src/components/workbench/workbench-runtime");
    const ports = runtime.createBrowserWorkbenchPorts();
    expect(ports.mapSurface.status()).toBe("loading");
    await ports.mapSurface.mount(document.createElement("div"));
    expect(ports.mapSurface.status()).toBe("failed");
    ports.mapSurface.syncPoints([], undefined);
    ports.mapSurface.focus({ center: [135, 35], zoom: 12 });
    ports.mapSurface.fitBounds({ west: 134, south: 34, east: 136, north: 36 });
    ports.mapSurface.unmount();
    vi.doUnmock("../../../src/platform/map-surface/maplibre");
    vi.resetModules();
  });
});

function fakeSurface() {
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

async function lazyPorts() {
  const { surface, calls } = fakeSurface();
  const loads: number[] = [];
  vi.doMock("../../../src/platform/map-surface/maplibre", () => ({
    createMapLibreSurfaceAdapter: () => { loads.push(1); return surface; },
  }));
  vi.doMock("../../../src/lib/map/map-style", () => ({ createMapStyle: () => ({}) }));
  vi.resetModules();
  const runtime = await import("../../../src/components/workbench/workbench-runtime");
  return { ports: runtime.createBrowserWorkbenchPorts(), calls, loads };
}

function unmockLazyPorts() {
  vi.doUnmock("../../../src/platform/map-surface/maplibre");
  vi.doUnmock("../../../src/lib/map/map-style");
  vi.resetModules();
}

describe("the lazy proxy attaches and replays", () => {
  it("replays queued camera and point calls on the real surface once attached", async () => {
    const { ports, calls } = await lazyPorts();
    ports.mapSurface.syncPoints([], undefined);
    ports.mapSurface.focus({ center: [135, 35], zoom: 12 });
    await ports.mapSurface.mount(document.createElement("div"));
    expect(ports.mapSurface.status()).toBe("ready");
    expect(calls).toEqual(["syncPoints", "focus", "mount"]);
    ports.mapSurface.fitBounds({ west: 134, south: 34, east: 136, north: 36 });
    expect(calls.at(-1)).toBe("fitBounds");
    unmockLazyPorts();
  });

  it("never replays queued calls onto a surface whose mount was canceled before the import resolved", async () => {
    const { ports, calls } = await lazyPorts();
    ports.mapSurface.syncPoints([], undefined);
    ports.mapSurface.focus({ center: [135, 35], zoom: 12 });
    const mounting = ports.mapSurface.mount(document.createElement("div"));
    ports.mapSurface.unmount();
    await mounting;
    expect(calls).toEqual([]);
    unmockLazyPorts();
  });
});

describe("the lazy proxy retries and cancels honestly", () => {
  it("drops the canceled cycle's queued calls without wiping the newer cycle's queue", async () => {
    const { ports, calls } = await lazyPorts();
    const first = ports.mapSurface.mount(document.createElement("div"));
    ports.mapSurface.syncPoints([], undefined);
    ports.mapSurface.unmount();
    ports.mapSurface.focus({ center: [135, 35], zoom: 12 });
    const second = ports.mapSurface.mount(document.createElement("div"));
    await Promise.all([first, second]);
    /* syncPoints was queued inside the canceled cycle and died with its
     * unmount; focus was queued for the ACTIVE cycle and must be replayed —
     * the stale settle owns neither, because it never touches the queue. */
    expect(calls).not.toContain("syncPoints");
    expect(calls).toContain("focus");
    expect(calls).toContain("mount");
    unmockLazyPorts();
  });

  it("retries the chunk load after a failure instead of memoizing the broken slot", async () => {
    vi.doMock("../../../src/platform/map-surface/maplibre", () => { throw new Error("chunk offline"); });
    vi.doMock("../../../src/lib/map/map-style", () => ({ createMapStyle: () => ({}) }));
    vi.resetModules();
    const runtime = await import("../../../src/components/workbench/workbench-runtime");
    const ports = runtime.createBrowserWorkbenchPorts();
    await ports.mapSurface.mount(document.createElement("div"));
    expect(ports.mapSurface.status()).toBe("failed");
    ports.mapSurface.unmount();
    /* The outage ends; the next mount must pay for a fresh load rather than
     * inheriting the memoized failure — before the fix the slot held the
     * settled undefined forever and the second mount degraded instantly. */
    const { surface, calls } = fakeSurface();
    vi.doMock("../../../src/platform/map-surface/maplibre", () => ({ createMapLibreSurfaceAdapter: () => surface }));
    await ports.mapSurface.mount(document.createElement("div"));
    expect(ports.mapSurface.status()).toBe("ready");
    expect(calls).toContain("mount");
    unmockLazyPorts();
  });

  it("reuses the one in-flight adapter across an unmount-remount instead of loading twice", async () => {
    const { ports, calls, loads } = await lazyPorts();
    const first = ports.mapSurface.mount(document.createElement("div"));
    ports.mapSurface.unmount();
    const second = ports.mapSurface.mount(document.createElement("div"));
    await Promise.all([first, second]);
    expect(loads).toHaveLength(1);
    expect(calls.filter((call) => call === "mount")).toHaveLength(1);
    expect(ports.mapSurface.status()).toBe("ready");
    unmockLazyPorts();
  });

  it("an unmount before the import resolves cancels the mount — no dead container attaches", async () => {
    const { ports, calls } = await lazyPorts();
    const mounting = ports.mapSurface.mount(document.createElement("div"));
    ports.mapSurface.unmount();
    await mounting;
    /* Nothing was attached yet, so unmount is honestly a no-op on the real
     * surface — the cancel contract is that the pending mount never lands. */
    expect(calls).not.toContain("mount");
    unmockLazyPorts();
  });
});

describe("createBrowserWorkbenchPorts", () => {
  it("assembles the browser port bundle synchronously, with the map surface loading on demand", () => {
    const ports = createBrowserWorkbenchPorts();
    expect(ports.mapSurface.status()).toBe("loading");
    expect(typeof ports.workbench.planGuestItinerary).toBe("function");
    expect(typeof ports.guestStore.readDraft).toBe("function");
    expect(typeof ports.shareExport.exportCard).toBe("function");
  });
});
