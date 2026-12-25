/**
 * @vitest-environment jsdom
 *
 * SUT: `SavedRouteLibraryView` (`src/features/account/SavedRouteLibraryView`)
 * — the five states across the pure-props seam, the row facts (full Bangumi
 * badges, tabular stop counts, separate transit/walk minutes, updated date),
 * and the real link targets. Rows are fixtures; the router is the app's
 * shared in-memory test router, never a mock.
 */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SavedRouteLibraryView } from "../../../src/features/account/SavedRouteLibraryView";
import type { LibraryState } from "../../../src/features/account/SavedRouteLibraryView";
import type { SavedRouteRow } from "../../../src/features/account/lib/saved-route-rows";
import { copyRecord } from "../../../src/features/account/copy";
import { AppRouterContext } from "../_router";

const copy = copyRecord("ja");

afterEach(cleanup);

const ROW: SavedRouteRow = {
  id: "3f8f5c7a-9b1e-4c2d-8a6f-0e1d2c3b4a59",
  title: "宇治の巡礼",
  status: "saved",
  bangumiBadges: [{ name: "響け！ユーフォニアム", hue: 214 }],
  stopCount: 6,
  transitMinutes: 38,
  walkMinutes: 74,
  updatedAt: "2026-12-15T09:24:00Z",
};

function renderLibrary(state: LibraryState, flags?: { walkEnabled?: boolean; resumeDraftEnabled?: boolean }) {
  return render(<AppRouterContext><SavedRouteLibraryView state={state} copy={copy} locale="ja" walkEnabled={flags?.walkEnabled} resumeDraftEnabled={flags?.resumeDraftEnabled} /></AppRouterContext>);
}

describe("SavedRouteLibraryView states", () => {
  it("loading renders the status skeleton", () => {
    renderLibrary({ kind: "loading" });
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("error renders the alert and reports retry", async () => {
    const onRetry = vi.fn();
    renderLibrary({ kind: "error", onRetry });
    expect(screen.getByRole("alert")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: copy.retryLabel }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("error without a retry callback renders no retry control", () => {
    renderLibrary({ kind: "error" });
    expect(screen.queryByRole("button", { name: copy.retryLabel })).toBeNull();
  });

  it("empty renders the empty notice", () => {
    renderLibrary({ kind: "ready", rows: [] });
    expect(screen.getByText(copy.libraryEmptyTitle)).toBeTruthy();
  });

  it("signed-out renders the prompt and reports sign-in", async () => {
    const onSignIn = vi.fn();
    renderLibrary({ kind: "signedOut", onSignIn });
    expect(screen.getByText(copy.signedOutTitle)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: copy.signInLabel }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });

  it("signed-out without a callback renders no sign-in control", () => {
    renderLibrary({ kind: "signedOut" });
    expect(screen.queryByRole("button", { name: copy.signInLabel })).toBeNull();
  });
});

describe("SavedRouteLibraryView landmarks and destinations", () => {
  it("renders no main landmark of its own — the shell owns the sole main", () => {
    /* Landmark hygiene: nested `<main>` regions are an a11y violation; the
     * stage shell owns the one main and the library is a labelled section. */
    const { container } = renderLibrary({ kind: "ready", rows: [ROW] });
    expect(container.querySelectorAll("main").length).toBe(0);
    const section = container.querySelector("section[aria-labelledby]");
    expect(section).not.toBeNull();
    const heading = screen.getByRole("heading", { name: copy.routesTitle });
    expect(section?.getAttribute("aria-labelledby")).toBe(heading.id);
  });

  it("the empty state points at the live /chat pilgrimage entry", () => {
    renderLibrary({ kind: "ready", rows: [] });
    const cta = screen.getByRole("link", { name: copy.beginPilgrimage });
    expect(cta.getAttribute("href")).toBe("/chat");
  });

  it("a draft row resumes through /chat once the draft-resume gate opens", () => {
    const draft = { ...ROW, status: "draft" as const };
    renderLibrary({ kind: "ready", rows: [draft] }, { resumeDraftEnabled: true });
    const resume = screen.getByRole("link", { name: copy.resumeDraft });
    expect(resume.getAttribute("href")).toBe(`/chat?route=${encodeURIComponent(ROW.id)}`);
  });

  it("with the gates closed a draft row presents read-only — timetable, no resume", () => {
    /* Devin r4 thread 3: `/chat?route=` hydration is a sibling task still in
     * flight, so the default build withholds the resume link; what the draft
     * already has is its read-only timetable. */
    const draft = { ...ROW, status: "draft" as const };
    renderLibrary({ kind: "ready", rows: [draft] });
    expect(screen.queryByRole("link", { name: copy.resumeDraft })).toBeNull();
    expect(screen.getByRole("link", { name: copy.openTimetable }).getAttribute("href")).toBe(`/routes/${draft.id}`);
  });

  it("a non-draft row carries no resume link", () => {
    renderLibrary({ kind: "ready", rows: [ROW] });
    expect(screen.queryByRole("link", { name: copy.resumeDraft })).toBeNull();
  });
});

describe("SavedRouteLibraryView row facts", () => {
  it("renders the full untruncated Bangumi name with its hue and lang=ja", () => {
    renderLibrary({ kind: "ready", rows: [ROW] });
    const badge = screen.getByText("響け！ユーフォニアム");
    expect(badge.getAttribute("lang")).toBe("ja");
    expect(badge.closest("span[style]")?.getAttribute("style")).toContain("--bangumi-hue");
  });

  it("renders the tabular stop count and the separate minute split", () => {
    const { container } = renderLibrary({ kind: "ready", rows: [ROW] });
    expect(container.querySelector(".tabular-nums")).not.toBeNull();
    expect(screen.getByText(/6 スポット/u)).toBeTruthy();
    expect(screen.getByText(new RegExp(`${copy.transitLabel} 38`, "u"))).toBeTruthy();
    expect(screen.getByText(new RegExp(`${copy.walkLabel} 74`, "u"))).toBeTruthy();
  });

  it("omits the minute split entirely when the wire carries no leg data", () => {
    renderLibrary({ kind: "ready", rows: [{ ...ROW, transitMinutes: undefined, walkMinutes: undefined }] });
    expect(screen.queryByText(new RegExp(copy.transitLabel, "u"))).toBeNull();
    expect(screen.queryByText(new RegExp(copy.walkLabel, "u"))).toBeNull();
  });

});

describe("SavedRouteLibraryView row durations", () => {
  it("renders only the modes the wire actually carries", () => {
    renderLibrary({ kind: "ready", rows: [{ ...ROW, walkMinutes: undefined }] });
    expect(screen.getByText(new RegExp(copy.transitLabel, "u"))).toBeTruthy();
    expect(screen.queryByText(new RegExp(copy.walkLabel, "u"))).toBeNull();
  });

  it("links the timetable and field mode at the real destinations once the walk gate opens", () => {
    renderLibrary({ kind: "ready", rows: [ROW] }, { walkEnabled: true });
    expect(screen.getByRole("link", { name: copy.openTimetable }).getAttribute("href")).toBe(`/routes/${ROW.id}`);
    expect(screen.getByRole("link", { name: copy.openFieldMode }).getAttribute("href")).toBe(`/walk/${ROW.id}`);
  });

  it("withholds the field-mode anchor by default — /walk/$id is a sibling task in flight", () => {
    /* Devin r4 thread 2: the default build renders no anchor to a route that
     * does not exist; the timetable link stays because `/routes/$routeId` is
     * live. */
    const { container } = renderLibrary({ kind: "ready", rows: [ROW] });
    expect(screen.queryByRole("link", { name: copy.openFieldMode })).toBeNull();
    expect(container.querySelector('a[href^="/walk/"]')).toBeNull();
    expect(screen.getByRole("link", { name: copy.openTimetable })).toBeTruthy();
  });

  it("renders the updated date and the stage badge per status", () => {
    renderLibrary({ kind: "ready", rows: [ROW] });
    expect(screen.getByText(copy.stageSaved)).toBeTruthy();
    expect(screen.getByText(/更新/u)).toBeTruthy();
  });

  it("renders every stage label across the lifecycle", () => {
    const rows = [
      { ...ROW, id: "aa1b2c3d-4e5f-4678-89ab-cdef01234567", status: "draft" as const, title: "draft" },
      { ...ROW, id: "bb2c3d4e-5f6a-4789-9abc-def012345678", status: "completed" as const, title: "completed" },
    ];
    renderLibrary({ kind: "ready", rows });
    expect(screen.getByText(copy.stageDraft)).toBeTruthy();
    expect(screen.getByText(copy.stageCompleted)).toBeTruthy();
  });

  it("an unparseable timestamp renders its raw wire text", () => {
    renderLibrary({ kind: "ready", rows: [{ ...ROW, updatedAt: "not-a-date" }] });
    expect(screen.getByText(/not-a-date/u)).toBeTruthy();
  });
});
