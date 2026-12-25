/**
 * @vitest-environment jsdom
 *
 * SUT: `FieldWalkSurface` connectivity fact — the anti-slop contract that
 * connection state never prints visibly above the stop title: the localized
 * fact survives ONLY inside an `.sr-only` element while `[data-walk-status]`
 * stays absent, across online/offline/queued/syncing and all three locales.
 */

import { cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldWalkSurface } from "../../../src/components/field-walk/FieldWalkSurface";
import type { FieldWalkSurfaceProps, WalkSurfaceHandlers } from "../../../src/components/field-walk/FieldWalkSurface";
import type { WalkSurfaceState } from "../../../src/components/field-walk/lib/walk-state";
import { sessionViewOf } from "../../../src/features/pilgrimage-stage/stories-fixtures";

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

/* The fact must live inside an `.sr-only` node — asserting document text
 * alone would miss a visible duplicate, and asserting absence alone would
 * miss the screen-reader lifeline. */
function expectSrOnlyFact(fragment: string): void {
  const nodes = [...document.querySelectorAll("span.sr-only")];
  const hit = nodes.find((node) => node.textContent.includes(fragment));
  expect(hit, `an .sr-only span carries ${fragment}`).toBeDefined();
}

function offlineWalk(online: boolean, pendingOutboxCount: number, syncing: boolean): WalkSurfaceState {
  return walkOf({ connectivity: { online, pendingOutboxCount, syncing } });
}

describe("FieldWalkSurface connectivity fact", () => {
  it("prints nothing visible above the stop title — the fact stays screen-reader only", () => {
    render(<FieldWalkSurface {...propsOf()} />);
    expect(document.querySelector("[data-walk-status]")).toBeNull();
    expectSrOnlyFact("オンライン");
  });

  it("reads offline with the pending count when disconnected", () => {
    render(<FieldWalkSurface {...propsOf({ walk: offlineWalk(false, 2, false) })} />);
    expect(document.querySelector("[data-walk-status]")).toBeNull();
    expectSrOnlyFact("同期待ち");
    expectSrOnlyFact("2");
  });

  it("reads offline even online while the outbox owes entries", () => {
    render(<FieldWalkSurface {...propsOf({ walk: offlineWalk(true, 1, false) })} />);
    expectSrOnlyFact("オフライン");
  });

  it("appends the syncing marker during a replay", () => {
    render(<FieldWalkSurface {...propsOf({ walk: offlineWalk(true, 1, true) })} />);
    expectSrOnlyFact("同期中");
  });

  it("localizes the fact in zh and en, still inside the sr-only node", () => {
    render(<FieldWalkSurface {...propsOf({ locale: "zh", walk: offlineWalk(false, 3, false) })} />);
    expectSrOnlyFact("离线");
    expectSrOnlyFact("3");
    cleanup();
    render(<FieldWalkSurface {...propsOf({ locale: "en" })} />);
    expectSrOnlyFact("Online");
  });
});
