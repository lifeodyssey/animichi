/**
 * @vitest-environment node
 *
 * SUT: `workbench-stage` SSR posture — without a window the desktop media
 * probe defaults to the wide layout and its subscription is a no-op, so a
 * server render never flips the composer into its compact arrangement.
 */
import { describe, expect, it } from "vitest";
import { primaryWorkTitleOf } from "../../../src/components/workbench/workbench-stage";

describe("primaryWorkTitleOf fallbacks", () => {
  it("falls back to the work title, then the city, then the caller fallback", () => {
    expect(primaryWorkTitleOf([], "巡礼")).toBe("巡礼");
    const noTitle = { anchorPoint: { id: "p", name: "n", screenshot_url: "", latitude: 0, longitude: 0, bangumi_id: "1", episode: 1 }, duration: { transitMinutes: 0, walkMinutes: 0, dwellMinutes: 0 }, memberPoints: [], groupId: "g" };
    expect(primaryWorkTitleOf([noTitle as never], "巡礼")).toBe("巡礼");
    const withCity = { ...noTitle, anchorPoint: { ...noTitle.anchorPoint, city: "宇治" } };
    expect(primaryWorkTitleOf([withCity as never], "巡礼")).toBe("宇治");
    const withBlankCity = { ...noTitle, anchorPoint: { ...noTitle.anchorPoint, city: " " } };
    expect(primaryWorkTitleOf([withBlankCity as never], "巡礼")).toBe("巡礼");
  });
});
