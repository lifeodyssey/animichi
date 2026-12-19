/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MountBasemapOptions } from "../../../src/features/bubble-map/bubble-map-controller";
import { ClusterBubbleMap, StaticSpotMap } from "../../../src/features/chat/components/SearchMap";
import { chatDictFor } from "../../../src/features/chat/i18n";
import type { LocatedSpot } from "../../../src/features/chat/lib/spot-clusters";
import { LOCALES } from "../../../src/i18n/locales";
import { attachReady } from "./basemap-fixture";

afterEach(cleanup);

const SPOTS: readonly LocatedSpot[] = [
  { id: "a", name: "宇治橋", coord: { lat: 34.893, lng: 135.807 } },
  { id: "b", name: "宇治神社", coord: { lat: 34.892, lng: 135.811 } },
];

describe("SearchMap accessibility", () => {
  it("places StaticSpotMap role=img on the pin overlay sibling and leaves the basemap container exposed", () => {
    const dict = chatDictFor("ja");
    render(<StaticSpotMap spots={SPOTS} dict={dict} attach={attachReady} maxPins={50} />);
    const gl = document.querySelector(".chat-search-map__gl");
    const img = screen.getByRole("img", { name: dict.search.mapLabel });
    expect(gl).not.toBeNull();
    expect(gl?.closest("[aria-hidden='true'], [aria-hidden=''], [role='img']")).toBeNull();
    expect(img.contains(gl)).toBe(false);
    expect(img.querySelectorAll(".chat-map-pin")).toHaveLength(2);
  });

  it("keeps ClusterBubbleMap role=group on the outer container with no aria-hidden on the basemap", () => {
    const dict = chatDictFor("ja");
    const clusters = [{ spots: SPOTS, center: { lat: 34.8925, lng: 135.809 } }];
    render(<ClusterBubbleMap clusters={clusters} dict={dict} attach={attachReady} onSelect={vi.fn()} refocusIndex={null} />);
    const gl = document.querySelector(".chat-search-map__gl");
    const group = screen.getByRole("group", { name: dict.search.mapLabel });
    expect(gl).not.toBeNull();
    expect(gl?.closest("[aria-hidden='true'], [aria-hidden='']")).toBeNull();
    expect(group.contains(gl)).toBe(true);
    expect(group.querySelectorAll("button.chat-map-bubble")).toHaveLength(1);
  });

  it.each(LOCALES)("passes localized creditsLabel for %s on StaticSpotMap and ClusterBubbleMap", (locale) => {
    const dict = chatDictFor(locale);
    const credits: (string | undefined)[] = [];
    const attach = vi.fn((options: MountBasemapOptions) => { credits.push(options.creditsLabel); return () => undefined; });
    render(<StaticSpotMap spots={SPOTS} dict={dict} attach={attach} maxPins={50} />);
    render(<ClusterBubbleMap clusters={[{ spots: SPOTS, center: { lat: 34.8925, lng: 135.809 } }]} dict={dict} attach={attach} onSelect={vi.fn()} refocusIndex={null} />);
    expect(credits).toEqual([dict.route.mapCredits, dict.route.mapCredits]);
  });
});
