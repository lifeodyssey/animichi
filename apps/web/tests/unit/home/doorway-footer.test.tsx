/**
 * @vitest-environment jsdom
 */
import { cleanup, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DoorwaySummary } from "../../../src/features/seo/DoorwaySummary";
import { dictFor } from "../../../src/i18n/dictionaries";
import { LOCALES } from "../../../src/i18n/locales";
import { termsFor } from "../../../src/i18n/terms-copy";
import { renderWithLocale, setLanguages } from "../_i18n";

afterEach(cleanup);

describe("the doorway footer", () => {
  it.each(LOCALES)("links both legal pages in %s", (locale) => {
    setLanguages([locale]);
    renderWithLocale(<DoorwaySummary />);
    const { landing, privacy } = dictFor(locale);
    const footer = within(screen.getByRole("navigation", { name: landing.footer_nav }));
    expect(footer.getByRole("link", { name: termsFor(locale).title }).getAttribute("href")).toBe("/terms");
    expect(footer.getByRole("link", { name: privacy.title }).getAttribute("href")).toBe("/privacy");
  });
});
