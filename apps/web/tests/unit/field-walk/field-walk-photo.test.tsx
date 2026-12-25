/**
 * @vitest-environment jsdom
 *
 * SUT: `FieldWalkSurface` photo-picker wiring — the capture button scopes its
 * label to the selected stop, the compare frame reads the object URL, the
 * hidden input opens and resets, and an empty change is ignored.
 */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldWalkSurface } from "../../../src/components/field-walk/FieldWalkSurface";
import type { FieldWalkSurfaceProps, WalkSurfaceHandlers } from "../../../src/components/field-walk/FieldWalkSurface";
import type { WalkSurfaceState } from "../../../src/components/field-walk/lib/walk-state";
import { sessionViewOf } from "../../../src/features/pilgrimage-stage/stories-fixtures";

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
