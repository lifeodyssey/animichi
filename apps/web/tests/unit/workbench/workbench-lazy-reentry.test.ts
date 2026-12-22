/**
 * @vitest-environment jsdom
 *
 * SUT: the lazy map-surface proxy's re-entry edges — a mount that arrives
 * after the surface is already ready, a teardown that must actually reach
 * the real surface, and a failure state a bare remount must not silently
 * re-enter. Each decides whether the map pays double for one lifecycle or
 * leaks a dead attach.
 */

import { describe, expect, it, vi } from "vitest";
import { lazyPorts, mockLazyFailure, unmockLazyPorts } from "./lazy-map-fixture";

describe("the lazy mount's re-entry edges", () => {
  it("mounting an already-ready surface attaches the container without paying for another load", async () => {
    const { ports, calls, loads } = await lazyPorts();
    await ports.mapSurface.mount(document.createElement("div"));
    expect(ports.mapSurface.status()).toBe("ready");
    await ports.mapSurface.mount(document.createElement("div"));
    expect(loads).toHaveLength(1);
    expect(calls.filter((call) => call === "mount")).toHaveLength(2);
    unmockLazyPorts();
  });

  it("unmounting a ready surface unmounts the real one — the teardown actually reaches it", async () => {
    const { ports, calls } = await lazyPorts();
    await ports.mapSurface.mount(document.createElement("div"));
    ports.mapSurface.unmount();
    expect(calls).toContain("unmount");
    /* The status ladder only distinguishes loading/ready/failed — a cell
     * torn back down to idle reads as "loading" again, the honest state of
     * a surface that would load fresh on the next mount. */
    expect(ports.mapSurface.status()).toBe("loading");
    unmockLazyPorts();
  });

  it("mounting after a failed load is an honest no-op until the cycle resets", async () => {
    mockLazyFailure();
    const runtime = await import("../../../src/components/workbench/workbench-runtime");
    const ports = runtime.createBrowserWorkbenchPorts();
    await ports.mapSurface.mount(document.createElement("div"));
    expect(ports.mapSurface.status()).toBe("failed");
    /* While the failure stands, remounting must not re-enter the loader —
     * a failed cycle settles only through the retry path, not a bare mount. */
    await ports.mapSurface.mount(document.createElement("div"));
    expect(ports.mapSurface.status()).toBe("failed");
    unmockLazyPorts();
  });
});

vi.mock("../../../src/lib/auth/neon-auth", () => ({
  sendMagicLink: vi.fn(() => Promise.resolve("sent")),
}));
