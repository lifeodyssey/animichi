/**
 * @vitest-environment jsdom
 *
 * SUT: the timetable speaks the language in force — the same law
 * e2e/web-page-language.spec.ts enforces in the browser, proven at the
 * composition seam: zh chrome with zero Japanese leakage, en chrome with zero
 * Han leakage, read through the provider the route pins.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it } from "vitest";
import { SavedRouteTimetablePage } from "../../../src/features/bangumi-directory/SavedRouteTimetablePage";
import { directoryCopyFor } from "../../../src/features/bangumi-directory";
import { makeQueryClient } from "../../../src/api/query-client";
import { server } from "../../msw/node";
import { usersSavedRoutesAllStagesHandler, savedRoute } from "../../msw/users";
import { routePlanningItineraryHandler } from "../../msw/route-planning-itinerary";
import { Pinned } from "./_pinned";

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;
const LATIN_WORD = /[A-Za-z]{3,}/u;

afterEach(cleanup);

function renderPinned(locale: "zh" | "en") {
  const client = makeQueryClient();
  client.setDefaultOptions({ queries: { retry: false } });
  render(
    <QueryClientProvider client={client}>
      <Pinned locale={locale}>
        <SavedRouteTimetablePage routeId={savedRoute.id} />
      </Pinned>
    </QueryClientProvider>,
  );
}

describe("SavedRouteTimetablePage — one page, one language", () => {
  it("zh chrome with zero Japanese copy anywhere in the timetable", async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryHandler);
    renderPinned("zh");
    const zh = directoryCopyFor("zh");
    expect((await screen.findByRole("list")).getAttribute("aria-label")).toBe(zh.timetableHeading);
    expect(screen.getByText(zh.totalLabel)).toBeTruthy();
    // the chrome copy leaks no Japanese: none of the ja table's words appear
    const ja = directoryCopyFor("ja");
    for (const japanese of [ja.timetableHeading, ja.totalLabel, ja.dwellLabel, ja.walkUnit, ja.transitUnit]) {
      expect(screen.queryByText(japanese, { exact: false })).toBeNull();
    }
  });

  it("en chrome with zero Han or kana anywhere the visitor can read", async () => {
    server.use(usersSavedRoutesAllStagesHandler, routePlanningItineraryHandler);
    renderPinned("en");
    const en = directoryCopyFor("en");
    expect((await screen.findByRole("list")).getAttribute("aria-label")).toBe(en.timetableHeading);
    // the e2e regexes, at the composition seam: everything rendered is read
    const read = document.body.textContent;
    expect(read).not.toMatch(KANA);
    expect(read).not.toMatch(HAN);
    expect(read).toMatch(LATIN_WORD);
  });
});
