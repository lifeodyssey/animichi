/**
 * @vitest-environment jsdom
 *
 * SUT: `FieldWalkSurface`'s next-stop shortcut in the field sheet actions —
 * tapping it moves the selected stop to the next cluster's anchor point.
 */

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FieldWalkSurface, type FieldWalkSurfaceProps, type WalkSurfaceHandlers } from "../../../src/components/field-walk/FieldWalkSurface";
import type { WalkSurfaceState } from "../../../src/components/field-walk/lib/walk-state";
import { clusterOfShrines, sessionViewOf, UJI_BRIDGE } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function handlersOf(): WalkSurfaceHandlers {
  return { onSelectStop: vi.fn(), onCheckIn: vi.fn(), onShare: vi.fn(), onRetry: vi.fn(), onPhotoPicked: vi.fn() };
}

function walkOf(): WalkSurfaceState {
  return {
    selection: { pointId: UJI_BRIDGE.id },
    connectivity: { online: true, pendingOutboxCount: 0, syncing: false },
    checkIns: { syncedPointIds: new Set(), queuedPointIds: new Set() },
    geo: undefined,
    fieldPhotoUrls: {},
    sharing: false,
    title: "テスト巡礼",
  };
}

function propsOf(handlers: WalkSurfaceHandlers): FieldWalkSurfaceProps {
  return { view: sessionViewOf(), walk: walkOf(), locale: "ja", handlers, photoInputRef: createRef<HTMLInputElement>() };
}

describe("FieldWalkSurface next-stop shortcut", () => {
  it("selects the next cluster's anchor point when tapped", async () => {
    const handlers = handlersOf();
    render(<FieldWalkSurface {...propsOf(handlers)} />);
    const next = clusterOfShrines().anchorPoint;
    const nextButton = screen.getAllByRole("button", { name: new RegExp(next.name, "u") })
      .find((button) => button.textContent.includes("→"));
    if (nextButton === undefined) throw new Error("next-stop shortcut missing");
    await userEvent.click(nextButton);
    expect(handlers.onSelectStop).toHaveBeenCalledExactlyOnceWith(next.id);
  });
});
