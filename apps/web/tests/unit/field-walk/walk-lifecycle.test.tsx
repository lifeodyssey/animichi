/**
 * @vitest-environment jsdom
 *
 * SUT: the `/walk/$id` lifecycle blockers — B1 (route switching disposes
 * controller A and hydrates controller B fresh), B2 (mount → unmount leaves zero
 * active window online/offline listeners, StrictMode included) and B6 (an
 * empty guest draft settles out of loading into the honest empty state).
 */

import { StrictMode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { FieldWalkRouteView } from "../../../src/components/field-walk/FieldWalkRouteView";
import { browserConnectivity } from "../../../src/components/field-walk/lib/walk-deps";
import { flushAsync, makeWalkDeps, walkClustersJson, WALK_ROUTE_ID } from "./walk-fixtures";

afterEach(cleanup);

async function settle(): Promise<void> {
  await act(async () => { await flushAsync(); });
}

describe("B1 — route switching disposes and recreates the controller", () => {
  it("disposes controller A and hydrates controller B fresh on /walk/A → /walk/B", async () => {
    const rig = makeWalkDeps();
    /* Both route ids hydrate through the injected saved-route seam — the
     * realistic signed-in mount — so the switch exercises a full dispose
     * and recreate with clusters on both sides. */
    const loadRoute = () => Promise.resolve({ title: "宇治巡礼", clusters: JSON.parse(walkClustersJson()) as never });
    const deps = { ...rig.deps, loadRoute };
    const file = new File(["field"], "field.jpg", { type: "image/jpeg" });
    const view = render(<FieldWalkRouteView routeId="route-a" deps={deps} />);
    await settle();
    expect(rig.connectivity.listenerCount()).toBe(1);
    const input = document.querySelector("input[type='file']");
    if (!(input instanceof HTMLInputElement)) throw new Error("photo input missing");
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.change(input, { target: { files: [file] } });
    await settle();
    expect(Object.keys(rig.objectUrls.revoked)).toHaveLength(0);
    view.rerender(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={deps} />);
    await settle();
    /* controller A is gone: its connectivity subscription dropped and the object
     * URL it minted for route A's photo was revoked at disposal. */
    expect(rig.connectivity.listenerCount()).toBe(1);
    expect(rig.objectUrls.revoked.length).toBeGreaterThanOrEqual(1);
    /* controller B hydrates fresh: the walk bar is back for the new route id. */
    await waitFor(() => { expect(screen.getByText("0 / 3 巡礼済")).toBeTruthy(); });
  });
});

type WindowListenerSpy = MockInstance<(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => void>;

function countCalls(spy: WindowListenerSpy, type: "online" | "offline"): number {
  return spy.mock.calls.filter((call) => call[0] === type).length;
}

interface WindowListenerProbe {
  net(type: "online" | "offline"): number;
  restore(): void;
}

function probeWindowListeners(): WindowListenerProbe {
  const addSpy = vi.spyOn(window, "addEventListener") as unknown as WindowListenerSpy;
  const removeSpy = vi.spyOn(window, "removeEventListener") as unknown as WindowListenerSpy;
  return {
    net: (type) => countCalls(addSpy, type) - countCalls(removeSpy, type),
    restore: () => { addSpy.mockRestore(); removeSpy.mockRestore(); },
  };
}

describe("B2 — mount and unmount leave zero window listeners", () => {
  it("browser connectivity attaches inside subscribe and detaches at dispose", async () => {
    const rig = makeWalkDeps();
    const connectivity = browserConnectivity();
    const probe = probeWindowListeners();
    const view = render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={{ ...rig.deps, connectivity }} />);
    await settle();
    expect(probe.net("online")).toBeGreaterThanOrEqual(1);
    expect(probe.net("offline")).toBeGreaterThanOrEqual(1);
    view.unmount();
    await settle();
    expect(probe.net("online")).toBe(0);
    expect(probe.net("offline")).toBe(0);
    probe.restore();
  });

  it("StrictMode double-mount nets to zero after the final unmount", async () => {
    const rig = makeWalkDeps();
    const connectivity = browserConnectivity();
    const probe = probeWindowListeners();
    const view = render(
      <StrictMode><FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={{ ...rig.deps, connectivity }} /></StrictMode>,
    );
    await settle();
    view.unmount();
    await settle();
    expect(probe.net("online")).toBe(0);
    expect(probe.net("offline")).toBe(0);
    probe.restore();
  });
});

describe("B6 — an empty guest draft settles into the empty state", () => {
  it("leaves loading and renders the honest empty notice with guidance", async () => {
    const rig = makeWalkDeps({ draft: false });
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={rig.deps} />);
    await settle();
    await waitFor(() => { expect(screen.getByRole("status")).toBeTruthy(); });
    expect(screen.getByText("くらべる写真がありません")).toBeTruthy();
    expect(screen.getByText("聖地に着いたら写真を撮りましょう")).toBeTruthy();
  });
});
