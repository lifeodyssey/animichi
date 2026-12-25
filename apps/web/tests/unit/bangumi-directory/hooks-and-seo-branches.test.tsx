/**
 * @vitest-environment jsdom
 *
 * SUT: the timetable page wrapper
 * and the seo builders' remaining branches (scene images, attribution).
 */
import type { AnimeOverview, AnimeScene } from "@animichi/contract";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SavedRouteTimetablePage } from "../../../src/features/bangumi-directory/SavedRouteTimetablePage";
import { useRegisterDirectorySw } from "../../../src/features/bangumi-directory/register-sw";
import { buildBangumiJsonLd, bangumiTitle, catalogTitle } from "../../../src/features/bangumi-directory";
import { server } from "../../msw/node";
import { usersSavedRoutesAllStagesHandler, savedRoute } from "../../msw/users";
import { routePlanningItineraryHandler } from "../../msw/route-planning-itinerary";
import { Component, Suspense, type ReactNode } from "react";
import { renderHome } from "../home/_render";
import { Pinned } from "./_pinned";
import { QueryClientProvider } from "@tanstack/react-query";
import { makeQueryClient } from "../../../src/api/query-client";

afterEach(cleanup);

class Boundary extends Component<{ children: ReactNode }, { caught: boolean }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { caught: false };
  }

  static getDerivedStateFromError(): { caught: boolean } {
    return { caught: true };
  }

  render(): ReactNode {
    return this.state.caught ? <span data-testid="caught">error</span> : this.props.children;
  }
}

describe("useRegisterDirectorySw — the hook binding", () => {
  it("mounting the hook registers the worker without throwing in jsdom", () => {
    function Probe() {
      useRegisterDirectorySw();
      return null;
    }
    expect(() => { render(<Probe />); }).not.toThrow();
  });
});

describe("SavedRouteTimetablePage — the composed timetable", () => {
  it("renders the route's stops through the two reads", async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryHandler);
    renderHome(<Pinned locale="ja"><SavedRouteTimetablePage routeId={savedRoute.id} /></Pinned>);
    expect((await screen.findAllByText(savedRoute.title)).length).toBeGreaterThan(0);
  });

  it("renders the live walk CTA whose href is this route's exact /walk/<encodedId> link (FE-T4: /walk/$id is on main)", async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryHandler);
    renderHome(<Pinned locale="ja"><SavedRouteTimetablePage routeId={savedRoute.id} /></Pinned>);
    const cta = await screen.findByRole("link", { name: "現地モードで歩く" });
    expect(cta.getAttribute("href")).toBe(`/walk/${encodeURIComponent(savedRoute.id)}`);
    /* The href must resolve to the live `/walk/$id` route pattern, not a 404
     * surface: the id is a wire-validated UUID, so encoding never escapes it. */
    expect(cta.getAttribute("href")).toMatch(/^\/walk\/[0-9a-f-]{36}$/u);
  });

  it("an unknown route id surfaces the ownership failure through the error boundary, never invented stops", async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryHandler);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <Boundary>
          <Suspense fallback={null}>
            <Pinned locale="ja"><SavedRouteTimetablePage routeId="99999999-9999-4999-8999-999999999999" /></Pinned>
          </Suspense>
        </Boundary>
      </QueryClientProvider>,
    );
    await waitFor(() => { expect(screen.getByTestId("caught")).toBeTruthy(); });
    spy.mockRestore();
  });
});


describe("seo builders — scene images and attribution branches", () => {
  function scene(partial: Partial<AnimeScene>): AnimeScene {
    return { id: "s1", name: "Scene", screenshot_url: "https://cdn.test/s.jpg", shot_count: 1, lat: 1, lng: 1, ...partial };
  }

  function overview(scenes: readonly AnimeScene[]): AnimeOverview {
    return { bangumi_id: "123", circles: [], scenes: [...scenes], sample_itineraries: [], points_length: 0, points: [] };
  }

  it("a scene without a screenshot never emits an image node", () => {
    const nodes = buildBangumiJsonLd(overview([scene({ screenshot_url: null })]), "ja", "https://animichi.example");
    expect(nodes.some((node) => node["@type"] === "ImageObject")).toBe(false);
  });

  it("a scene's own origin credits the image; a missing one falls back to the anitabi attribution", () => {
    const own = buildBangumiJsonLd(overview([scene({ origin: "バンダイ" })]), "ja", "https://animichi.example");
    const image = own.find((node) => node["@type"] === "ImageObject");
    expect(image?.creditText).toBe("バンダイ");
    const fallback = buildBangumiJsonLd(overview([scene({})]), "ja", "https://animichi.example");
    const fallbackImage = fallback.find((node) => node["@type"] === "ImageObject");
    expect(typeof fallbackImage?.creditText).toBe("string");
    expect(fallbackImage?.creditText).not.toBe("バンダイ");
  });

  it("titles differ per locale and never share one keyword set", () => {
    expect(bangumiTitle("ja", "1")).not.toBe(bangumiTitle("en", "1"));
    expect(bangumiTitle("zh", "1")).not.toBe(bangumiTitle("en", "1"));
    expect(catalogTitle("ja")).not.toBe(catalogTitle("en"));
  });
});
