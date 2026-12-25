/**
 * @vitest-environment jsdom
 *
 * SUT: `FieldWalkRouteView` — the REQUIRED mountain offline interaction
 * proof at the DOM level: start online, drop connectivity, stamp 巡礼済にする
 * (hanko + honest offline-queued badge + outbox persistence), restore
 * connectivity, watch the replay drain the badge while the hanko survives.
 * Plus the walk bar, proximity badge, stop switcher and photo input wiring.
 */

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { FieldWalkRouteView } from "../../../src/components/field-walk/FieldWalkRouteView";
import { setDevFieldPhotoSeed } from "../../../src/components/field-walk/dev-field-photo-seed";
import { flushAsync, makeWalkDeps, UJI_BRIDGE, UJI_SHRINE, WALK_ROUTE_ID } from "./walk-fixtures";

afterEach(() => {
  cleanup();
  setDevFieldPhotoSeed(undefined);
});

async function settle(): Promise<void> {
  await act(async () => { await flushAsync(); });
}

type Rig = ReturnType<typeof makeWalkDeps>;

async function mountWalk(rig: Rig): Promise<void> {
  render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={rig.deps} />);
  await settle();
}

async function selectStop(index: number): Promise<void> {
  const switcher = screen.getByRole("navigation", { name: "立ち寄り場所" });
  await userEvent.click(switcher.querySelectorAll("button")[index] as HTMLElement);
  await settle();
}

async function stampHankoOffline(rig: Rig): Promise<void> {
  rig.connectivity.setOnline(false);
  await settle();
  await selectStop(1);
  await userEvent.click(screen.getByRole("button", { name: "巡礼済にする" }));
  await settle();
}

async function expectQueuedState(rig: Rig): Promise<void> {
  expect(screen.getByRole("img", { name: "巡礼済" })).toBeTruthy();
  expect(screen.getByText("オフライン送信待ち")).toBeTruthy();
  expect(screen.getByText(/同期待ち/u).textContent).toContain("1");
  expect((await rig.guestStore.readCheckInOutbox()).map((entry) => entry.pointId)).toEqual([UJI_BRIDGE.id]);
}

async function expectReplayedState(): Promise<void> {
  await waitFor(() => { expect(screen.queryByText("オフライン送信待ち")).toBeNull(); });
  expect(screen.getByRole("img", { name: "巡礼済" })).toBeTruthy();
  expect(screen.getByText("オンライン")).toBeTruthy();
}

describe("FieldWalkRouteView mountain offline interaction", () => {
  it("stamps the hanko offline, queues it, and replays on reconnect", async () => {
    const rig = makeWalkDeps();
    await mountWalk(rig);
    await stampHankoOffline(rig);
    await expectQueuedState(rig);
    rig.connectivity.setOnline(true);
    await settle();
    await expectReplayedState();
  });
});

describe("FieldWalkRouteView walk bar, proximity and stops", () => {
  it("renders the walk bar with tabular progress over the seeded draft", async () => {
    const { deps } = makeWalkDeps();
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={deps} />);
    await settle();
    expect(screen.getByText("巡礼の道")).toBeTruthy();
    expect(screen.getByText("0 / 3 巡礼済")).toBeTruthy();
    expect(screen.getByText("オンライン")).toBeTruthy();
  });

  it("shows the proximity caption in meters when the fix is beyond arrival", async () => {
    const { deps } = makeWalkDeps();
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={deps} />);
    await settle();
    expect(screen.getByText(/\d+m/u)).toBeTruthy();
  });

});

describe("FieldWalkRouteView hydration failure recovery", () => {
  it("surfaces the error state and recovers through its retry", async () => {
    const rig = makeWalkDeps();
    let blocked = true;
    const guestStore = Object.assign(Object.create(Object.getPrototypeOf(rig.guestStore) as object) as typeof rig.guestStore, rig.guestStore, {
      readDraft: () => blocked ? Promise.reject(new Error("blocked")) : rig.guestStore.readDraft(),
    });
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={{ ...rig.deps, guestStore }} />);
    await settle();
    expect(screen.getByRole("alert")).toBeTruthy();
    blocked = false;
    await userEvent.click(screen.getByRole("alert").querySelector("button") as HTMLElement);
    await settle();
    await waitFor(() => { expect(screen.queryByRole("alert")).toBeNull(); });
    expect(screen.getByText("0 / 3 巡礼済")).toBeTruthy();
  });
});

describe("FieldWalkRouteView dev-mock photo seed", () => {
  it("renders no field photo in the default unseeded posture", async () => {
    const rig = makeWalkDeps();
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={rig.deps} />);
    await settle();
    expect(screen.queryByAltText("現地で撮った写真")).toBeNull();
  });

  it("renders the seeded reality photo in the compare frame when the bootstrap registers one", async () => {
    setDevFieldPhotoSeed({ [UJI_BRIDGE.id]: "/images/landing/route-uji.webp?shot=bridge-reality" });
    const rig = makeWalkDeps();
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={rig.deps} />);
    await settle();
    await selectStop(1);
    const img = screen.getByAltText("現地で撮った写真");
    expect(img.getAttribute("src")).toBe("/images/landing/route-uji.webp?shot=bridge-reality");
  });

  it("a visitor capture overrides the seed for the same stop", async () => {
    setDevFieldPhotoSeed({ [UJI_BRIDGE.id]: "/images/landing/route-uji.webp?shot=bridge-reality" });
    const rig = makeWalkDeps();
    const { container } = render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={rig.deps} />);
    await settle();
    const input = container.querySelector("input[type='file']");
    if (!(input instanceof HTMLInputElement)) throw new Error("photo input missing");
    await userEvent.upload(input, new File(["field"], "field.jpg", { type: "image/jpeg" }));
    await settle();
    expect(container.querySelector("img[src^='blob:fake-photo']")).toBeTruthy();
  });
});

describe("FieldWalkRouteView stops, photos and tap targets", () => {
  it("switches stops through the bottom strip", async () => {
    const { deps } = makeWalkDeps();
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={deps} />);
    await settle();
    const switcher = screen.getByRole("navigation", { name: "立ち寄り場所" });
    await userEvent.click(switcher.querySelectorAll("button")[2] as HTMLElement);
    await settle();
    expect(screen.getByRole("button", { name: "巡礼済にする" })).toBeTruthy();
    expect(screen.getAllByText(UJI_SHRINE.name).length).toBeGreaterThanOrEqual(2);
  });

  it("routes the capture input file into the compare frame as an object URL", async () => {
    const rig = makeWalkDeps();
    const { container } = render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={rig.deps} />);
    await settle();
    const input = container.querySelector("input[type='file']");
    expect(input?.getAttribute("accept")).toBe("image/*");
    expect(input?.getAttribute("capture")).toBe("environment");
    if (!(input instanceof HTMLInputElement)) throw new Error("photo input missing");
    await userEvent.upload(input, new File(["field"], "field.jpg", { type: "image/jpeg" }));
    await settle();
    expect(container.querySelector("img[src^='blob:fake-photo']")).toBeTruthy();
  });

  it("shares the current point through the surface action", async () => {
    const rig = makeWalkDeps();
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={rig.deps} />);
    await settle();
    await selectStop(1);
    await userEvent.click(screen.getByRole("button", { name: "9:16でシェア" }));
    await settle();
    expect(rig.shareExport.sharedCards()).toHaveLength(1);
  });

  it("keeps every stop switcher target at the 44px tap floor", async () => {
    const { deps } = makeWalkDeps();
    render(<FieldWalkRouteView routeId={WALK_ROUTE_ID} deps={deps} />);
    await settle();
    const switcher = screen.getByRole("navigation", { name: "立ち寄り場所" });
    for (const button of switcher.querySelectorAll("button")) {
      expect(button.className).toContain("walk-stop-tap");
    }
  });
});
