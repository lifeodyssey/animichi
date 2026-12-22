import { describe, expect, it } from "vitest";
import globalsCss from "../../../src/styles/globals.css?raw";

/**
 * WCAG 2.2.2 Pause/Stop/Hide + 2.3.3 Animation from Interactions: decorative
 * motion must yield under prefers-reduced-motion. FE-T4 retired the legacy
 * chat/settings animation families with the 3rd-gen surface; the one live
 * animated surface left is the app splash. The browser e2e (AC4) re-asserts
 * the contract against the rendered page.
 */
const MOTION_MEDIA = "@media (prefers-reduced-motion: reduce)";

describe("reduced-motion: the globals reduce guard", () => {
  it("globals.css contains the reduce media guard with auto scrolling", () => {
    expect(globalsCss).toContain(MOTION_MEDIA);
    const media = globalsCss.slice(globalsCss.indexOf(MOTION_MEDIA));
    expect(media).toMatch(/scroll-behavior\s*:\s*auto/);
  });

  it("the app splash is neutralised by the reduce guard", () => {
    const media = globalsCss.slice(globalsCss.indexOf(MOTION_MEDIA));
    expect(media.indexOf(".app-splash")).toBeGreaterThanOrEqual(0);
    expect(media).toMatch(/animation-duration\s*:\s*1ms/);
  });
});
