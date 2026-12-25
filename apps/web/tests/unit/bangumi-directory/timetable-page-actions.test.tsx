/**
 * @vitest-environment jsdom
 *
 * SUT: `SavedRouteTimetablePage`'s host actions — the 9:16 share export
 * lifecycle (idle → exported, and back to idle on failure) and the offline
 * field-walk outbox read that stamps visited stops on the timetable.
 */

import { cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SavedRouteTimetablePage } from "../../../src/features/bangumi-directory/SavedRouteTimetablePage";
import { directoryCopyFor } from "../../../src/features/bangumi-directory";
import { server } from "../../msw/node";
import { usersSavedRoutesAllStagesHandler, savedRoute } from "../../msw/users";
import { routePlanningItineraryHandler } from "../../msw/route-planning-itinerary";
import { createFakeIdbFactory } from "../platform/_fake-idb";
import { renderHome } from "../home/_render";
import { Pinned } from "./_pinned";

const share = vi.hoisted(() => ({
  exportCard: vi.fn<() => Promise<Blob>>(() => Promise.resolve(new Blob(["card"], { type: "image/png" }))),
  shareCard: vi.fn<() => Promise<void>>(() => Promise.resolve()),
}));

vi.mock("../../../src/platform/share/browser", () => ({
  createBrowserShareExportAdapter: () => ({ exportCard: share.exportCard, shareCard: share.shareCard }),
}));

const copy = directoryCopyFor("ja");

function renderPage() {
  renderHome(<Pinned locale="ja"><SavedRouteTimetablePage routeId={savedRoute.id} /></Pinned>);
}

beforeEach(() => {
  server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryHandler);
  share.exportCard.mockClear();
  share.shareCard.mockClear();
  share.exportCard.mockResolvedValue(new Blob(["card"], { type: "image/png" }));
  share.shareCard.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SavedRouteTimetablePage — 9:16 share export", () => {
  it("exports and shares the card, then reports the exported label", async () => {
    renderPage();
    const openButton = (await screen.findAllByRole("button", { name: copy.exportShareLabel }))[0];
    if (openButton === undefined) throw new Error("share card button missing");
    await userEvent.click(openButton);
    const exportButton = await screen.findByRole("button", { name: copy.exportShortLabel });
    await userEvent.click(exportButton);
    await waitFor(() => { expect(screen.getAllByText(copy.exportedShareLabel).length).toBeGreaterThan(0); });
    expect(share.exportCard).toHaveBeenCalledWith({ draftId: savedRoute.id, title: savedRoute.title, sanitizedPhotoBlob: undefined });
    expect(share.shareCard).toHaveBeenCalledWith(expect.any(Blob), savedRoute.title);
  });

  it("returns to the idle label when the export fails", async () => {
    share.exportCard.mockRejectedValueOnce(new Error("canvas unavailable"));
    renderPage();
    const openButton = (await screen.findAllByRole("button", { name: copy.exportShareLabel }))[0];
    if (openButton === undefined) throw new Error("share card button missing");
    await userEvent.click(openButton);
    const exportButton = await screen.findByRole("button", { name: copy.exportShortLabel });
    await userEvent.click(exportButton);
    await waitFor(() => { expect(screen.queryByText(copy.exportingShareLabel)).toBeNull(); });
    expect(screen.queryByText(copy.exportedShareLabel)).toBeNull();
    expect(share.shareCard).not.toHaveBeenCalled();
  });
});

describe("SavedRouteTimetablePage — visited outbox stamps", () => {
  it("marks only this route's checked-in stop as visited", async () => {
    vi.stubGlobal("indexedDB", createFakeIdbFactory({
      initialOutbox: [
        { entryId: "e1", pointId: "p1", routeId: savedRoute.id, checkedInAt: "2026-12-20T01:00:00.000Z" },
        { entryId: "e2", pointId: "p2", routeId: "another-route", checkedInAt: "2026-12-20T02:00:00.000Z" },
      ],
    }));
    renderPage();
    const visited = await screen.findAllByText(copy.statusVisited);
    const rows = new Set(visited.map((node) => node.closest("li")));
    expect(rows.size).toBe(1);
    expect(visited[0]?.closest("li")?.textContent ?? "").toContain("Suga Shrine");
    const items = screen.getAllByRole("listitem");
    expect(items[0]?.textContent ?? "").toContain(copy.statusVisited);
    expect(items[1]?.textContent ?? "").toContain(copy.statusNext);
  });
});
