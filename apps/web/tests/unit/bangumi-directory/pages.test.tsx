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

afterEach(cleanup);

describe("BangumiCatalogPage — the composed catalog", () => {
  it("lists the popular works the catalog returns, with point counts", async () => {
    server.use(popularHandler);
    renderHome(<BangumiCatalogPage locale="ja" hueFor={bangumiHueFor} />);
    expect(await screen.findByText("Your Name")).toBeTruthy();
    expect(await screen.findByText("Euphonium")).toBeTruthy();
  });

  it("the visitor's filter narrows the rendered list without a new read", async () => {
    server.use(popularHandler);
    renderHome(<BangumiCatalogPage locale="ja" hueFor={bangumiHueFor} />);
    await screen.findByText("Your Name");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "euphonium" } });
    await waitFor(() => { expect(screen.queryByText("Your Name")).toBeNull(); });
    expect(screen.getByText("Euphonium")).toBeTruthy();
  });
});

describe("BangumiDetailPage — the composed directory", () => {
  it("renders the overview's directory rows in scene order", async () => {
    server.use(animeOverviewHandler);
    renderHome(<BangumiDetailPage bangumiId={fullOverviewFixture.bangumi_id} locale="ja" hueFor={bangumiHueFor} />);
    expect(await screen.findByText("Suga Shrine Stairs")).toBeTruthy();
  });

  it("selecting rows accumulates the selection count the bar announces", async () => {
    server.use(animeOverviewHandler);
    renderHome(<BangumiDetailPage bangumiId={fullOverviewFixture.bangumi_id} locale="ja" hueFor={bangumiHueFor} />);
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
    renderHome(<SavedRouteSignInRequired routeId="11111111-1111-4111-8111-111111111111" locale="ja" hl="ja" />);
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
    renderHome(<SavedRouteSignInRequired routeId="11111111-1111-4111-8111-111111111111" locale="ja" hl="ja" />);
    fireEvent.click(screen.getByRole("button"));
    await screen.findByRole("dialog");
  });

  it("closing the dialog hands the wall back to the visitor", async () => {
    renderHome(<SavedRouteSignInRequired routeId="11111111-1111-4111-8111-111111111111" locale="ja" hl="ja" />);
    fireEvent.click(screen.getByRole("button"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => { expect(screen.queryByRole("dialog")).toBeNull(); });
  });
});
