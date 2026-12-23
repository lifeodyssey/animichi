/**
 * @vitest-environment jsdom
 *
 * SUT: the virtual-rows hook's scroll binding, the timetable page wrapper,
 * and the seo builders' remaining branches (scene images, attribution).
 */
import type { AnimeOverview, AnimeScene } from "@animichi/contract";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SavedRouteTimetablePage } from "../../../src/features/bangumi-directory/SavedRouteTimetablePage";
import { useVirtualRows } from "../../../src/features/bangumi-directory/use-virtual-rows";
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

function HookProbe({ rows }: Readonly<{ rows: number }>) {
  const binding = useVirtualRows(rows);
  return (
    <div>
      <span data-testid="virtualized">{String(binding.virtualized)}</span>
      <span data-testid="window-end">{String(binding.window.endIndex)}</span>
      <div ref={binding.containerRef} data-testid="scroller" onScroll={binding.onScroll} />
    </div>
  );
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

describe("useVirtualRows — the scroll binding", () => {
  it("lists beyond the threshold virtualize; short lists do not", () => {
    render(<HookProbe rows={40} />);
    expect(screen.getByTestId("virtualized").textContent).toBe("true");
    cleanup();
    render(<HookProbe rows={20} />);
    expect(screen.getByTestId("virtualized").textContent).toBe("false");
  });

  it("a host that never binds the ref renders at the initial window — the guard is a real runtime branch", () => {
    function UnboundProbe() {
      const binding = useVirtualRows(200);
      return <span data-testid="unbound-end">{String(binding.window.endIndex)}</span>;
    }
    render(<UnboundProbe />);
    expect(Number(screen.getByTestId("unbound-end").textContent)).toBeGreaterThan(0);
  });

  it("the mount measurement feeds the window before the first scroll", () => {
    // jsdom elements report zero height; define it on the prototype BEFORE
    // render so the measurement effect is the only way the window can know it.
    Object.defineProperty(HTMLDivElement.prototype, "clientHeight", { value: 560, configurable: true });
    try {
      render(<HookProbe rows={200} />);
      // 560px viewport = 10 rows at 56px, plus 4 overscan rows: end 14, not the
      // unmeasured overscan-only 4 the window would report without measuring.
      expect(Number(screen.getByTestId("window-end").textContent)).toBe(14);
    } finally {
      delete (HTMLDivElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });

  it("a scroll event re-derives the window from the new position", async () => {
    render(<HookProbe rows={200} />);
    const scroller = screen.getByTestId("scroller");
    Object.defineProperty(scroller, "scrollTop", { value: 56 * 50, configurable: true });
    Object.defineProperty(scroller, "clientHeight", { value: 560, configurable: true });
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.scroll(scroller);
    await waitFor(() => {
      const end = Number(screen.getByTestId("window-end").textContent);
      expect(end).toBeGreaterThan(50);
    });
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
