/**
 * @vitest-environment jsdom
 */
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement } from "react";
import type { ReactNode } from "react";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDEMPOTENCY_KEY_HEADER, type SaveSavedRouteInput } from "@animichi/contract";
import { idempotencyKeyFor, useSavedRoute } from "../../../src/api/hooks/use-saved-route";
import { users } from "../../../src/api/orpc";
import { server } from "../../msw/node";
import { USERS_SAVED_ROUTES_URL } from "../../msw/users";

afterEach(cleanup);

const INPUT: SaveSavedRouteInput = { title: "宇治・3スポットの聖地巡礼", point_ids: ["p1", "p2", "p3"], status: "saved" };

function savedRouteJson() {
  return { id: "r-mut", title: INPUT.title, point_ids: INPUT.point_ids, status: "saved", saved_at: null, updated_at: "" };
}

/** The users service falls over once, then recovers: the in-place retry path. */
function flakySaveHandler(seen: string[]) {
  let calls = 0;
  return http.post(USERS_SAVED_ROUTES_URL, ({ request }) => {
    calls += 1;
    seen.push(request.headers.get(IDEMPOTENCY_KEY_HEADER) ?? "");
    if (calls === 1) return HttpResponse.json({ code: "INTERNAL_SERVER_ERROR", message: "down" }, { status: 500 });
    return HttpResponse.json(savedRouteJson());
  });
}


/** TanStack notifies mutation subscribers through a setTimeout(0) macrotask
 * (notifyManager), so the render-derived status lands one macrotask after the
 * save promise settles; flushing it inside the same act keeps the re-render
 * act-clean and the assertion deterministic. */
async function flushNotify(): Promise<void> {
  await new Promise((resolve) => { setTimeout(resolve, 0); });
}

function providerWrapper(client: QueryClient) {
  return ({ children }: Readonly<{ children: ReactNode }>) =>
    createElement(QueryClientProvider, { client }, children);
}

describe("useMutation lifecycle: failure then user-initiated retry", () => {
  it("a retry of the same payload reuses the exact same Idempotency-Key", async () => {
    const seen: string[] = [];
    server.use(flakySaveHandler(seen));
    const { result } = renderHook(() => useSavedRoute());
    let first: unknown;
    await act(async () => { first = await result.current.save(INPUT); await flushNotify(); });
    expect(first).toBe("retryable");
    expect(result.current.status).toBe("retryable");
    let second: unknown;
    await act(async () => { second = await result.current.save(INPUT); await flushNotify(); });
    expect(second).toBe("saved");
    expect(result.current.status).toBe("saved");
    expect(seen).toHaveLength(2);
    expect(seen[0]).toBe(idempotencyKeyFor(INPUT));
    expect(seen[1]).toBe(seen[0]);
  });

  it("a failed save settles back to a retryable status, never throws to the card", async () => {
    const request = vi.fn().mockRejectedValue({ status: 503 });
    const { result } = renderHook(() => useSavedRoute(request));
    await act(async () => { expect(await result.current.save(INPUT)).toBe("retryable"); await flushNotify(); });
    expect(result.current.status).toBe("retryable");
    request.mockResolvedValueOnce(INPUT);
    await act(async () => { expect(await result.current.save(INPUT)).toBe("saved"); await flushNotify(); });
    expect(result.current.status).toBe("saved");
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe("useMutation lifecycle: the saved-routes cache refreshes after a save", () => {
  it("marks the users.listSavedRoutes query invalidated once the save succeeds", async () => {
    const client = new QueryClient();
    const key = users().listSavedRoutes.key();
    client.setQueryData(key, { saved_routes: [] });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    const { result } = renderHook(() => useSavedRoute(vi.fn().mockResolvedValue(INPUT)), { wrapper: providerWrapper(client) });
    await act(async () => { await result.current.save(INPUT); });
    await waitFor(() => { expect(client.getQueryState(key)?.isInvalidated).toBe(true); });
  });

  it("does not invalidate the list when the save fails", async () => {
    const client = new QueryClient();
    const key = users().listSavedRoutes.key();
    client.setQueryData(key, { saved_routes: [] });
    const { result } = renderHook(() => useSavedRoute(vi.fn().mockRejectedValue(new Error("down"))), { wrapper: providerWrapper(client) });
    await act(async () => { expect(await result.current.save(INPUT)).toBe("retryable"); });
    expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  });
});

describe("useMutation lifecycle: offline saves fail fast", () => {
  it("an offline tap reaches the transport and settles retryable instead of pending", async () => {
    onlineManager.setOnline(false);
    try {
      const request = vi.fn().mockRejectedValue(new Error("offline"));
      const { result } = renderHook(() => useSavedRoute(request));
      await act(async () => {
        expect(await result.current.save(INPUT)).toBe("retryable");
        await flushNotify();
      });
      expect(result.current.status).toBe("retryable");
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe("useMutation lifecycle: unmount safety", () => {
  it("an unmounted card mid-save settles quietly — no React warnings", async () => {
    const errors: unknown[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { errors.push(args); });
    let release = (): void => undefined;
    const request = vi.fn().mockImplementation(() => new Promise((resolve) => { release = () => { resolve(INPUT); }; }));
    const { result, unmount } = renderHook(() => useSavedRoute(request));
    const pending = result.current.save(INPUT);
    await vi.waitFor(() => { expect(request).toHaveBeenCalledTimes(1); });
    unmount();
    release();
    expect(await pending).toBe("saved");
    expect(errors).toEqual([]);
    spy.mockRestore();
  });
});
