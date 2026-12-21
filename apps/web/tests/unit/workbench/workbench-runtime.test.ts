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


describe("the failed map-surface load", () => {
  it("falls back to the no-map surface instead of breaking the workbench mount", async () => {
    /* The pmtiles/maplibre chunks are load-bearing but not mount-blocking:
     * a network failure loading them degrades the pane to its schematic
     * preview (status "failed"), exactly as a basemap outage does. */
    vi.doMock("../../../src/platform/map-surface/maplibre", () => { throw new Error("chunk offline"); });
    vi.resetModules();
    const runtime = await import("../../../src/components/workbench/workbench-runtime");
    const ports = await runtime.createBrowserWorkbenchPorts();
    expect(ports.mapSurface.status()).toBe("failed");
    await ports.mapSurface.mount(document.createElement("div"));
    ports.mapSurface.syncPoints([], undefined);
    ports.mapSurface.focus({ center: [135, 35], zoom: 12 });
    ports.mapSurface.fitBounds({ west: 134, south: 34, east: 136, north: 36 });
    ports.mapSurface.unmount();
    vi.doUnmock("../../../src/platform/map-surface/maplibre");
    vi.resetModules();
  });
});

describe("createBrowserWorkbenchPorts", () => {
  it("assembles the browser port bundle with the map surface loading on demand", async () => {
    const ports = await createBrowserWorkbenchPorts();
    expect(ports.mapSurface.status()).toBe("loading");
    expect(typeof ports.workbench.planGuestItinerary).toBe("function");
    expect(typeof ports.guestStore.readDraft).toBe("function");
    expect(typeof ports.shareExport.exportCard).toBe("function");
  });
});
