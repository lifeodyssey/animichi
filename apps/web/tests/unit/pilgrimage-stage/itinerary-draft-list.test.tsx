/**
 * @vitest-environment jsdom
 *
 * SUT: `ItineraryDraftList` — the curated draft rows. Behavioral contracts:
 * at most CURATED_STOP_LIMIT rows; transit and walk minutes render
 * SEPARATELY (never collapsed); swap chips cap at MAX_SWAP_CANDIDATES and
 * emit `swap_anchor`; the undo window emits `undo`; the save CTA emits
 * `save_route` with the title; errors dismiss through `dismiss_error`.
 */

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ItineraryDraftList, curatedStopsOf, draftListIsBusy, undoIsActive, undoWindowMsOf } from "../../../src/features/pilgrimage-stage/ItineraryDraftList";
import type { ItineraryDraftListProps } from "../../../src/features/pilgrimage-stage/ItineraryDraftList";
import { CURATED_STOP_LIMIT, MAX_SWAP_CANDIDATES, UNDO_WINDOW_MS } from "../../../src/features/pilgrimage-stage/lib/constants";
import { draftListLabels } from "../../../src/features/pilgrimage-stage/stories-copy";
import { AGATA_SHRINE, KEIHAN_UJI_STATION, sessionViewOf, ujiClusters } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function propsOf(overrides?: Partial<ItineraryDraftListProps>): ItineraryDraftListProps {
  return { view: sessionViewOf(), onCommand: vi.fn(), labels: draftListLabels("en"), ...overrides };
}

describe("ItineraryDraftList rows", () => {
  it("renders every curated cluster as a flat row without nested card boxes", () => {
    render(<ItineraryDraftList {...propsOf()} />);
    expect(screen.getAllByRole("listitem").length).toBe(4);
  });

  it("renders transit and walk minutes as separate numbers", () => {
    render(<ItineraryDraftList {...propsOf()} />);
    const text: string = document.body.textContent;
    expect(text).toContain("transit 12 min");
    expect(text).toContain("walk 9 min");
  });

  it("a two-point colocated stop badges 2 while a single-point stop hides the badge (Thread 4 differential)", () => {
    render(<ItineraryDraftList {...propsOf()} />);
    expect(screen.getAllByText(/same place · 2 points/u).length).toBe(2);
    expect(screen.queryByText(/same place · 1 points/u)).toBeNull();
    const stationRow = screen.getByText("京阪宇治駅").closest("li");
    expect(stationRow?.textContent ?? "").not.toContain("same place");
  });

  it("shows the co-located member count only for multi-member clusters", () => {
    render(<ItineraryDraftList {...propsOf()} />);
    expect(screen.getAllByText(/same place · 2 points/u).length).toBe(2);
    expect(screen.queryByText(/same place · 1 points/u)).toBeNull();
  });

  it("caps swap chips at MAX_SWAP_CANDIDATES per stop", () => {
    render(<ItineraryDraftList {...propsOf()} />);
    const chips = screen.getAllByRole("group");
    for (const group of chips) expect(group.querySelectorAll("button").length).toBeLessThanOrEqual(MAX_SWAP_CANDIDATES);
  });

  it("a swap chip emits swap_anchor with the group and candidate ids", async () => {
    const onCommand = vi.fn();
    render(<ItineraryDraftList {...propsOf({ onCommand })} />);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(AGATA_SHRINE.name, "u") }));
    expect(onCommand).toHaveBeenCalledWith({ type: "swap_anchor", groupId: "group-uji-shrines", replacementPointId: AGATA_SHRINE.id });
  });

  it("the selected anchor headline is pressed and emits onSelectPoint", async () => {
    const onSelectPoint = vi.fn();
    render(<ItineraryDraftList {...propsOf({ selectedPointId: KEIHAN_UJI_STATION.id, onSelectPoint })} />);
    const pressed = screen.getByRole("button", { pressed: true });
    await userEvent.click(pressed);
    expect(onSelectPoint).toHaveBeenCalledWith(KEIHAN_UJI_STATION.id);
  });
});

describe("ItineraryDraftList commands", () => {
  it("the undo banner emits undo inside the 6-second window", async () => {
    const onCommand = vi.fn();
    render(<ItineraryDraftList {...propsOf({ view: sessionViewOf({ undoAvailableUntil: 4000 }), nowMs: 0, onCommand })} />);
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(onCommand).toHaveBeenCalledWith({ type: "undo" });
  });

  it("no undo banner outside the window or without a deadline", () => {
    render(<ItineraryDraftList {...propsOf({ view: sessionViewOf({ undoAvailableUntil: 100 }), nowMs: 5000 })} />);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    cleanup();
    render(<ItineraryDraftList {...propsOf()} />);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

});

describe("ItineraryDraftList undo window", () => {
  it("a second undo window after expiry mounts a fresh operable banner (B5 differential)", () => {
    vi.useFakeTimers();
    try {
      const onCommand = vi.fn();
      const first = sessionViewOf({ undoAvailableUntil: 1000 });
      const { rerender } = render(<ItineraryDraftList {...propsOf({ view: first, nowMs: 0, onCommand })} />);
      act(() => { vi.advanceTimersByTime(1500); });
      expect(screen.queryByRole("button", { name: "Undo" })?.getAttribute("disabled")).not.toBeNull();
      const second = sessionViewOf({ undoAvailableUntil: 7000 });
      rerender(<ItineraryDraftList {...propsOf({ view: second, nowMs: 3000, onCommand })} />);
      const undo = screen.getByRole("button", { name: "Undo" });
      expect(undo.getAttribute("disabled")).toBeNull();
      fireEvent.click(undo);
      expect(onCommand).toHaveBeenCalledWith({ type: "undo" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("the save CTA emits save_route with the localized title", async () => {
    const onCommand = vi.fn();
    render(<ItineraryDraftList {...propsOf({ onCommand })} />);
    await userEvent.click(screen.getByRole("button", { name: "Save the itinerary" }));
    expect(onCommand).toHaveBeenCalledWith({ type: "save_route", title: "Uji pilgrimage" });
  });

  it("save is disabled when disabled or when there are no stops", () => {
    render(<ItineraryDraftList {...propsOf({ disabled: true })} />);
    expect(screen.getByRole("button", { name: "Save the itinerary" }).getAttribute("disabled")).not.toBeNull();
    cleanup();
    render(<ItineraryDraftList {...propsOf({ view: sessionViewOf({ clusters: [] }) })} />);
    expect(screen.getByRole("button", { name: "Save the itinerary" }).getAttribute("disabled")).not.toBeNull();
  });

  it("a disabled list dispatches zero commands from undo or dismiss (Thread 5 differential)", () => {
    const onCommand = vi.fn();
    render(<ItineraryDraftList {...propsOf({ view: sessionViewOf({ undoAvailableUntil: Date.now() + 5000, error: "planning_failed" }), disabled: true, onCommand })} />);
    const undo = screen.getByRole("button", { name: "Undo" });
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    expect(undo.getAttribute("disabled")).not.toBeNull();
    expect(dismiss.getAttribute("disabled")).not.toBeNull();
    fireEvent.click(undo);
    fireEvent.click(dismiss);
    expect(onCommand).not.toHaveBeenCalled();
  });

});

describe("ItineraryDraftList error strip", () => {
  it("the error strip announces itself and dismisses through dismiss_error", async () => {
    const onCommand = vi.fn();
    render(<ItineraryDraftList {...propsOf({ view: sessionViewOf({ error: "planning_failed" }), onCommand })} />);
    expect(screen.getByRole("alert")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onCommand).toHaveBeenCalledWith({ type: "dismiss_error" });
  });
});

describe("ItineraryDraftList states", () => {
  it("recognizing/planning/curating with no stops shows the loading notice", () => {
    for (const stage of ["recognizing", "planning", "curating"] as const) {
      cleanup();
      render(<ItineraryDraftList {...propsOf({ view: sessionViewOf({ stage, clusters: [] }) })} />);
      expect(screen.getByRole("status")).toBeTruthy();
    }
  });

  it("settled with no stops shows the empty notice", () => {
    render(<ItineraryDraftList {...propsOf({ view: sessionViewOf({ clusters: [] }) })} />);
    expect(screen.getByText("No pilgrimage points yet")).toBeTruthy();
  });
});

describe("pure view helpers", () => {
  it("curatedStopsOf caps at CURATED_STOP_LIMIT", () => {
    const fixture = ujiClusters();
    const many = Array.from({ length: CURATED_STOP_LIMIT + 2 }, (_, index) => {
      const cluster = fixture[index % fixture.length];
      if (cluster === undefined) throw new Error("fixture cluster missing");
      return cluster;
    });
    expect(curatedStopsOf(sessionViewOf({ clusters: many })).length).toBe(CURATED_STOP_LIMIT);
  });

  it("undoIsActive honors the deadline strictly", () => {
    expect(undoIsActive(undefined, 0)).toBe(false);
    expect(undoIsActive(100, 99)).toBe(true);
    expect(undoIsActive(100, 100)).toBe(false);
  });

  it("undoWindowMsOf clamps into the standing window", () => {
    expect(undoWindowMsOf(undefined, 0)).toBe(0);
    expect(undoWindowMsOf(UNDO_WINDOW_MS + 9999, 0)).toBe(UNDO_WINDOW_MS);
    expect(undoWindowMsOf(3000, 1000)).toBe(2000);
    expect(undoWindowMsOf(500, 900)).toBe(0);
  });

  it("draftListIsBusy is true only upstream of a visible draft", () => {
    expect(draftListIsBusy("planning", 0)).toBe(true);
    expect(draftListIsBusy("planning", 2)).toBe(false);
    expect(draftListIsBusy("settled", 0)).toBe(false);
  });
});
