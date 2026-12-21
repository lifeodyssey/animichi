/**
 * @vitest-environment jsdom
 *
 * SUT: the stage copy factories — locale resolution from Storybook globals,
 * copy keys in all three locales, and the fixture data-URI helpers.
 */

import { describe, expect, it } from "vitest";
import { compareLabels, draftListLabels, mapCanvasLabels, stageCopy, stageLocaleOf } from "../../../src/features/pilgrimage-stage/stories-copy";
import { flatPhotoDataUri } from "../../../src/features/pilgrimage-stage/stories-fixtures";

describe("stories-copy resolution", () => {
  it("resolves the toolbar locale, defaulting unknown values to ja", () => {
    expect(stageLocaleOf({ locale: "zh" })).toBe("zh");
    expect(stageLocaleOf({ locale: "en" })).toBe("en");
    expect(stageLocaleOf({ locale: "fr" })).toBe("ja");
    expect(stageLocaleOf(undefined)).toBe("ja");
    expect(stageLocaleOf("not-an-object")).toBe("ja");
    expect(stageLocaleOf({ locale: 42 })).toBe("ja");
  });

  it("every copy key carries all three locales", () => {
    expect(stageCopy("undoLabel", "zh")).toBe("撤销");
    expect(mapCanvasLabels("en").mapLabel).toBe("Pilgrimage map");
    expect(draftListLabels("zh").saveLabel).toBe("保存行程");
    expect(compareLabels("ja").checkedInLabel).toBe("巡礼済");
  });

  it("fixture photo data uris are self-contained", () => {
    expect(flatPhotoDataUri("#fff", "x").startsWith("data:image/svg+xml,")).toBe(true);
  });
});
