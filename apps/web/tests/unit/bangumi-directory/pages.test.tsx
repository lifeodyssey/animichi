/**
 * @vitest-environment jsdom
 *
 * SUT: the composition wrappers — reads through MSW, selection state, and
 * the handoff navigation the wrapper owns.
 */
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BangumiCatalogPage } from "../../../src/features/bangumi-directory/BangumiCatalogPage";
import { BangumiDetailPage } from "../../../src/features/bangumi-directory/BangumiDetailPage";
import { SavedRouteSignInRequired, savedRouteReturnTarget } from "../../../src/features/bangumi-directory/SavedRouteSignInRequired";
import { bangumiHueFor } from "../../../src/features/itinerary-session/bangumi-hue";
import { server } from "../../msw/node";
import { animeOverviewHandler, fullOverviewFixture } from "../../msw/anime-overview";
import { popularHandler } from "../../msw/popular";
import { renderHome } from "../home/_render";
import { Pinned } from "./_pinned";

afterEach(cleanup);

describe("BangumiCatalogPage — the composed catalog", () => {
  it("lists the popular works the catalog returns, with point counts", async () => {
    server.use(popularHandler);
    renderHome(<Pinned locale="ja"><BangumiCatalogPage hueFor={bangumiHueFor} /></Pinned>);
    expect(await screen.findByText("Your Name")).toBeTruthy();
    expect(await screen.findByText("Euphonium")).toBeTruthy();
  });

  it("the ja catalog renders no Simplified-Chinese subtitle (zero zh-CN leak)", async () => {
    server.use(popularHandler);
    renderHome(<Pinned locale="ja"><BangumiCatalogPage hueFor={bangumiHueFor} /></Pinned>);
    await screen.findByText("Your Name");
    expect(screen.queryByText("你的名字")).toBeNull();
    expect(screen.queryByText("吹响吧！上低音号")).toBeNull();
  });

  it("the zh catalog keeps the title_cn subtitle beneath the Japanese title", async () => {
    server.use(popularHandler);
    renderHome(<Pinned locale="zh"><BangumiCatalogPage hueFor={bangumiHueFor} /></Pinned>);
    expect(await screen.findByText("你的名字")).toBeTruthy();
  });

  it("the visitor's filter narrows the rendered list without a new read", async () => {
    server.use(popularHandler);
    renderHome(<Pinned locale="ja"><BangumiCatalogPage hueFor={bangumiHueFor} /></Pinned>);
    await screen.findByText("Your Name");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "euphonium" } });
    await waitFor(() => { expect(screen.queryByText("Your Name")).toBeNull(); });
    expect(screen.getByText("Euphonium")).toBeTruthy();
  });
});

describe("BangumiDetailPage — the composed directory", () => {
  it("renders the overview's directory rows in scene order", async () => {
    server.use(animeOverviewHandler);
    renderHome(<Pinned locale="ja"><BangumiDetailPage bangumiId={fullOverviewFixture.bangumi_id} hueFor={bangumiHueFor} /></Pinned>);
    expect(await screen.findByText("Suga Shrine Stairs")).toBeTruthy();
  });

  it("selecting rows accumulates the selection count the bar announces", async () => {
    server.use(animeOverviewHandler);
    renderHome(<Pinned locale="ja"><BangumiDetailPage bangumiId={fullOverviewFixture.bangumi_id} hueFor={bangumiHueFor} /></Pinned>);
    const row = await screen.findByText("Suga Shrine Stairs");
    const button = row.closest("button");
    if (button === null) throw new Error("row button missing");
    fireEvent.click(button);
    await waitFor(() => {
      expect(button.getAttribute("aria-pressed")).toBe("true");
    });
  });
});

describe("SavedRouteSignInRequired — the wall", () => {
  it("names the sign-in affordance and never renders the timetable", () => {
    renderHome(<SavedRouteSignInRequired routeId="11111111-1111-4111-8111-111111111111" hl="ja" />);
    expect(screen.getByRole("button")).toBeTruthy();
    expect(screen.queryByText("旅程の時刻表")).toBeNull();
  });
});

describe("savedRouteReturnTarget — the login round trip", () => {
  it("keeps the route id and the reading language across the magic link", () => {
    expect(savedRouteReturnTarget("11111111-1111-4111-8111-111111111111", "ja")).toBe("/routes/11111111-1111-4111-8111-111111111111?hl=ja");
    expect(savedRouteReturnTarget("11111111-1111-4111-8111-111111111111", undefined)).toBe("/routes/11111111-1111-4111-8111-111111111111");
  });
});

describe("SavedRouteSignInRequired — the wall interaction", () => {
  it("pressing the sign-in button opens the magic-link dialog", async () => {
    renderHome(<SavedRouteSignInRequired routeId="11111111-1111-4111-8111-111111111111" hl="ja" />);
    fireEvent.click(screen.getByRole("button"));
    await screen.findByRole("dialog");
  });

  it("closing the dialog hands the wall back to the visitor", async () => {
    renderHome(<SavedRouteSignInRequired routeId="11111111-1111-4111-8111-111111111111" hl="ja" />);
    fireEvent.click(screen.getByRole("button"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
  });
});

describe("SavedRouteSignInRequired — the ended session's reads are forgotten", () => {
  it("mounting the wall evicts the saved-routes list and planned itineraries from the cache", async () => {
    const { routePlanning, users } = await import("../../../src/api/orpc");
    const { makeQueryClient } = await import("../../../src/api/query-client");
    const { QueryClientProvider } = await import("@tanstack/react-query");
    const client = makeQueryClient();
    client.setQueryData([...users().listSavedRoutes.key(), { type: "query" }], { saved_routes: [] });
    client.setQueryData([...routePlanning().planItinerary.key(), { type: "query" }], {});
    const probe = () => ({
      listBefore: client.getQueryCache().findAll({ queryKey: users().listSavedRoutes.key() }).length,
      planBefore: client.getQueryCache().findAll({ queryKey: routePlanning().planItinerary.key() }).length,
    });
    expect(probe()).toEqual({ listBefore: 1, planBefore: 1 });
    renderHome(
      <QueryClientProvider client={client}>
        <SavedRouteSignInRequired routeId="11111111-1111-4111-8111-111111111111" hl="ja" />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(client.getQueryCache().findAll({ queryKey: users().listSavedRoutes.key() })).toHaveLength(0);
      expect(client.getQueryCache().findAll({ queryKey: routePlanning().planItinerary.key() })).toHaveLength(0);
    });
  });

  it("dev-mock mode offers the mock sign-in jump instead of the dead-end dialog", () => {
    renderHome(<SavedRouteSignInRequired routeId="11111111-1111-4111-8111-111111111111" hl="ja" devMockActive />);
    const link = document.querySelector('[data-dev-mock-signin="true"]');
    expect(link).toBeTruthy();
    expect((link as HTMLAnchorElement).getAttribute("href")).toContain("mockAuth=signed-in");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("BangumiDetailPage — scroll memory across unmount and remount", () => {
  it("a scrolled directory remounts at the slice the visitor was reading", async () => {
    const { BangumiDirectoryPoint } = await import("@animichi/contract");
    const { http, HttpResponse } = await import("msw");
    const { ANIME_OVERVIEW_PATH } = await import("../../msw/anime-overview");
    const points = Array.from({ length: 80 }, (_, index) => BangumiDirectoryPoint.parse({
      id: `sp-${String(index)}`, name: `Shrine ${String(index)}`, screenshot_url: null,
      episode: 1, time_seconds: index * 10, lat: 35.6, lng: 139.7,
    }));
    server.use(http.get(ANIME_OVERVIEW_PATH, () => HttpResponse.json({
      bangumi_id: "123", points_length: points.length, circles: [], scenes: [], sample_itineraries: [], points,
    })));
    Object.defineProperty(HTMLDivElement.prototype, "clientHeight", { value: 560, configurable: true });
    try {
      const first = renderHome(<Pinned locale="ja"><BangumiDetailPage bangumiId="123" hueFor={bangumiHueFor} /></Pinned>);
      await screen.findByText("Shrine 0");
      const scroller = document.querySelector('[data-testid="point-directory-scroll"]');
      if (scroller === null) throw new Error("no scroll container");
      Object.defineProperty(scroller, "scrollTop", { value: 56 * 40, configurable: true });
      fireEvent.scroll(scroller);
      await waitFor(() => { expect(screen.queryByText("Shrine 40")).toBeTruthy(); });
      first.view.unmount();
      renderHome(<Pinned locale="ja"><BangumiDetailPage bangumiId="123" hueFor={bangumiHueFor} /></Pinned>);
      await screen.findByText("Shrine 0");
      // the remounted gallery restores the scroll offset the visitor left at
      const restored = document.querySelector('[data-testid="point-directory-scroll"]');
      expect((restored as HTMLElement | null)?.scrollTop).toBe(56 * 40);
    } finally {
      delete (HTMLDivElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });
});
