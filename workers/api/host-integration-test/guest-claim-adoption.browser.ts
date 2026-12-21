import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect, type Page } from "@playwright/test";
import { nativeWebServer } from "../../../apps/web/tests/native-server.ts";
import { configureIdentityProvider, nativeWorkbenchPage, resetIdentityProvider } from "../../../e2e/native-workbench-driver.ts";
import { gatewayWorker } from "./gateway-harness.ts";

/**
 * The v4 counterpart of the retired `/v1/sessions/adopt` browser proof: a
 * signed-in save carries the workbench session's guest draft across the
 * boundary — the bearer JWT the edge verifies, the guest token the claim is
 * keyed by, and the users row the route persists as — against the deployed
 * entry point. Only the identity provider, the catalog and the users service
 * are scripted; the edge, its EdgeGuard session/claim stores and the page
 * are real.
 */

const ACCOUNT_ID = "host-integration-claim-account";
const PLANNED_ENTRY = "/chat?bangumiId=2800&pointIds=native-uji-bridge";
const CLAIM_PATH = "/v1/v2/guest/claim";

async function claimBodies(page: Page): Promise<{ readonly bodies: unknown[]; readonly statuses: number[] }> {
  const bodies: unknown[] = [];
  const statuses: number[] = [];
  await page.route((url) => url.pathname === CLAIM_PATH, async (route) => {
    const response = await route.fetch();
    statuses.push(response.status());
    bodies.push(await response.json().catch(() => null));
    await route.fulfill({ response });
  });
  return { bodies, statuses };
}

async function liveSignedInVisitor(context: TestContext) {
  const gateway = await gatewayWorker(context, ACCOUNT_ID);
  const url = await nativeWebServer(context, await gateway.worker.ready);
  /* nativeWebServer seeds its own runtime config at boot, so the identity
   * provider override must land AFTER it and BEFORE the first navigation —
   * the SSR request serializes whatever the global holds at that moment. */
  configureIdentityProvider(gateway.neonAuthOrigin);
  context.after(resetIdentityProvider);
  const { page, traffic } = await nativeWorkbenchPage(context, url, PLANNED_ENTRY);
  return { gateway, page, traffic };
}

async function planAndSave(page: Page): Promise<void> {
  await expect(page.getByText("宇治橋").first()).toBeVisible({ timeout: 45_000 });
  /* At the 1280px lane viewport the workbench renders its panes side by
   * side — no tab strip exists, and the Draft pane's save footer is already
   * on screen. Clicking a tab locator here would wait out its full timeout,
   * so the proof drives the save control directly. */
  await page.getByRole("button", { name: /旅程を保存する|保存行程|Save the itinerary/u }).first().click();
}

void test("a signed-in save claims the guest draft at the edge and persists the route", { timeout: 240_000 }, async (context) => {
  const { gateway, page, traffic } = await liveSignedInVisitor(context);
  const claims = await claimBodies(page);
  const saved = page.waitForResponse((response) => new URL(response.url()).pathname === "/v1/users/saved-routes" && response.request().method() === "POST");
  await planAndSave(page);
  assert.equal((await saved).status(), 200);

  /* The edge's verdicts, not the stub's: the claim POST carried the verified
   * bearer (the JWT the scripted IdP minted) and the browser's own guest
   * token, and EdgeGuard answered 200 with the persisted route id. */
  await expect.poll(() => traffic.claimPosts.length, { timeout: 30_000 }).toBe(1);
  assert.deepEqual(claims.statuses, [200]);
  /* The claim answers its own idempotency key, not the users row: persisting
   * the route is the save's own direct write, while the claim records which
   * guest draft this account adopted — a fresh UUID the first time, stable
   * on replay. */
  const firstBody = claims.bodies[0] as { claimedRouteId?: string };
  assert.match(firstBody.claimedRouteId ?? "", /^[0-9a-f-]{36}$/u);

  /* The forwarded users write proves the whole chain: the edge verified the
   * JWT, stripped the bearer and forwarded its own identity — the X-User-Id
   * only the edge may mint. */
  const forwarded = gateway.usersRequests.find((request) => request.method === "POST");
  assert.ok(forwarded, "the save reached the users service");
  assert.equal(forwarded.headers.get("x-user-id"), ACCOUNT_ID);
  assert.equal(forwarded.headers.get("authorization"), null);
});

void test("a save after a reload claims again under the remounted session and still answers 200", { timeout: 240_000 }, async (context) => {
  const { page, traffic } = await liveSignedInVisitor(context);
  /* Route fulfillment suppresses the browser's response events a passthrough
   * chain would otherwise surface, so this proof reads the claim responses
   * through waiters instead of interception. */
  const firstLanded = page.waitForResponse((response) => new URL(response.url()).pathname === CLAIM_PATH);
  await planAndSave(page);
  const first = await firstLanded;
  assert.equal(first.status(), 200);
  const firstBody = await first.json() as { claimedRouteId?: string };
  assert.ok(firstBody.claimedRouteId !== undefined);
  await expect.poll(() => traffic.claimPosts.length, { timeout: 30_000 }).toBe(1);

  /* The mount-scoped session identity remints on reload (the draft handoff
   * params are still in the URL, so the plan refires and the same draft id
   * lands): the second save is a NEW claim, not a duplicate POST of the
   * first, and the edge accepts it because the guest token owns the new
   * session too. The remount's runtime-attached proof is its own replay
   * stream — the inert shell alone never proves the session reattached. */
  const replayed = page.waitForResponse((response) => response.url().includes("/v1/v2/sessions/") && response.url().endsWith("/stream"));
  await page.reload();
  await replayed;
  await expect(page.locator("[data-workbench]")).toBeVisible();
  const secondLanded = page.waitForResponse((response) => new URL(response.url()).pathname === CLAIM_PATH);
  await planAndSave(page);
  const second = await secondLanded;
  assert.equal(second.status(), 200);
  const secondBody = await second.json() as { claimedRouteId?: string };
  assert.ok(secondBody.claimedRouteId !== undefined);
  await expect.poll(() => traffic.claimPosts.length, { timeout: 30_000 }).toBe(2);
});
