/**
 * @vitest-environment jsdom
 *
 * SUT: 「マイ巡礼」 while its saved-route read is in flight, and the deadline
 * that ends a read which never answers — the placeholder the visitor sees, the
 * point at which it becomes the retryable failure, and the retry's own read.
 */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MyRoutes } from "../../../src/features/my-routes/components/MyRoutes";
import { SAVED_ROUTES_READ_DEADLINE_MS } from "../../../src/features/my-routes/lib/read-deadline";
import { server } from "../../msw/node";
import { expectAbandonedRequests } from "../../msw/in-flight-requests";
import {
  savedRoute,
  usersSavedRoutesAllStagesHandler,
  usersSavedRoutesHeldHandler,
} from "../../msw/users";
import { setLanguages } from "../_i18n";
import { renderHome } from "./_render";

const LOADING = "ルートを読み込んでいます…";
const FAILED = "ルートを読み込めませんでした。";
const RETRY = "もう一度試す";

/** The deadline plus the beat TanStack Query takes to publish the failure the
 * deadline caused: the rejection lands on the tick, the notify a tick later. */
const PAST_DEADLINE_MS = SAVED_ROUTES_READ_DEADLINE_MS + 100;

beforeEach(() => {
  setLanguages(["ja-JP"]);
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function advance(ms: number): Promise<void> {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe("MyRoutes while the read is in flight", () => {
  it("paints route-shaped placeholders and says so once, to screen readers", async () => {
    const read = usersSavedRoutesHeldHandler();
    server.use(read.handler);
    renderHome(<MyRoutes />);
    await act(async () => { await Promise.resolve(); });
    const status = screen.getByRole("status");
    expect(status.textContent).toBe(LOADING);
    expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(1);
    expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0);
    /* The read is never answered: it is in flight across the boundary by
     * design, deterministically, instead of racing its released answer
     * against the drain. */
    expectAbandonedRequests(1);
  });

  it("keeps the placeholders, not the retry, until the deadline passes", async () => {
    const read = usersSavedRoutesHeldHandler();
    server.use(read.handler);
    renderHome(<MyRoutes />);
    await advance(SAVED_ROUTES_READ_DEADLINE_MS - 1);
    expect(screen.getByRole("status").textContent).toBe(LOADING);
    expect(screen.queryByRole("button", { name: RETRY })).toBeNull();
    expectAbandonedRequests(1);
  });

  it("ends a read that outlasts the deadline on the retry it offers", async () => {
    const read = usersSavedRoutesHeldHandler();
    server.use(read.handler);
    renderHome(<MyRoutes />);
    await advance(PAST_DEADLINE_MS);
    expect(screen.getByRole("alert").textContent).toContain(FAILED);
    expect(screen.getByRole("button", { name: RETRY })).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    // The read the deadline gave up on is still the case's declared pending
    // request: what proves the request was CANCELLED is the hook-layer case in
    // `use-my-routes-cancellation.test.tsx`, not this declaration.
    expectAbandonedRequests(1);
  });

  it("reads the list again when the retry is pressed after the deadline", async () => {
    const read = usersSavedRoutesHeldHandler();
    server.use(read.handler);
    renderHome(<MyRoutes />);
    await advance(PAST_DEADLINE_MS);
    server.use(usersSavedRoutesAllStagesHandler);
    fireEvent.click(screen.getByRole("button", { name: RETRY }));
    await advance(0);
    expect(screen.getByText(savedRoute.title)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expectAbandonedRequests(1);
  });
});

/** What the placeholder's motion is made of: the `Skeleton` blocks, and nothing
 * else. A separate block from the read-state cases above because it is a
 * different SUT — the shape of the placeholder, not where the read has got to. */
describe("the placeholder's motion", () => {
  it("pulses from its blocks alone, never from the card frame holding them", async () => {
    const read = usersSavedRoutesHeldHandler();
    server.use(read.handler);
    renderHome(<MyRoutes />);
    await act(async () => { await Promise.resolve(); });
    const pulsing = [...screen.getByRole("status").querySelectorAll("[class*='animate-pulse']")];
    expect(pulsing.length).toBeGreaterThan(0);
    expect(pulsing.filter((element) => element.getAttribute("data-slot") !== "skeleton")).toEqual([]);
    expectAbandonedRequests(1);
  });
});
