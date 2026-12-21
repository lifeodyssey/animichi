/**
 * SUT: the workbench copy surface. Behavioral contracts: every key resolves
 * in all three locales, the toolbar-locale reader falls back to Japanese
 * for anything that is not zh/en, and the copy bundle carries its locale.
 */

import { describe, expect, it } from "vitest";
import { workbenchCopy, workbenchCopyFor, workbenchLocaleOf } from "../../../src/components/workbench/workbench-copy";

const KEYS = [
  "conversationPaneLabel", "draftPaneLabel", "mapPaneLabel", "paneSwitcherLabel",
  "conversationTab", "draftTab", "mapTab", "promptLabel", "promptPlaceholder",
  "sendLabel", "attachLabel", "composerBusy", "transcriptLabel", "userTurnLabel",
  "assistantTurnLabel", "emptyConversationTitle", "emptyConversationHint",
  "guidanceIdle", "guidanceRecognizing", "guidancePlanning", "guidanceCurating",
  "guidanceDraftReady", "guidanceSaving", "guidanceError", "guidanceStatusLabel",
  "bridgeLabel", "saveTitleDefault", "microBlocksLabel", "openPaneHint",
] as const;

describe("workbench copy surface", () => {
  it("resolves every key in all three locales with non-empty text", () => {
    for (const locale of ["ja", "zh", "en"] as const) {
      for (const key of KEYS) {
        expect(workbenchCopy(key, locale).length).toBeGreaterThan(0);
      }
    }
  });

  it("the copy bundle carries its locale for downstream label composition", () => {
    expect(workbenchCopyFor("zh").locale).toBe("zh");
    expect(workbenchCopyFor("en").locale).toBe("en");
    expect(workbenchCopyFor("ja").locale).toBe("ja");
    expect(workbenchCopyFor("zh").sendLabel).toBe(workbenchCopy("sendLabel", "zh"));
  });

  it("reads the toolbar locale defensively, defaulting to Japanese", () => {
    expect(workbenchLocaleOf({ locale: "zh" })).toBe("zh");
    expect(workbenchLocaleOf({ locale: "en" })).toBe("en");
    expect(workbenchLocaleOf({ locale: "ja" })).toBe("ja");
    expect(workbenchLocaleOf({ locale: "fr" })).toBe("ja");
    expect(workbenchLocaleOf({})).toBe("ja");
    expect(workbenchLocaleOf(null)).toBe("ja");
    expect(workbenchLocaleOf(undefined)).toBe("ja");
    expect(workbenchLocaleOf("zh")).toBe("ja");
  });
});
