/**
 * @vitest-environment jsdom
 *
 * SUT: the landing decision `OwnedRoutesHome` holds for a visit — the home list
 * a phone is shown, and that it keeps it. The first answer decides the arrival:
 * a failed read or a list stays, an empty list hands the arrival to chat (owner
 * 2026-12-04). After that decision the retry reads a list the visitor is already
 * on, so it refreshes in place: the splash stays released and an empty answer
 * stays on `/` with the empty state, instead of covering the page again or
 * handing off.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "../../../src/lib/auth/session";
import { SAVED_ROUTES_READ_DEADLINE_MS } from "../../../src/features/my-routes/lib/read-deadline";
import {
  SPLASH_MOBILE_HANDOFF_ATTRIBUTE,
  SPLASH_RELEASE_ATTRIBUTE,
} from "../../../src/features/splash/splash-release";
import { server } from "../../msw/node";
import { expectAbandonedRequests } from "../../msw/in-flight-requests";
import { popularEmptyHandler } from "../../msw/popular";
import { usersSavedRoutesEmptyHandler, usersSavedRoutesHeldHandler } from "../../msw/users";
import { setLanguages } from "../_i18n";
import { renderHome } from "./_render";

const LOADING = "ルートを読み込んでいます…";
const FAILED = "ルートを読み込めませんでした。";
const RETRY = "もう一度試す";
const EMPTY = "まだルートがありません。新しい巡礼から始めましょう。";
const CHAT_TARGET = { to: "/chat", replace: true };

/** The deadline plus the beat TanStack Query takes to publish the failure it
 * caused: the rejection lands on the tick, the notify a tick later. */
const PAST_DEADLINE_MS = SAVED_ROUTES_READ_DEADLINE_MS + 100;

let mockStatus: AuthStatus = "authenticated";
const navigate = vi.fn();
vi.mock("../../../src/lib/auth/session", () => ({ useAuthStatus: () => mockStatus }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

const { HomeView } = await import("../../../src/routes/index");

const splashReleased = (): boolean =>
  document.documentElement.hasAttribute(SPLASH_RELEASE_ATTRIBUTE);

/** 「マイ巡礼」 by its accessible name: that block is the case's region, and the
 * ranking beside it is not part of what any case here reads. */
const routesRegion = (): HTMLElement => screen.getByRole("region", { name: "マイ巡礼" });

/** A phone is the pre-paint mark, never a viewport read: that is the mark the
 * hand-off and the splash hold both read. */
beforeEach(() => {
  setLanguages(["ja-JP"]);
  mockStatus = "authenticated";
  navigate.mockClear();
  document.documentElement.setAttribute(SPLASH_MOBILE_HANDOFF_ATTRIBUTE, "");
  server.use(popularEmptyHandler);
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(SPLASH_RELEASE_ATTRIBUTE);
  document.documentElement.removeAttribute(SPLASH_MOBILE_HANDOFF_ATTRIBUTE);
});

describe("the first arrival with no route", () => {
  it("hands it to chat, as the arrival rule always has", () => {
    server.use(usersSavedRoutesEmptyHandler);
    renderHome(<HomeView />);
    return waitFor(() => { expect(navigate).toHaveBeenCalledWith(CHAT_TARGET); });
  });
});

/** The deadline is the event that ends the first read, so its tick is what a
 * case advances; the retry's read is read again on the same clock. */
describe("OwnedRoutesHome on a phone once the deadline released the splash", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  async function advance(ms: number): Promise<void> {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  }

  /** A phone that waited the deadline out and is looking at the retry. */
  async function reachRetryAfterDeadline(): Promise<void> {
    renderHome(<HomeView />);
    await advance(PAST_DEADLINE_MS);
    expect(within(routesRegion()).getByRole("alert").textContent).toContain(FAILED);
    expect(splashReleased()).toBe(true);
  }

  it("keeps the splash released while the retry reads, and shows the placeholders", async () => {
    // Both reads hang: the deadline ends the first, the retry is still in
    // flight when the case asserts.
    const read = usersSavedRoutesHeldHandler();
    server.use(read.handler);
    expectAbandonedRequests(2);
    await reachRetryAfterDeadline();
    fireEvent.click(within(routesRegion()).getByRole("button", { name: RETRY }));
    await advance(0);
    const status = within(routesRegion()).getByRole("status");
    expect(status.textContent).toBe(LOADING);
    expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(1);
    expect(within(routesRegion()).queryByRole("alert")).toBeNull();
    expect(splashReleased()).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
  });

  it("lands an empty answer on / with the empty state, not in chat", async () => {
    const read = usersSavedRoutesHeldHandler();
    server.use(read.handler);
    // Only the first read stays unanswered: the retry is answered below.
    expectAbandonedRequests(1);
    await reachRetryAfterDeadline();
    server.use(usersSavedRoutesEmptyHandler);
    fireEvent.click(within(routesRegion()).getByRole("button", { name: RETRY }));
    await advance(0);
    expect(within(routesRegion()).getByText(EMPTY)).toBeTruthy();
    expect(within(routesRegion()).getByRole("link", { name: /新しい巡礼/u })).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(splashReleased()).toBe(true);
  });
});
