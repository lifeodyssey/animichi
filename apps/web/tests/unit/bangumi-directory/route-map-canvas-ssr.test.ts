/**
 * @vitest-environment node
 *
 * SUT: `RouteMapCanvas` under SSR — the canvas renders its shell without a
 * window (no rAF, no MutationObserver, no live map) so server markup and the
 * first client paint agree frame-for-frame.
 */
import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { describe, expect, it } from "vitest";

describe("RouteMapCanvas SSR posture", () => {
  it("renders its shell markup on the server without browser globals", async () => {
    const { RouteMapCanvas } = await import("../../../src/features/bangumi-directory/RouteMapCanvas");
    const point = { id: "uji-bridge", name: "宇治橋", screenshot_url: "", latitude: 34.8913, longitude: 135.8076, bangumi_id: "1", episode: 1 };
    const html = renderToString(createElement(RouteMapCanvas, { points: [point], label: "順路マップ", locale: "ja" }));
    expect(html.length).toBeGreaterThan(20);
  });
});
