/**
 * @vitest-environment jsdom
 */
import type { Itinerary } from "@animichi/contract";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SavedRoutePlan } from "../../../src/features/chat/components/SavedRoutePlan";
import type { AttachBasemap } from "../../../src/features/chat/components/SearchMap";
import { chatDictFor } from "../../../src/features/chat/i18n";
import { attachFailing, attachReady } from "./basemap-fixture";

/**
 * SUT: `SavedRoutePlan`, a saved route's plan drawn with the chat route card's
 * parts: overview, map, then every stop in walking order.
 */
afterEach(cleanup);

const ja = chatDictFor("ja").route;
const STOP = { dwell_minutes: 20, photo_count: 1 };
const POINT = { bangumi_id: "115908", latitude: 34.89, longitude: 135.81 };
const LEG = { distance_m: 400 };

/** Walked b, a, c: an order neither the ids nor the saved places suggest. */
const ITINERARY: Itinerary = {
  ordered_points: [
    { ...POINT, id: "b", name: "宇治神社", screenshot_url: "/img/b.png", origin: "Google Earth", origin_url: "https://example.test/b" },
    { ...POINT, id: "b2", name: "宇治神社の鳥居", screenshot_url: "/img/b2.png" },
    { ...POINT, id: "a", name: "宇治橋", screenshot_url: "/img/a.png" },
    { ...POINT, id: "c", name: "大吉山", screenshot_url: "" },
  ],
  point_count: 4,
  timed_itinerary: {
    stops: [
      { ...STOP, cluster_id: "b", name: "宇治神社", arrive: "09:00", depart: "09:20", lat: 34.892, lng: 135.811 },
      { ...STOP, cluster_id: "a", name: "宇治橋", arrive: "09:28", depart: "09:48", lat: 34.893, lng: 135.806 },
      { ...STOP, cluster_id: "c", name: "大吉山", arrive: "", depart: "", lat: 34.89, lng: 135.815 },
    ],
    legs: [
      { ...LEG, from_id: "b", to_id: "a", mode: "walk", duration_minutes: 8 },
      { ...LEG, from_id: "a", to_id: "c", mode: "transit", duration_minutes: 12 },
    ],
    total_minutes: 70, total_distance_m: 800, pacing: "chill",
  },
};

function renderPlan(itinerary: Itinerary = ITINERARY, attach: AttachBasemap = attachReady) {
  return render(<SavedRoutePlan itinerary={itinerary} locale="ja" attach={attach} />);
}

const stops = () => within(screen.getByRole("list", { name: ja.timelineLabel })).getAllByRole("listitem");
const texts = (selector: string) => stops().map((stop) => stop.querySelector(selector)?.textContent);

describe("SavedRoutePlan stops", () => {
  it("lists them in walking order with their times", () => {
    renderPlan();
    expect(texts(".chat-itinerary__name")).toEqual(["宇治神社", "宇治橋", "大吉山"]);
    expect(texts("time")).toEqual(["09:00–09:20", "09:28–09:48", undefined]);
  });

  it("gives each its own picture, and one with none the placeholder", () => {
    renderPlan();
    expect(stops().map((stop) => stop.querySelector("img")?.getAttribute("src"))).toEqual(["/img/b.png?plan=h160", "/img/a.png?plan=h160", undefined]);
  });

  it("credits a picture to where it came from", () => {
    renderPlan();
    expect(screen.getByRole("link", { name: "Google Earth" }).getAttribute("href")).toBe("https://example.test/b");
  });

  it("says how long it takes to reach the next one", () => {
    renderPlan();
    expect(texts(".chat-itinerary__leg")).toEqual(["徒歩8分", "移動12分", undefined]);
  });
});

describe("SavedRoutePlan overview", () => {
  it("counts the stops it draws, not the places saved, and only the minutes on foot", () => {
    renderPlan();
    expect(screen.getByText("3スポット・徒歩8分")).toBeTruthy();
    expect(screen.getByText(ja.pacing.chill)).toBeTruthy();
  });

  it("offers nothing to save", () => {
    renderPlan();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("SavedRoutePlan map", () => {
  it("numbers the stops and joins them", () => {
    renderPlan();
    expect(within(screen.getByRole("img", { name: ja.mapLabel })).queryByText(ja.routePill)).toBeNull();
    expect([...document.querySelectorAll(".chat-route-pin")].map((pin) => pin.textContent)).toEqual(["1", "2", "3"]);
    expect(document.querySelector(".chat-route-map__line")?.getAttribute("points")?.split(" ")).toHaveLength(3);
  });

  it.each([["a plan with no map-app link", undefined], ["a plan with one, which the page has no button for", ["https://example.test/maps"]]])("falls back as the chat's does for %s: the way to the map app, and the stops still listed", (_plan, links) => {
    const timed = { ...ITINERARY.timed_itinerary, export_google_maps_url: links };
    renderPlan({ ...ITINERARY, timed_itinerary: timed }, attachFailing);
    expect(screen.getByRole("link", { name: chatDictFor("ja").errorStates.d7Open }).getAttribute("href")).toContain("34.892,135.811");
    expect(stops()).toHaveLength(3);
  });
});
