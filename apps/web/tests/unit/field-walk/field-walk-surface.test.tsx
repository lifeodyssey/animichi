/**
 * @vitest-environment jsdom
 *
 * SUT: `FieldWalkSurface` — the pure-props field surface across its eight
 * states: connectivity pill honesty, stop-switcher hanko dots, proximity
 * arrival badge, hero loading/error/empty fallbacks and the photo-picker
 * wiring. Everything rendered straight from props — the controller never enters.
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

function missingInput(): never {
  throw new Error("the photo input did not mount");
}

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

/* Connection state never prints visibly above the stop title (anti-slop
 * contract): the fact survives ONLY as a screen-reader line inside the
 * sheet, so these cases read `textContent` of the rendered document. */
function sheetText(): string {
  return document.body.textContent;
}

describe("FieldWalkSurface connectivity fact", () => {
  it("prints nothing visible above the stop title — the fact stays screen-reader only", () => {
    render(<FieldWalkSurface {...propsOf()} />);
    expect(document.querySelector("[data-walk-status]")).toBeNull();
    expect(sheetText()).toContain("オンライン");
  });

  it("reads offline with the pending count when disconnected", () => {
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ connectivity: { online: false, pendingOutboxCount: 2, syncing: false } }) })} />);
    expect(sheetText()).toContain("同期待ち");
    expect(sheetText()).toContain("2");
  });

  it("reads offline even online while the outbox owes entries", () => {
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ connectivity: { online: true, pendingOutboxCount: 1, syncing: false } }) })} />);
    expect(sheetText()).toContain("オフライン");
  });

  it("appends the syncing marker during a replay", () => {
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ connectivity: { online: true, pendingOutboxCount: 1, syncing: true } }) })} />);
    expect(sheetText()).toContain("同期中");
  });

  it("localizes the fact in zh and en", () => {
    render(<FieldWalkSurface {...propsOf({ locale: "zh", walk: walkOf({ connectivity: { online: false, pendingOutboxCount: 3, syncing: false } }) })} />);
    expect(sheetText()).toContain("离线");
    expect(sheetText()).toContain("3");
    cleanup();
    render(<FieldWalkSurface {...propsOf({ locale: "en" })} />);
    expect(sheetText()).toContain("Online");
  });
});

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

describe("FieldWalkSurface photo wiring", () => {
  it("renders no photo-capture button when the walk has no selected stop", () => {
    render(<FieldWalkSurface {...propsOf({ view: sessionViewOf({ clusters: [] }), walk: walkOf({ selection: undefined }) })} />);
    expect(screen.queryByText("現地の写真を撮る")).toBeNull();
    expect(screen.queryByText("写真を撮り直す")).toBeNull();
  });

  it("scopes the capture label to the selected stop — stop 2 without a photo still offers capture", () => {
    const photos = { "point-uji-bridge": "blob:field" };
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ fieldPhotoUrls: photos, selection: { pointId: "point-uji-bridge" } }) })} />);
    expect(screen.getByText("写真を撮り直す")).toBeTruthy();
    cleanup();
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ fieldPhotoUrls: photos, selection: { pointId: "point-keihan-uji" } }) })} />);
    expect(screen.queryByText("写真を撮り直す")).toBeNull();
    expect(screen.getByText("現地の写真を撮る")).toBeTruthy();
  });

  it("passes the field photo object URL into the compare frame", () => {
    render(<FieldWalkSurface {...propsOf({ walk: walkOf({ fieldPhotoUrls: { "point-uji-bridge": "blob:field" } }) })} />);
    expect(screen.getByAltText("現地で撮った写真").getAttribute("src")).toBe("blob:field");
    expect(screen.getByText("写真を撮り直す")).toBeTruthy();
  });

  it("opens the file picker from the capture button", async () => {
    const ref = createRef<HTMLInputElement>();
    render(<FieldWalkSurface {...propsOf({ photoInputRef: ref })} />);
    const click = vi.fn();
    if (ref.current !== null) ref.current.click = click;
    await userEvent.click(screen.getByText("現地の写真を撮る"));
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("forwards a picked file and resets the input", () => {
    const handlers = handlersOf();
    const ref = createRef<HTMLInputElement>();
    render(<FieldWalkSurface {...propsOf({ handlers, photoInputRef: ref })} />);
    const input = ref.current ?? missingInput();
    const file = new File(["x"], "a.jpg", { type: "image/jpeg" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(handlers.onPhotoPicked).toHaveBeenCalledWith(file);
    expect(input.value).toBe("");
  });

  it("ignores a change that carries no file", () => {
    const handlers = handlersOf();
    const ref = createRef<HTMLInputElement>();
    render(<FieldWalkSurface {...propsOf({ handlers, photoInputRef: ref })} />);
    const input = ref.current;
    if (!(input instanceof HTMLInputElement)) throw new Error("photo input missing");
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(handlers.onPhotoPicked).not.toHaveBeenCalled();
  });
});
