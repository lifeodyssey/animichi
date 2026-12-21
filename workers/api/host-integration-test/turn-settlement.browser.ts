import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { nativeWebServer } from "../../../apps/web/tests/native-server.ts";
import { errorGuidance, nativeWorkbenchPage, sendWorkbenchText, workbenchComposer } from "../../../e2e/native-workbench-driver.ts";
import { gatewayWorker } from "./gateway-harness.ts";

// SUT: a guest turn's settlement in the v4 workbench, from the composer to the
// native edge and back. The page, the gateway and its v2 session stores are
// the real ones; the catalog and the identity provider are scripted.
//
// A text-only turn never reaches the catalog: v2 carries the itinerary
// request the directory handoff (`?bangumiId=`/`pointIds=`) planned, and only
// a message inside that planned session consults the catalog again.

const FIRST = "宇治の聖地を教えて";
const SECOND = "半日で回れる？";
const PLANNED_ENTRY = "/chat?bangumiId=2800&pointIds=native-uji-bridge";

void test("two messages settle the composer exactly once each, and a reload resends nothing", { timeout: 240_000 }, async (context) => {
  const gateway = await gatewayWorker(context, "host-integration-settlement");
  const url = await nativeWebServer(context, await gateway.worker.ready);
  const { page, traffic } = await nativeWorkbenchPage(context, url);

  await sendWorkbenchText(page, FIRST);
  await sendWorkbenchText(page, SECOND);
  assert.equal(traffic.messagePosts.length, 2);

  /* The remount's runtime-attached proof is its own replay stream — the
   * inert shell alone never proves the session reattached. */
  const replayed = page.waitForResponse((response) => response.url().includes("/v1/v2/sessions/") && response.url().endsWith("/stream"));
  await page.reload();
  await replayed;
  await expect(page.locator("[data-workbench]")).toBeVisible();
  /* Hydration replays the recorded stream instead of re-asking anything:
   * no message POST may fire on reload, and the composer settles rather
   * than locking on the replayed fox_stage — the stuck-guidance regression. */
  await expect(workbenchComposer(page)).toBeEnabled();
  assert.equal(traffic.messagePosts.length, 2);
  assert.ok(traffic.streamGets.length >= 2, `the mount and the reload each open the replay stream, saw ${String(traffic.streamGets.length)}`);
  await expect(page.getByText(/場面を読み取っています|巡る順番を考えています|Recognizing the scene|Planning the order/u)).toHaveCount(0);
});

void test("a catalog outage surfaces the dismissible error guidance, and the next message settles clean", { timeout: 240_000 }, async (context) => {
  const gateway = await gatewayWorker(context, "host-integration-settlement");
  const url = await nativeWebServer(context, await gateway.worker.ready);
  const { page, traffic } = await nativeWorkbenchPage(context, url, PLANNED_ENTRY);

  /* The directory handoff plans on mount: the draft pane renders the
   * catalog's answer, which is what makes the next message carry the
   * itinerary request the edge replans upstream. */
  await expect(page.getByText("宇治橋").first()).toBeVisible({ timeout: 45_000 });

  gateway.setCatalogHealthy(false);
  const input = workbenchComposer(page);
  await input.fill(SECOND);
  await input.press("Enter");
  /* The failed turn unlocks the composer and surfaces the in-character error
   * strip with its dismiss control — no retry button exists in v4, the next
   * ordinary message IS the retry. */
  await expect(errorGuidance(page)).toBeVisible({ timeout: 45_000 });
  await expect(input).toBeEnabled();
  assert.equal(traffic.messagePosts.length, 1);

  await errorGuidance(page).click();
  await expect(errorGuidance(page)).toHaveCount(0);
  gateway.setCatalogHealthy(true);
  await sendWorkbenchText(page, SECOND);
  assert.equal(traffic.messagePosts.length, 2);
  await expect(errorGuidance(page)).toHaveCount(0);
});
