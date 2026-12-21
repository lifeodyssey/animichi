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
  it("never repeats within the page lifetime", () => {
    const first = nextWorkbenchSessionId();
    const second = nextWorkbenchSessionId();
    expect(first).not.toBe(second);
    expect(first.startsWith("workbench-")).toBe(true);
    expect(second.startsWith("workbench-")).toBe(true);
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
     * ports bundle: a network failure there degrades the pane to its
     * schematic preview (status "failed"), exactly as a basemap outage does,
     * and calls against the degraded surface are no-ops rather than throws. */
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

describe("the lazy proxy attaches and replays", () => {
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
    vi.doMock("../../../src/platform/map-surface/maplibre", () => ({ createMapLibreSurfaceAdapter: () => surface }));
    vi.doMock("../../../src/lib/map/map-style", () => ({ createMapStyle: () => ({}) }));
    vi.resetModules();
    const runtime = await import("../../../src/components/workbench/workbench-runtime");
    return { ports: runtime.createBrowserWorkbenchPorts(), calls };
  }

  function cleanup() {
    vi.doUnmock("../../../src/platform/map-surface/maplibre");
    vi.doUnmock("../../../src/lib/map/map-style");
    vi.resetModules();
  }

  it("replays queued camera and point calls on the real surface once attached", async () => {
    const { ports, calls } = await lazyPorts();
    ports.mapSurface.syncPoints([], undefined);
    ports.mapSurface.focus({ center: [135, 35], zoom: 12 });
    await ports.mapSurface.mount(document.createElement("div"));
    expect(ports.mapSurface.status()).toBe("ready");
    expect(calls).toEqual(["syncPoints", "focus", "mount"]);
    ports.mapSurface.fitBounds({ west: 134, south: 34, east: 136, north: 36 });
    expect(calls.at(-1)).toBe("fitBounds");
    cleanup();
  });

  it("an unmount before the import resolves cancels the mount — no dead container attaches", async () => {
    const { ports, calls } = await lazyPorts();
    const mounting = ports.mapSurface.mount(document.createElement("div"));
    ports.mapSurface.unmount();
    await mounting;
    /* Nothing was attached yet, so unmount is honestly a no-op on the real
     * surface — the cancel contract is that the pending mount never lands. */
    expect(calls).not.toContain("mount");
    cleanup();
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
