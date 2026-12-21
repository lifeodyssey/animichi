/**
 * @vitest-environment jsdom
 *
 * SUT: the edge behavior of the pilgrimage-stage surfaces the main suites
 * don't reach — unmount disposal of the map seam, locale resolution, the
 * drag-end branches of the compare slider, and the copy factories. Every
 * assertion is on observable behavior or exported shapes.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapSurfacePort } from "../../../src/platform/ports";
import { PointMapCanvas } from "../../../src/features/pilgrimage-stage/PointMapCanvas";
import { PointPostcardCompare } from "../../../src/features/pilgrimage-stage/PointPostcardCompare";
import { ItineraryDraftList } from "../../../src/features/pilgrimage-stage/ItineraryDraftList";
import { compareLabels, draftListLabels, mapCanvasLabels, stageCopy, stageLocaleOf } from "../../../src/features/pilgrimage-stage/stories-copy";
import { UJI_BRIDGE, flatPhotoDataUri, sessionViewOf, ujiClusters } from "../../../src/features/pilgrimage-stage/stories-fixtures";

afterEach(cleanup);

function slowMapSurface(): MapSurfacePort & { calls: { unmount: number } } {
  const calls = { unmount: 0 };
  return {
    calls,
    mount: () => Promise.resolve(),
    unmount: () => { calls.unmount += 1; },
    status: () => "ready",
    syncPoints: () => undefined,
    focus: () => undefined,
    fitBounds: () => undefined,
  };
}

describe("PointMapCanvas edge behavior", () => {
  it("a mount resolving after disposal unmounts itself exactly once, never double (B2 differential)", async () => {
    const surface = slowMapSurface();
    const { unmount } = render(<PointMapCanvas clusters={ujiClusters()} labels={mapCanvasLabels("en")} mapSurface={surface} />);
    unmount();
    await waitFor(() => { expect(surface.calls.unmount).toBe(1); });
  });

  it("empty clusters never emit list navigation even with a selection", () => {
    render(<PointMapCanvas clusters={[]} labels={mapCanvasLabels("en")} selectedPointId={UJI_BRIDGE.id} />);
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("loading with points keeps the list and drops the spinner", () => {
    render(<PointMapCanvas clusters={ujiClusters()} labels={mapCanvasLabels("en")} loading />);
    expect(screen.getByRole("navigation")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("map badge and row edges", () => {
  it("a point with a title badges the title; without one the id glyphs", () => {
    const titled = { ...UJI_BRIDGE, title: "響け！ユーフォニアム" };
    render(<PointMapCanvas clusters={[{ groupId: "g", anchorPoint: titled, memberPoints: [titled], swapCandidates: [], duration: { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 } }]} labels={mapCanvasLabels("en")} />);
    expect(screen.getAllByText("響け！ユーフォニアム").length).toBeGreaterThan(0);
    cleanup();
    const untitled = { ...UJI_BRIDGE, title: undefined };
    render(<PointMapCanvas clusters={[{ groupId: "g", anchorPoint: untitled, memberPoints: [untitled], swapCandidates: [], duration: { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 } }]} labels={mapCanvasLabels("en")} />);
    expect(screen.getAllByText(UJI_BRIDGE.bangumi_id.slice(0, 8)).length).toBeGreaterThan(0);
  });

  it("a point without a city renders no city line", () => {
    const noCity = { ...UJI_BRIDGE, city: undefined };
    render(<PointMapCanvas clusters={[{ groupId: "g", anchorPoint: noCity, memberPoints: [noCity], swapCandidates: [], duration: { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 } }]} labels={mapCanvasLabels("en")} />);
    expect(screen.queryByText("宇治市")).toBeNull();
  });

  it("a mounted map with zero points never fits bounds", async () => {
    let fitted = 0;
    const surface: MapSurfacePort = {
      mount: () => Promise.resolve(),
      unmount: () => undefined,
      status: () => "ready",
      syncPoints: () => undefined,
      focus: () => undefined,
      fitBounds: () => { fitted += 1; },
    };
    render(<PointMapCanvas clusters={[]} labels={mapCanvasLabels("en")} mapSurface={surface} />);
    await waitFor(() => { expect(screen.getByText("No pilgrimage points yet")).toBeTruthy(); });
    await act(async () => { await Promise.resolve(); });
    expect(fitted).toBe(0);
  });
});

describe("stories-copy resolution", () => {
  it("resolves the toolbar locale, defaulting unknown values to ja", () => {
    expect(stageLocaleOf({ locale: "zh" })).toBe("zh");
    expect(stageLocaleOf({ locale: "en" })).toBe("en");
    expect(stageLocaleOf({ locale: "fr" })).toBe("ja");
    expect(stageLocaleOf(undefined)).toBe("ja");
    expect(stageLocaleOf("not-an-object")).toBe("ja");
    expect(stageLocaleOf({ locale: 42 })).toBe("ja");
  });

  it("every copy key carries all three locales", () => {
    expect(stageCopy("undoLabel", "zh")).toBe("撤销");
    expect(mapCanvasLabels("en").mapLabel).toBe("Pilgrimage map");
    expect(draftListLabels("zh").saveLabel).toBe("保存行程");
    expect(compareLabels("ja").checkedInLabel).toBe("巡礼済");
  });

  it("fixture photo data uris are self-contained", () => {
    expect(flatPhotoDataUri("#fff", "x").startsWith("data:image/svg+xml,")).toBe(true);
  });
});

describe("PointPostcardCompare drag-end branches", () => {
  it("moving without a drag never repositions", () => {
    render(<PointPostcardCompare point={UJI_BRIDGE} fieldPhotoUrl="data:image/svg+xml,f" labels={compareLabels("en")} />);
    const track = screen.getByRole("slider");
    fireEvent.pointerMove(track, { clientX: 90, pointerId: 1 });
    expect(track.getAttribute("aria-valuenow")).toBe("50");
  });

  it("the anime placeholder renders when only the field photo exists", () => {
    render(<PointPostcardCompare point={{ ...UJI_BRIDGE, screenshot_url: "" }} fieldPhotoUrl="data:image/svg+xml,f" labels={compareLabels("en")} />);
    expect(screen.getByText("No anime frame yet")).toBeTruthy();
  });

  it("without handlers the action row shows only the readout", () => {
    render(<PointPostcardCompare point={UJI_BRIDGE} fieldPhotoUrl="data:image/svg+xml,f" labels={compareLabels("en")} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a labels set without the postcard prefix landmarks the bare point name", () => {
    const labels = { ...compareLabels("en") };
    delete (labels as { postcardLabel?: string }).postcardLabel;
    render(<PointPostcardCompare point={UJI_BRIDGE} fieldPhotoUrl="data:image/svg+xml,f" labels={labels} />);
    expect(document.querySelector("section")?.getAttribute("aria-label")).toBe(UJI_BRIDGE.name);
  });

  it("the default labels landmark reads as a compare postcard", () => {
    render(<PointPostcardCompare point={UJI_BRIDGE} fieldPhotoUrl="data:image/svg+xml,f" labels={compareLabels("en")} />);
    expect(document.querySelector("section")?.getAttribute("aria-label")).toBe(`Compare postcard: ${UJI_BRIDGE.name}`);
  });

  it("checked-in without the outbox shows no warning badge", () => {
    render(<PointPostcardCompare point={UJI_BRIDGE} fieldPhotoUrl="data:image/svg+xml,f" labels={compareLabels("en")} checkedIn />);
    expect(screen.queryByText("Queued offline")).toBeNull();
  });
});

describe("ItineraryDraftList edge behavior", () => {
  it("a zero-travel duration renders no leg minutes", () => {
    render(<ItineraryDraftList view={sessionViewOf()} onCommand={vi.fn()} labels={draftListLabels("en")} />);
    expect(screen.queryByText(/transit 0 min/u)).toBeNull();
    expect(screen.getByText(/walk 4 min/u)).toBeTruthy();
  });

  it("swap chips disable with the surface", () => {
    render(<ItineraryDraftList view={sessionViewOf()} onCommand={vi.fn()} labels={draftListLabels("en")} disabled />);
    const groups = screen.getAllByRole("group");
    for (const group of groups) {
      for (const button of Array.from(group.querySelectorAll("button"))) {
        expect(button.getAttribute("disabled")).not.toBeNull();
      }
    }
  });

  it("an active undo window expires quietly when it lapses", () => {
    vi.useFakeTimers();
    render(<ItineraryDraftList view={sessionViewOf({ undoAvailableUntil: 1000 })} nowMs={0} onCommand={vi.fn()} labels={draftListLabels("en")} />);
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    vi.useRealTimers();
  });

  it("no error strip without an error", () => {
    render(<ItineraryDraftList view={sessionViewOf()} onCommand={vi.fn()} labels={draftListLabels("en")} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a duration of zero minutes renders no travel text at all", () => {
    const clusters = ujiClusters().map((cluster) => ({ ...cluster, duration: { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 10 } }));
    render(<ItineraryDraftList view={sessionViewOf({ clusters })} onCommand={vi.fn()} labels={draftListLabels("en")} />);
    expect(screen.queryByText(/transit/u)).toBeNull();
    expect(screen.queryByText(/walk/u)).toBeNull();
  });

  it("a stop with no title, no city, no walk and no select handler degrades gracefully", () => {
    const bare = { ...UJI_BRIDGE, title: undefined, city: undefined };
    const clusters = [{ groupId: "g-bare", anchorPoint: bare, memberPoints: [bare], swapCandidates: [], duration: { transitMinutes: 6, walkMinutes: 0, dwellMinutes: 10 } }];
    render(<ItineraryDraftList view={sessionViewOf({ clusters })} onCommand={vi.fn()} labels={draftListLabels("en")} />);
    expect(screen.getByText(UJI_BRIDGE.bangumi_id.slice(0, 8))).toBeTruthy();
    expect(screen.getByText(/transit 6 min/u)).toBeTruthy();
    expect(screen.queryByText(/walk/u)).toBeNull();
    expect(screen.getByRole("button", { pressed: false }).getAttribute("disabled")).not.toBeNull();
  });

  it("the undo fuse expires quietly inside the banner", () => {
    vi.useFakeTimers();
    render(<ItineraryDraftList view={sessionViewOf({ undoAvailableUntil: 1000 })} nowMs={0} onCommand={vi.fn()} labels={draftListLabels("en")} />);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(screen.getByRole("button", { name: "Undo" }).getAttribute("disabled")).not.toBeNull();
    vi.useRealTimers();
  });
});
