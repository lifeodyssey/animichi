/**
 * The colocated story-copy contract: every key is complete in all three
 * locales, and the story-label builders produce a full `MicroBlockLabels` /
 * `DeferredAuthLabels` shape the components can consume without defaults.
 * Stories are the workshop's behavioral surface, so their copy is pinned
 * here rather than left as an untested fixture file.
 */

import { describe, expect, it } from "vitest";
import { MICRO_BLOCKS_COPY, microBlockStoryLabels, microCopy } from "../../../src/features/micro-blocks/stories-copy";
import { DEFERRED_AUTH_COPY, deferredAuthStoryLabels, deferredCopy } from "../../../src/features/deferred-auth/stories-copy";
import { DEFAULT_MICRO_BLOCK_LABELS } from "../../../src/features/micro-blocks/lib/labels";
import { DEFAULT_DEFERRED_AUTH_LABELS } from "../../../src/features/deferred-auth/lib/labels";

const LOCALES = ["ja", "zh", "en"] as const;

describe("micro-blocks story copy", () => {
  it("every key carries all three locales", () => {
    for (const copy of Object.values(MICRO_BLOCKS_COPY)) {
      for (const locale of LOCALES) expect(copy[locale].length).toBeGreaterThan(0);
    }
  });

  it("microCopy reads the locale-specific string", () => {
    expect(microCopy("transitUnit", "ja")).toBe("電車");
    expect(microCopy("transitUnit", "en")).toBe("train");
  });

  it("the story labels satisfy the full MicroBlockLabels shape per locale", () => {
    for (const locale of LOCALES) {
      const labels = microBlockStoryLabels(locale);
      expect(Object.keys(labels.pointHours).sort()).toEqual(Object.keys(DEFAULT_MICRO_BLOCK_LABELS.pointHours).sort());
      expect(labels.invalidBlockNotice).toBe(microCopy("invalidNotice", locale));
    }
  });
});

describe("deferred-auth story copy", () => {
  it("every key carries all three locales", () => {
    for (const copy of Object.values(DEFERRED_AUTH_COPY)) {
      for (const locale of LOCALES) expect(copy[locale].length).toBeGreaterThan(0);
    }
  });

  it("deferredCopy reads the locale-specific string", () => {
    expect(deferredCopy("submitLabel", "ja")).toBe("マジックリンクを送る");
    expect(deferredCopy("submitLabel", "zh")).toBe("发送魔法链接");
  });

  it("the story labels satisfy the full DeferredAuthLabels shape per locale", () => {
    for (const locale of LOCALES) {
      const labels = deferredAuthStoryLabels(locale);
      expect(Object.keys(labels).sort()).toEqual(Object.keys(DEFAULT_DEFERRED_AUTH_LABELS).sort());
      expect(labels.drawerTitle).toBe(deferredCopy("drawerTitle", locale));
    }
  });
});
