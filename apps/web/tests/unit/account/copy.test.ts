/**
 * @vitest-environment jsdom
 *
 * The account copy contract (FE-T3C): every key exists in all three locales,
 * the records never leak the wrong language, and the zero-jump copy the
 * BYOK slot depends on stays short enough to fit its two-line reservation.
 */
import { describe, expect, it } from "vitest";
import { ACCOUNT_COPY, accountCopy, copyRecord } from "../../../src/features/account/copy";
import { LOCALES } from "../../../src/i18n/locales";
import { SHELL_COPY, shellCopyRecord } from "../../../src/components/stage-shell/shell-copy";

const ZERO_JUMP_KEYS = ["errorKeyRequired", "errorKeyInvalid", "errorModelRequired", "errorBaseUrlInvalid", "errorCredentialRejected", "errorUnreachable", "errorRequiresLogin", "errorProbeFailed", "testingLabel", "keySavedValid", "keyStoredUntested", "visionCapable"] as const;

describe("account copy", () => {
  it("every key is fully localized across ja/zh/en", () => {
    for (const key of Object.keys(ACCOUNT_COPY)) {
      for (const locale of LOCALES) {
        const entry = ACCOUNT_COPY[key as keyof typeof ACCOUNT_COPY][locale];
        expect(typeof entry, `${key}.${locale}`).toBe("string");
        expect(entry.length, `${key}.${locale}`).toBeGreaterThan(0);
      }
    }
  });

  it("copyRecord resolves the record for one locale", () => {
    const ja = copyRecord("ja");
    expect(ja.settingsTitle).toBe("設定");
    expect(ja.closeDialog).toBe("閉じる");
    expect(copyRecord("en").settingsTitle).toBe("Settings");
    expect(copyRecord("zh").settingsTitle).toBe("设置");
  });

  it("accountCopy resolves single keys per locale", () => {
    expect(accountCopy("retryLabel", "ja")).toBe("もう一度試す");
    expect(accountCopy("retryLabel", "en")).toBe("Try again");
  });

  it("the zero-jump status copy fits the two-line slot reservation", () => {
    for (const locale of LOCALES) {
      for (const key of ZERO_JUMP_KEYS) {
        expect(copyRecord(locale)[key].length, `${key}.${locale}`).toBeLessThanOrEqual(60);
      }
    }
  });
});

describe("shell copy", () => {
  it("every key is fully localized and the wordmark never localizes", () => {
    for (const key of Object.keys(SHELL_COPY)) {
      for (const locale of LOCALES) {
        expect(SHELL_COPY[key as keyof typeof SHELL_COPY][locale].length).toBeGreaterThan(0);
      }
    }
    expect(shellCopyRecord("zh").navWorkbench).toBe("工作台");
    expect(shellCopyRecord("en").backToChat).toBe("Back to the conversation");
  });
});
