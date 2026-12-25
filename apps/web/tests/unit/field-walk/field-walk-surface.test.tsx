/**
 * @vitest-environment jsdom
 *
 * SUT: `FieldWalkSurface` — the pure-props field surface across proximity,
 * stop-switcher hanko dots, hero loading/error/empty fallbacks and layout.
 * The connectivity fact lives in `field-walk-connectivity.test.tsx`, the
 * photo-picker wiring in `field-walk-photo.test.tsx`; everything rendered
 * straight from props — the controller never enters.
 */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldWalkSurface } from "../../../src/components/field-walk/FieldWalkSurface";
import type { FieldWalkSurfaceProps, WalkSurfaceHandlers } from "../../../src/components/field-walk/FieldWalkSurface";
import type { WalkSurfaceState } from "../../../src/components/field-walk/lib/walk-state";
import { sessionViewOf, clusterOfUjiBridge, UJI_BRIDGE } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function handlersOf(): WalkSurfaceHandlers {
  return { onSelectStop: vi.fn(), onCheckIn: vi.fn(), onShare: vi.fn(), onRetry: vi.fn(), onPhotoPicked: vi.fn() };
}

function walkOf(overrides?: Partial<WalkSurfaceState>): WalkSurfaceState {
  return {
    selection: { pointId: "point-uji-bridge" },
    connectivity: { online: true, pendingOutboxCount: 0, syncing: false },
    checkIns: { syncedPointIds: new Set(), queuedPointIds: new Set() },
    geo: undefined,
    fieldPhotoUrls: {},
    sharing: false,
    title: "テスト巡礼",
    ...overrides,
  };
}

function propsOf(overrides?: Partial<FieldWalkSurfaceProps>): FieldWalkSurfaceProps {
  return { view: sessionViewOf(), walk: walkOf(), locale: "ja", handlers: handlersOf(), photoInputRef: createRef<HTMLInputElement>(), ...overrides };
}

describe("FieldWalkSurface proximity and stops", () => {
  it("shows the arrival word in the title caption within 100m, meters beyond it", () => {
    const geo = { status: "granted" as const, latitude: UJI_BRIDGE.latitude, longitude: UJI_BRIDGE.longitude };
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ geo }) })} />);
    expect(screen.getByText(/現地付近/u)).toBeTruthy();
  });

  it("hides the proximity badge without a granted fix", () => {
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ geo: { status: "denied" } }) })} />);
    expect(screen.queryByText("現地付近")).toBeNull();
  });

  it("stamps hanko dots per stop state in the switcher", () => {
    const checkIns = { syncedPointIds: new Set(["point-keihan-uji"]), queuedPointIds: new Set(["point-uji-bridge"]) };
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ checkIns }) })} />);
    expect(screen.getByText("2 / 4 巡礼済")).toBeTruthy();
  });

  it("emits selection, check-in, share and retry callbacks", async () => {
    const handlers = handlersOf();
    render(<FieldWalkSurface {...propsOf({ handlers })} />);
    const switcher = screen.getByRole("navigation", { name: "立ち寄り場所" });
    await userEvent.click(switcher.querySelectorAll("button")[0] as HTMLElement);
    expect(handlers.onSelectStop).toHaveBeenCalledWith("point-keihan-uji");
    await userEvent.click(screen.getByRole("button", { name: "巡礼済にする" }));
    expect(handlers.onCheckIn).toHaveBeenCalledWith("point-uji-bridge");
    await userEvent.click(screen.getByRole("button", { name: "9:16でシェア" }));
    expect(handlers.onShare).toHaveBeenCalledWith("point-uji-bridge");
  });
});

describe("FieldWalkSurface hero states", () => {
  it("renders loading while hydration is in flight with no clusters and no error", () => {
    render(<FieldWalkSurface {...propsOf({ view: sessionViewOf({ clusters: [] }), walk: walkOf({ hydrating: true }) })} />);
    expect(screen.getByRole("status").textContent).toContain("読み込み中");
  });

  it("does not render loading once hydration settles with no clusters", () => {
    render(<FieldWalkSurface {...propsOf({ view: sessionViewOf({ clusters: [] }) })} />);
    expect(screen.queryByText(/読み込み中/u)).toBeNull();
    expect(screen.getByText(/くらべる写真がありません/u)).toBeTruthy();
  });

  it("renders the error state with a retry that calls back", async () => {
    const handlers = handlersOf();
    render(<FieldWalkSurface {...propsOf({ view: sessionViewOf({ clusters: [], error: "upstream_unavailable" }), handlers })} />);
    await userEvent.click(screen.getByRole("alert").querySelector("button") as HTMLElement);
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders the empty state without frames or points", () => {
    const emptyCluster = { ...clusterOfUjiBridge(), anchorPoint: { ...clusterOfUjiBridge().anchorPoint, screenshot_url: "" } };
    render(<FieldWalkSurface {...propsOf({ view: sessionViewOf({ clusters: [emptyCluster] }) })} />);
    expect(screen.getByText(/くらべる写真がありません/u)).toBeTruthy();
  });

});

describe("FieldWalkSurface hero and caption edge postures", () => {
  it("a stop without title or episode and no granted fix renders no caption line", () => {
    const bare = { ...UJI_BRIDGE, title: undefined as unknown as string, episode: undefined as unknown as number };
    const cluster = { ...clusterOfUjiBridge(), anchorPoint: bare };
    const view = sessionViewOf({ clusters: [cluster] });
    render(<FieldWalkSurface {...propsOf({ view, walk: walkOf({ geo: { status: "denied" } }) })} />);
    expect(screen.queryByText(/話/u)).toBeNull();
  });

  it("a stop with an empty screenshot and no field photo falls back to the empty hero", () => {
    const bare = { ...UJI_BRIDGE, screenshot_url: "" };
    const cluster = { ...clusterOfUjiBridge(), anchorPoint: bare };
    const view = sessionViewOf({ clusters: [cluster] });
    render(<FieldWalkSurface {...propsOf({ view })} />);
    expect(screen.queryByRole("img", { name: /アニメ/u })).toBeNull();
  });

  it("a field photo alone still mounts the compare hero even without an anime shot", () => {
    const bare = { ...UJI_BRIDGE, screenshot_url: "" };
    const cluster = { ...clusterOfUjiBridge(), anchorPoint: bare };
    const view = sessionViewOf({ clusters: [cluster] });
    render(<FieldWalkSurface {...propsOf({ view, walk: walkOf({ fieldPhotoUrls: { [UJI_BRIDGE.id]: "blob:field" } }) })} />);
    expect(screen.queryByAltText("現地で撮った写真")).toBeTruthy();
  });
});

describe("FieldWalkSurface layout contract (B6)", () => {
  it("renders no stop switcher for a walk with zero clusters", () => {
    /* Pixel QA r1: the empty strip was a dead bottom bar under a surface
     * whose hero already explains the empty state. */
    render(<FieldWalkSurface {...propsOf({ view: sessionViewOf({ clusters: [] }) })} />);
    expect(screen.queryByRole("navigation", { name: "立ち寄り場所" })).toBeNull();
  });

  it("keeps the stop switcher for a walk with stops", () => {
    render(<FieldWalkSurface {...propsOf()} />);
    expect(screen.getByRole("navigation", { name: "立ち寄り場所" })).toBeTruthy();
  });

  it("centers the frame at the editorial reading measure on desktop", () => {
    const { container } = render(<FieldWalkSurface {...propsOf()} />);
    const frame = container.firstElementChild;
    expect(frame?.className).toContain("mx-auto");
    expect(frame?.className).toContain("max-w-3xl");
  });
});
