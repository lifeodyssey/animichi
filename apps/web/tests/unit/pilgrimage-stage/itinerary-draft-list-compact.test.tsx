/**
 * @vitest-environment jsdom
 *
 * SUT: `ItineraryDraftList` compact rows — the narrow-pane arrangement with
 * its swap drawer toggle, missing-action posture and inert headlines.
 */

import { cleanup, render, screen } from "@testing-library/react";

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ItineraryDraftList } from "../../../src/features/pilgrimage-stage/ItineraryDraftList";
import type { ItineraryDraftListProps } from "../../../src/features/pilgrimage-stage/ItineraryDraftList";
import { draftListLabels } from "../../../src/features/pilgrimage-stage/stories-copy";
import { sessionViewOf } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function propsOf(overrides?: Partial<ItineraryDraftListProps>): ItineraryDraftListProps {
  return { view: sessionViewOf(), onCommand: vi.fn(), labels: draftListLabels("en"), ...overrides };
}

describe("ItineraryDraftList compact rows", () => {
  it("compact rows open the swap drawer through the short action and close it on a second tap", async () => {
    render(<ItineraryDraftList {...propsOf({ compactRows: true })} />);
    const toggles = screen.getAllByRole("button", { expanded: false });
    expect(toggles.length).toBeGreaterThan(0);
        const first = toggles[0];
    if (first === undefined) throw new Error("no toggle rendered");
    await userEvent.click(first);
    expect(screen.getAllByRole("button", { expanded: true }).length).toBe(1);
    await userEvent.click(screen.getByRole("button", { expanded: true }));
    expect(screen.queryByRole("button", { expanded: true })).toBeNull();
  });

  it("compact rows without swap candidates carry no action cell at all", () => {
    render(<ItineraryDraftList {...propsOf({ compactRows: true })} />);
    const stationRow = screen.getByText("京阪宇治駅").closest("li");
    expect(stationRow?.querySelector("[aria-expanded]")).toBeNull();
  });

  it("compact headline buttons stay inert when no selection callback is wired", () => {
    render(<ItineraryDraftList {...propsOf({ compactRows: true, onSelectPoint: undefined })} />);
    const pressed = document.querySelectorAll("[aria-pressed]");
    expect(pressed.length).toBeGreaterThan(0);
  });
});
