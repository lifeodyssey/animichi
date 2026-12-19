import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { chatDictFor } from "../apps/web/src/features/chat/i18n";
import { expect, test, type AnonymousVisitor } from "./fixtures/anonymous-visitor";
import { stubBlankBasemap } from "./fixtures/blank-basemap";
import { SSE_HEADERS, chatStreamRecording, patchFinalFrame } from "./fixtures/chat-stream";

/**
 * SUT: basemap accessibility on `/chat` search maps (StaticSpotMap and ClusterBubbleMap).
 * Verifies zero focusable descendants inside `aria-hidden="true"`, non-interactive
 * `<canvas aria-hidden="true">`, and keyboard-reachable localized MapLibre credits.
 */
test.use({
  baseURL: process.env.E2E_WEB_BASE_URL ?? "http://localhost:3000",
  locale: "ja-JP",
  contextOptions: { reducedMotion: "reduce" },
  serviceWorkers: "block",
});

const ja = chatDictFor("ja");
const CREDITS_BUTTON = ".maplibregl-ctrl-attrib-button";
const CREDITS_TEXT = /OpenStreetMap contributors/u;
const FOCUSABLE_IN_HIDDEN =
  '[aria-hidden="true"] a[href], [aria-hidden="true"] button, [aria-hidden="true"] summary, ' +
  '[aria-hidden="true"] [tabindex]:not([tabindex="-1"])';

const SINGLE_CLUSTER_BODY = patchFinalFrame(chatStreamRecording("search"), (envelope) => ({
  ...envelope,
  intent: "search_bangumi",
  data: {
    results: {
      rows: [
        { id: "p1", name: "宇治橋", latitude: 34.891, longitude: 135.807, city: "宇治市" },
        { id: "p2", name: "京阪宇治駅", latitude: 34.911, longitude: 135.806, city: "宇治市" },
        { id: "p3", name: "宇治神社", latitude: 34.9, longitude: 135.81, city: "宇治市" },
      ],
    },
  },
}));

const MULTI_CLUSTER_BODY = patchFinalFrame(chatStreamRecording("search"), (envelope) => ({
  ...envelope,
  intent: "search_bangumi",
  data: {
    results: {
      rows: [
        { id: "u1", name: "宇治橋", latitude: 34.89, longitude: 135.8, city: "宇治市" },
        { id: "u2", name: "宇治神社", latitude: 34.9, longitude: 135.81, city: "宇治市" },
        { id: "t1", name: "新宿駅", latitude: 35.69, longitude: 139.7, city: "新宿区" },
        { id: "t2", name: "須賀神社", latitude: 35.685, longitude: 139.72, city: "新宿区" },
      ],
    },
  },
}));

async function openSearchMap(page: Page, visitor: AnonymousVisitor, body: string): Promise<void> {
  await stubBlankBasemap(page);
  await page.route("**/v1/chat", (route) => route.fulfill({ status: 200, headers: SSE_HEADERS, body }));
  await visitor.stubSignedOutSession();
  await visitor.enterChat();
  await page.getByRole("textbox").fill("ユーフォ");
  await page.getByRole("button", { name: ja.send }).click();
  await expect(page.locator(CREDITS_BUTTON)).toBeVisible();
}

async function tabToCreditsAndOpen(page: Page): Promise<void> {
  const button = page.getByLabel(ja.route.mapCredits);
  await expect(async () => {
    await page.keyboard.press("Tab");
    await expect(button).toBeFocused({ timeout: 50 });
  }).toPass({ timeout: 10_000, intervals: [0] });
  await page.keyboard.press("Enter");
  await expect(page.getByText(CREDITS_TEXT)).toBeVisible();
}

async function assertCleanMapAccessibility(page: Page): Promise<void> {
  await expect(page.locator(FOCUSABLE_IN_HIDDEN)).toHaveCount(0);
  const canvas = page.locator(".chat-search-map__gl canvas");
  await expect(canvas).toHaveAttribute("aria-hidden", "true");
  expect(await canvas.evaluate((el) => (el as HTMLElement).tabIndex)).toBeLessThan(0);
  const { violations } = await new AxeBuilder({ page })
    .include('article[data-intent="search_bangumi"]')
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .analyze();
  const serious = violations.filter(({ impact }) => impact === "serious" || impact === "critical").map(({ id }) => id);
  expect(serious).toEqual([]);
}

test.describe("search map basemap accessibility", () => {
  test("StaticSpotMap keeps credits reachable outside role=img with zero hidden focus stops", async ({ page, anonymousVisitor }) => {
    await openSearchMap(page, anonymousVisitor, SINGLE_CLUSTER_BODY);
    await expect(page.locator(".chat-map-pin")).toHaveCount(3);
    const insideImg = await page.locator(CREDITS_BUTTON).evaluate((el) => el.closest('[role="img"], [aria-hidden="true"]') !== null);
    expect(insideImg).toBe(false);
    await assertCleanMapAccessibility(page);
    await tabToCreditsAndOpen(page);
  });

  test("ClusterBubbleMap keeps credits reachable inside role=group with zero hidden focus stops", async ({ page, anonymousVisitor }) => {
    await openSearchMap(page, anonymousVisitor, MULTI_CLUSTER_BODY);
    await expect(page.locator(".chat-map-bubble")).toHaveCount(2);
    const insideGroup = await page.locator(CREDITS_BUTTON).evaluate((el) => el.closest('[role="group"]') !== null);
    expect(insideGroup).toBe(true);
    await assertCleanMapAccessibility(page);
    await tabToCreditsAndOpen(page);
  });
});
