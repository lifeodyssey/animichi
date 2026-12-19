/**
 * @vitest-environment jsdom
 */
import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import { PopularRanking } from "../../../src/components/home/PopularRanking";
import { server } from "../../msw/node";
import { POPULAR_URL, popularEmptyHandler, popularErrorHandler, popularHandler } from "../../msw/popular";
import { setLanguages } from "../_i18n";
import { renderHome } from "./_render";

beforeEach(() => { setLanguages(["ja-JP"]); });

describe("PopularRanking", () => {
  it("shows a loading status with skeleton rows before the ranking resolves", () => {
    server.use(popularHandler);
    renderHome(<PopularRanking />);
    const status = screen.getByRole("status");
    expect(status).toBeTruthy();
    expect(status.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it("renders ranked titles linking to their anime pages", async () => {
    server.use(popularHandler);
    renderHome(<PopularRanking />);
    const link = await screen.findByRole("link", { name: /Your Name/ });
    expect(link.getAttribute("href")).toBe("/anime/1");
  });

  it("shows the empty state when the catalog has no popular titles", async () => {
    server.use(popularEmptyHandler);
    renderHome(<PopularRanking />);
    expect(await screen.findByText("まだ人気の作品がありません")).toBeTruthy();
  });

  it("degrades to the empty state when the endpoint fails", async () => {
    server.use(popularErrorHandler);
    renderHome(<PopularRanking />);
    expect(await screen.findByText("まだ人気の作品がありません")).toBeTruthy();
  });

  it("shows the Chinese title for zh readers when available", async () => {
    setLanguages(["zh-CN"]);
    server.use(popularHandler);
    renderHome(<PopularRanking />);
    expect(await screen.findByText("你的名字")).toBeTruthy();
  });

  it("renders numbered badges for top-3 and subsequent ranked titles with fallback title", async () => {
    setLanguages(["zh-CN"]);
    server.use(
      http.get(POPULAR_URL, () => HttpResponse.json({
        bangumi: [
          { bangumi_id: "1", title: "Alpha", title_cn: null, cover_url: null, city: null, points_count: 10, rating: null },
          { bangumi_id: "2", title: "Beta", title_cn: null, cover_url: null, city: null, points_count: 8, rating: null },
          { bangumi_id: "3", title: "Gamma", title_cn: null, cover_url: null, city: null, points_count: 6, rating: null },
          { bangumi_id: "4", title: "Delta", title_cn: null, cover_url: null, city: null, points_count: 4, rating: null },
        ],
      })),
    );
    renderHome(<PopularRanking />);
    expect(await screen.findByRole("link", { name: /Delta/ })).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
  });
});
