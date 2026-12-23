import assert from "node:assert/strict";
import test from "node:test";
import { expect } from "@playwright/test";
import { nativeWebServer } from "../../../apps/web/tests/native-server.ts";
import {
  errorGuidance, independentWorkbenchVisitor, nativeWorkbenchPage, sendWorkbenchText, solveWorkbenchChallenge,
  workbenchComposer, workbenchSessionId,
} from "../../../e2e/native-workbench-driver.ts";
import { gatewayWorker } from "./gateway-harness.ts";

// SUT: the v4 workbench's production agent turns, end to end — the composer,
// the real entry.ts gateway, the real SessionAgent and EDGE_GUARD durable
// objects, real Postgres, and real Chromium. The catalog, the identity
// provider, Turnstile's siteverify and the chat-completions provider are
// scripted; everything between the textarea and the model is production.

const FIRST = "宇治の聖地を教えて";
const SECOND = "半日で回れる？";
const FOX = "宇治は『響け！ユーフォニアム』の舞台です。宇治橋から歩きましょう。";
const PLANNED_ENTRY = "/chat?bangumiId=2800&pointIds=native-uji-bridge,native-uji-shrine";

void test("the fox answers a real question end to end, and a reload resends nothing", { timeout: 240_000 }, async (context) => {
  const gateway = await gatewayWorker(context, "host-integration-settlement");
  const url = await nativeWebServer(context, await gateway.worker.ready);
  const { page, traffic } = await nativeWorkbenchPage(context, url);

  await solveWorkbenchChallenge(page);
  await sendWorkbenchText(page, FIRST);
  /* The production path, whole: the browser posted to /v1/chat, the scripted
   * provider received the visitor's exact words, and the answer the agent
   * emitted renders as a live assistant turn in the conversation pane. */
  assert.equal(traffic.chatPosts.length, 1);
  assert.equal(traffic.messagePosts.length, 0);
  assert.ok(gateway.modelPrompts.some((prompt) => prompt.includes(FIRST)), `the model saw the visitor's text, prompts: ${JSON.stringify(gateway.modelPrompts)}`);
  await expect(page.getByText(FOX)).toBeVisible({ timeout: 45_000 });

  await sendWorkbenchText(page, SECOND);
  assert.equal(traffic.chatPosts.length, 2);
  await expect(page.getByText(FOX).nth(1)).toBeVisible({ timeout: 45_000 });

  /* The remount's runtime-attached proof is its own replay stream — the
   * inert shell alone never proves the session reattached. Hydration replays
   * the recorded v2 stream instead of re-asking anything: no chat POST may
   * fire on reload. And the session the reload lands on is the EXACT minted
   * UUID the first mount preserved in the address bar — a second mint would
   * have lost the whole conversation the reload was supposed to resume. */
  const minted = workbenchSessionId(page);
  assert.match(minted, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
  const replayed = page.waitForResponse((response) => response.url().includes("/v1/v2/sessions/") && response.url().endsWith("/stream"));
  await page.reload();
  await replayed;
  await expect(page.locator("[data-workbench]")).toBeVisible();
  await expect(workbenchComposer(page)).toBeEnabled();
  assert.equal(traffic.chatPosts.length, 2);
  assert.equal(workbenchSessionId(page), minted, "the reload resumes the same minted session, not a fresh one");
  /* The transcript survives the reload whole (Devin thread 4): the native
   * conversation persists server-side, so BOTH user bubbles and BOTH fox
   * answers re-render from the hydrated history — a blank transcript after
   * reload was the red finding this case now pins shut. */
  await expect(page.getByText(FIRST)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(SECOND)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(FOX).nth(1)).toBeVisible({ timeout: 15_000 });
  assert.equal(traffic.chatPosts.length, 2, "hydration never re-asks the fox");
  assert.ok(traffic.streamGets.length >= 2, `the mount and the reload each open the replay stream, saw ${String(traffic.streamGets.length)}`);
});

void test("a model outage surfaces the dismissible error guidance, and the next message answers", { timeout: 240_000 }, async (context) => {
  const gateway = await gatewayWorker(context, "host-integration-settlement");
  const url = await nativeWebServer(context, await gateway.worker.ready);
  const { page, traffic } = await nativeWorkbenchPage(context, url, PLANNED_ENTRY);

  /* The directory handoff plans on mount: the draft pane renders the
   * catalog's answer before any text turn exists. */
  await expect(page.getByText("宇治橋").first()).toBeVisible({ timeout: 45_000 });

  await solveWorkbenchChallenge(page);
  gateway.setModelHealthy(false);
  await sendWorkbenchText(page, SECOND);
  /* The failed turn unlocks the composer and surfaces the in-character error
   * strip with its dismiss control — no retry button exists in v4, the next
   * ordinary message IS the retry. */
  await expect(errorGuidance(page)).toBeVisible({ timeout: 45_000 });
  assert.equal(traffic.chatPosts.length, 1);

  await errorGuidance(page).click();
  await expect(errorGuidance(page)).toHaveCount(0);
  gateway.setModelHealthy(true);
  await sendWorkbenchText(page, SECOND);
  assert.equal(traffic.chatPosts.length, 2);
  await expect(page.getByText(FOX)).toBeVisible({ timeout: 45_000 });
  await expect(errorGuidance(page)).toHaveCount(0);
});

void test("two independent visitors open distinct sessions and both receive answers without a collision", { timeout: 240_000 }, async (context) => {
  const gateway = await gatewayWorker(context, "host-integration-settlement");
  const url = await nativeWebServer(context, await gateway.worker.ready);
  const first = await nativeWorkbenchPage(context, url);
  const browser = first.page.context().browser();
  if (browser === null) throw new Error("the first visitor has no browser");
  const second = await independentWorkbenchVisitor(context, browser, url);

  /* The mint is globally unique: each visitor's URL preserves its own
   * canonical UUID, and neither 403s into the other's session. */
  const firstId = workbenchSessionId(first.page);
  const secondId = workbenchSessionId(second.page);
  assert.notEqual(firstId, secondId);
  assert.match(firstId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);

  await solveWorkbenchChallenge(first.page);
  await solveWorkbenchChallenge(second.page);
  await sendWorkbenchText(first.page, FIRST);
  await sendWorkbenchText(second.page, FIRST);
  await expect(first.page.getByText(FOX)).toBeVisible({ timeout: 45_000 });
  await expect(second.page.getByText(FOX)).toBeVisible({ timeout: 45_000 });
  assert.equal(first.traffic.chatPosts.length, 1);
  assert.equal(second.traffic.chatPosts.length, 1);
});

void test("the directory handoff's immediate swap succeeds with zero intervening text turns", { timeout: 240_000 }, async (context) => {
  const gateway = await gatewayWorker(context, "host-integration-settlement");
  const url = await nativeWebServer(context, await gateway.worker.ready);
  const { page, traffic } = await nativeWorkbenchPage(context, url, PLANNED_ENTRY);

  /* Devin thread 3's production shape: the visitor lands on /chat straight
   * from the bangumi directory, the session-scoped plan records the draft on
   * mount, and the very first interaction — the swap — finds the stored
   * draft instead of rolling back. */
  await expect(page.getByText("宇治橋").first()).toBeVisible({ timeout: 45_000 });
  assert.equal(traffic.chatPosts.length, 0);

  /* The compact Act 2 rows keep swap candidates inside a closed-by-default
   * drawer: open the first stop's toggle, then click the visible candidate
   * chip inside the draft pane (the map's hidden nav list is never the target). */
  const draft = page.locator("#workbench-pane-draft");
  const firstRow = draft.locator("li").filter({ hasText: "宇治橋" }).first();
  await firstRow.locator("button[aria-expanded]").click();
  const swapChip = draft.getByRole("button", { name: /宇治上神社/ }).first();
  await expect(swapChip).toBeVisible({ timeout: 15_000 });
  const swap = page.waitForResponse((response) => response.url().endsWith("/v1/v2/itinerary/swap") && response.status() === 200);
  await swapChip.click();
  const swapResponse = await swap;
  /* HTTP 200 is not the proof — the v2 swap door answers 200 for a typed
   * ROLLBACK too (the pre-r9 bug this case guards). The body must carry the
   * real outcome, the replacement must render as the active stop, and no
   * error strip may surface anywhere. */
  const body = await swapResponse.json() as { outcome?: unknown };
  assert.equal(body.outcome, "swapped", `the immediate swap lands as a real swap, got ${JSON.stringify(body)}`);
  await expect(page.getByText("宇治上神社").first()).toBeVisible({ timeout: 15_000 });
  await expect(errorGuidance(page)).toHaveCount(0);
  assert.equal(traffic.chatPosts.length, 0);
});
