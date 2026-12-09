import { chromium, expect, type Browser, type Page } from "@playwright/test";
import type { TestContext } from "node:test";
import { solveTurnstileEntry, stubTurnstileSdk } from "./helpers/turnstile";

/** Browser controls only: all chat submissions and snapshots reach the actual native Worker. */
export async function nativeRecoveryPage(context: TestContext, baseURL: string) {
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());
  return enteredPage(browser, baseURL, "/chat");
}

async function enteredPage(browser: Browser, baseURL: string, path: string) {
  const page = await browser.newPage({ baseURL, locale: "en-US", viewport: { width: 1280, height: 900 } });
  await stubTurnstileSdk(page);
  await page.route("**/v1/turnstile/verify", (route) => route.fulfill({ status: 204 }));
  await page.route("**/healthz", (route) => route.fulfill({ status: 200, body: "healthy" }));
  await page.goto(path);
  await solveTurnstileEntry(page);
  await expect(page.getByRole("textbox")).toBeEnabled();
  return page;
}

/** The same conversation, opened in another tab. */
export async function secondNativeTab(page: Page) {
  const browser = page.context().browser(), { origin, pathname, search } = new URL(page.url());
  if (!browser) throw new Error("The first tab has no browser to open another in");
  return enteredPage(browser, origin, pathname + search);
}

export async function submitNativeChat(page: Page) {
  const response = page.waitForResponse((res) => res.url().endsWith("/v1/chat") && res.request().method() === "POST");
  await page.getByRole("textbox").fill("Find the pilgrimage places");
  await page.getByRole("textbox").press("Enter");
  const headers = await (await response).allHeaders();
  const sessionId = headers["x-session-id"]; const operationId = headers["x-operation-id"];
  if (!sessionId || !operationId) throw new Error("Native acceptance must return both identities before its body");
  await expect(page).toHaveURL(new RegExp(`session=${sessionId}`));
  return { sessionId, operationId };
}

export async function leaveAndReturn(page: Page) {
  await page.locator('a[href^="/settings"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/settings\?session=/);
  const resumed = page.waitForResponse((response) => /\/v1\/conversations\/[^/]+\/stream/.test(response.url()));
  await page.locator('a[href^="/chat?session="]').click();
  await solveTurnstileEntry(page);
  expect((await resumed).status()).toBe(200);
  await expect(page.locator('[data-tool="search_bangumi"][data-status="running"]')).toBeVisible();
}

export async function expectNativeAnswer(page: Page) {
  await expect(page.getByText("Finished", { exact: true })).toBeVisible();
  await expect(page.locator(".chat-message--user").getByText("Find the pilgrimage places", { exact: true })).toHaveCount(1);
  const step = page.locator('[data-tool="search_bangumi"][data-status="done"]');
  const details = page.locator(".chat-settled").filter({ has: step }).getByRole("button");
  await expect(step).toHaveCount(1);
  await expect(details).toHaveAttribute("aria-expanded", "false");
  await expect(step).toBeHidden();
  await details.click();
  await expect(details).toHaveAttribute("aria-expanded", "true");
  await expect(step).toBeVisible();
}
