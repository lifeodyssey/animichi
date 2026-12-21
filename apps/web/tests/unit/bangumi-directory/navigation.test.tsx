/**
 * @vitest-environment jsdom
 *
 * SUT: the navigation the composition wrappers own — opening a work from the
 * catalog, and the typed multi-select handoff into `/chat`.
 */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BangumiCatalogPage } from "../../../src/features/bangumi-directory/BangumiCatalogPage";
import { BangumiDetailPage } from "../../../src/features/bangumi-directory/BangumiDetailPage";
import { bangumiHueFor } from "../../../src/features/itinerary-session/bangumi-hue";
import { server } from "../../msw/node";
import { animeOverviewHandler, fullOverviewFixture } from "../../msw/anime-overview";
import { popularHandler } from "../../msw/popular";
import { renderHome } from "../home/_render";
import { Pinned } from "./_pinned";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigate,
}));

afterEach(() => {
  cleanup();
  navigate.mockClear();
});

describe("catalog navigation", () => {
  it("opening a work navigates to its directory with the bangumi id", async () => {
    server.use(popularHandler);
    renderHome(<Pinned locale="ja"><BangumiCatalogPage hueFor={bangumiHueFor} /></Pinned>);
    fireEvent.click(await screen.findByText("Your Name"));
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ to: "/anime/$bangumiId", params: { bangumiId: "1" } }));
  });
});

describe("the chat handoff navigation", () => {
  it("starting the itinerary carries the typed bangumiId and comma-joined selection", async () => {
    server.use(animeOverviewHandler);
    renderHome(<Pinned locale="ja"><BangumiDetailPage bangumiId={fullOverviewFixture.bangumi_id} hueFor={bangumiHueFor} /></Pinned>);
    const row = await screen.findByText("Suga Shrine Stairs");
    const button = row.closest("button");
    if (button === null) throw new Error("row button missing");
    fireEvent.click(button);
    fireEvent.click(await screen.findByText("旅程をつくる"));
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({
      to: "/chat",
      search: { bangumiId: fullOverviewFixture.bangumi_id, pointIds: "p4" },
    }));
  });
});
