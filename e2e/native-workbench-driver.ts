import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { solveTurnstileEntry, stubTurnstileSdk } from "./helpers/turnstile.ts";
import type { TestContext } from "node:test";
import { RUNTIME_CONFIG_GLOBAL_KEY } from "../apps/web/src/lib/runtime-config/provider.ts";

/**
 * Browser controls for the v4 workbench against the live native edge. The v1
 * driver (Turnstile gate, `/v1/chat` POSTs, `.chat-interruption` retries)
 * retired with the v1 chat page: the workbench's guest surface carries no
 * challenge gate, its turns are `POST /v1/v2/sessions/:id/messages` whose SSE
 * body IS the settlement, and its errors are the in-character guidance strip.
 */

export interface WorkbenchTraffic {
  /** Every POST to `/v1/v2/sessions/:id/messages`, in order. */
  readonly messagePosts: string[];
  /** Every GET of the replay stream, in order. */
  readonly streamGets: string[];
  /** Every POST to `/v1/v2/guest/claim`, in order. */
  readonly claimPosts: string[];
  /** Every POST to `/v1/chat` — the production agent turn — in order. */
  readonly chatPosts: string[];
}

/** The composer the visitor types into, whichever pane carries it. */
export function workbenchComposer(page: Page) {
  return page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
}

function sessionTrafficKind(url: URL, method: string): "message" | "stream" | undefined {
  if (!url.pathname.includes("/v1/v2/sessions/")) return undefined;
  if (method === "POST" && url.pathname.endsWith("/messages")) return "message";
  if (method === "GET" && url.pathname.endsWith("/stream")) return "stream";
  return undefined;
}

function trafficKindOf(url: URL, method: string): "message" | "stream" | "claim" | "chat" | undefined {
  const session = sessionTrafficKind(url, method);
  if (session !== undefined) return session;
  if (method === "POST" && url.pathname === "/v1/v2/guest/claim") return "claim";
  if (method === "POST" && url.pathname === "/v1/chat") return "chat";
  return undefined;
}

function recordTraffic(traffic: WorkbenchTraffic, kind: ReturnType<typeof trafficKindOf>, url: string): void {
  if (kind === "message") traffic.messagePosts.push(url);
  else if (kind === "stream") traffic.streamGets.push(url);
  else if (kind === "claim") traffic.claimPosts.push(url);
  else if (kind === "chat") traffic.chatPosts.push(url);
}

function trafficOf(page: Page): WorkbenchTraffic {
  const traffic: WorkbenchTraffic = { messagePosts: [], streamGets: [], claimPosts: [], chatPosts: [] };
  page.on("request", (request) => {
    recordTraffic(traffic, trafficKindOf(new URL(request.url()), request.method()), request.url());
  });
  return traffic;
}

async function enteredWorkbench(browser: Browser, baseURL: string, path: string): Promise<Page> {
  const page = await browser.newPage({ baseURL, locale: "en-US", viewport: { width: 1280, height: 900 } });
  await page.goto(path);
  await expect(page.locator("[data-workbench]")).toBeVisible();
  await expect(workbenchComposer(page)).toBeEnabled();
  return page;
}

/** The workbench mounted against the live native edge, with its v2 traffic recorded. */
export async function nativeWorkbenchPage(context: TestContext, baseURL: string, path = "/chat"): Promise<{ page: Page; traffic: WorkbenchTraffic }> {
  const browser = await chromium.launch({ headless: true });
  context.after(() => browser.close());
  const page = await browser.newPage({ baseURL, locale: "en-US", viewport: { width: 1280, height: 900 } });
  const traffic = trafficOf(page);
  await stubTurnstileSdk(page);
  /* The first paint is the inert SSR shell: typing there is a no-op, so the
   * runtime-attached proof is the session replay stream the mount opens —
   * the same readiness contract the e2e workbench fixture pins. */
  const mounted = page.waitForResponse((response) => response.url().includes("/v1/v2/sessions/") && response.url().endsWith("/stream"));
  await page.goto(path);
  await mounted;
  await expect(page.locator("[data-workbench]")).toBeVisible();
  await expect(workbenchComposer(page)).toBeEnabled();
  return { page, traffic };
}

/** The same workbench session, opened in a second tab of the same browser. */
export async function secondWorkbenchTab(page: Page): Promise<Page> {
  const browser = page.context().browser();
  if (!browser) throw new Error("The first tab has no browser to open another in");
  const { origin, pathname, search } = new URL(page.url());
  return enteredWorkbench(browser, origin, pathname + search);
}

/** Point the app's auth SDK at the scripted IdP BEFORE the first navigation:
 * the SSR seed carries the origin into the browser. */
export function configureIdentityProvider(origin: string): void {
  Reflect.set(globalThis, RUNTIME_CONFIG_GLOBAL_KEY, {
    schemaVersion: 1, api: {}, neonAuthBaseUrl: origin,
    turnstileSiteKey: "1x00000000000000000000AA", featureFlags: {},
  });
}

export function resetIdentityProvider(): void {
  Reflect.deleteProperty(globalThis, RUNTIME_CONFIG_GLOBAL_KEY);
}

/** Type and send one guest message; resolves once the composer is interactive
 * again — the v4 settlement IS the send's response being fully consumed. */
export async function sendWorkbenchText(page: Page, text: string): Promise<void> {
  const input = workbenchComposer(page);
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toBeEnabled({ timeout: 45_000 });
}

/** The guidance strip's error posture, in whichever language the copy resolves. */
export function errorGuidance(page: Page) {
  return page.getByRole("button", { name: /エラーを閉じる|关闭错误提示|Dismiss the error/u });
}

/** Solve the anonymous challenge exactly once per page: one token covers the
 * whole contract window, so every later send rides the held pass. Signed-in
 * lanes never mount the challenge and must not call this — a missing
 * callback fails the case instead of silently skipping the challenge. */
export async function solveWorkbenchChallenge(page: Page): Promise<void> {
  await solveTurnstileEntry(page);
}

/** An independent browser context against the same base URL — a distinct
 * profile with its own cookies, storage and session mint, the cross-browser
 * collision proof's second visitor. */
export async function independentWorkbenchVisitor(context: TestContext, browser: Browser, baseURL: string, path = "/chat"): Promise<{ page: Page; traffic: WorkbenchTraffic }> {
  const fresh = await browser.newContext({ baseURL, locale: "en-US", viewport: { width: 1280, height: 900 } });
  context.after(() => fresh.close());
  const page = await fresh.newPage();
  const traffic = trafficOf(page);
  await stubTurnstileSdk(page);
  const mounted = page.waitForResponse((response) => response.url().includes("/v1/v2/sessions/") && response.url().endsWith("/stream"));
  await page.goto(path);
  await mounted;
  await expect(page.locator("[data-workbench]")).toBeVisible();
  await expect(workbenchComposer(page)).toBeEnabled();
  return { page, traffic };
}

/** The session id this page's workbench is bound to, read from the URL the
 * mount preserves — `?session=` is the canonical mint, so two visitors are
 * non-colliding exactly when these differ. */
export function workbenchSessionId(page: Page): string {
  const session = new URL(page.url()).searchParams.get("session");
  if (session === null) throw new Error("the workbench did not preserve its session id in the URL");
  return session;
}
