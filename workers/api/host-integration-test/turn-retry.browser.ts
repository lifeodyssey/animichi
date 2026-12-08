import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { expect, type Page } from "@playwright/test";
import { nativeWebServer } from "../../../apps/web/tests/native-server.ts";
import { nativeRecoveryPage, secondNativeTab, submitNativeChat } from "../../../e2e/native-recovery-driver.ts";
import { solveTurnstileEntry } from "../../../e2e/helpers/turnstile.ts";
import { defaultWorker, respondCompletion } from "./default-worker.ts";
import { pool } from "./postgres.ts";
import { visitorLine } from "./visitor-line.ts";

// SUT: "Try again", from the button to what the host runs and charges for. The
// page, the host and its database are the real ones; only the model is scripted.

const QUESTION = "Find the pilgrimage places", ANSWER = "Hello from the native host";
/** Long enough for the host to reach its model on a loaded runner, short enough not to wait out 100 s. */
const DEADLINE_MS = 8_000;
const ENDING_MS = 45_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

type Model = (request: Request) => Response | Promise<Response>;

async function visit(context: TestContext, model: Model, bindings: Record<string, string> = {}) {
  const native = await defaultWorker(context, bindings, { model });
  const line = await visitorLine(context, new URL(await nativeWebServer(context, await native.worker.ready)));
  const page = await nativeRecoveryPage(context, line.url);
  const posts: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && request.url().endsWith("/v1/chat")) posts.push(request.url()); });
  return { native, line, page, posts };
}

const notice = (page: Page, state: string) => page.locator(`.chat-interruption[data-state="${state}"]`);
const bubbles = (page: Page) => page.locator(".chat-message--user").getByText(QUESTION, { exact: true });

async function tryAgain(page: Page, state: string) {
  await expect(notice(page, state)).toBeVisible({ timeout: ENDING_MS });
  await page.locator(".chat-interruption__retry").click();
}

async function expectAnswered(page: Page) {
  await expect(page.getByText(ANSWER, { exact: true })).toHaveCount(1, { timeout: ENDING_MS });
  await expect(page.locator(".chat-interruption")).toHaveCount(0);
  await expect(bubbles(page)).toHaveCount(1);
  await expect(page.getByRole("textbox")).toHaveValue("");
}

async function admitted(): Promise<number> {
  return (await pool.query("SELECT 1 FROM agent_admissions")).rowCount ?? 0;
}

async function charged(): Promise<string | undefined> {
  return (await pool.query<{ count: string }>("SELECT message_count::text AS count FROM anon_daily_message_count")).rows[0]?.count;
}

void test("a question that timed out is asked again, and answered", { timeout: 180_000 }, async (context) => {
  const left = Promise.withResolvers<Response>();
  context.after(() => { left.resolve(new Response(null, { status: 503 })); });
  const asked: number[] = [];
  const { page, posts } = await visit(context, () => asked.push(1) === 1 ? left.promise : respondCompletion(), { TEST_TURN_DEADLINE_MS: String(DEADLINE_MS) });
  await submitNativeChat(page);
  await tryAgain(page, "D5");
  await expectAnswered(page);
  assert.equal(posts.length, 2);
  assert.equal(asked.length, 2);
  assert.equal(await admitted(), 2);
});

void test("a timed-out question retried in two tabs runs again once, and both show that answer", { timeout: 180_000 }, async (context) => {
  const left = Promise.withResolvers<Response>();
  context.after(() => { left.resolve(new Response(null, { status: 503 })); });
  const asked: number[] = [];
  const bindings = { TEST_TURN_DEADLINE_MS: String(DEADLINE_MS), ANON_DAILY_MESSAGE_QUOTA: "5" };
  const { page } = await visit(context, () => asked.push(1) === 1 ? left.promise : respondCompletion(), bindings);
  await submitNativeChat(page);
  await expect(notice(page, "D5")).toBeVisible({ timeout: ENDING_MS });
  const otherTab = await secondNativeTab(page);
  await expect(notice(otherTab, "D5")).toBeVisible({ timeout: ENDING_MS });
  await tryAgain(page, "D5");
  await expectAnswered(page);
  await tryAgain(otherTab, "D5");
  await expectAnswered(otherTab);
  // One message for the turn that timed out, which keeps it, and one for its only retry.
  assert.deepEqual({ asked: asked.length, admitted: await admitted(), charged: await charged() }, { asked: 2, admitted: 2, charged: "2" });
});

void test("a retry refused for the day goes through the day after", { timeout: 180_000 }, async (context) => {
  const left = Promise.withResolvers<Response>();
  context.after(() => { left.resolve(new Response(null, { status: 503 })); });
  const asked: number[] = [];
  const bindings = { TEST_TURN_DEADLINE_MS: String(DEADLINE_MS), ANON_DAILY_MESSAGE_QUOTA: "1" };
  const { page } = await visit(context, () => asked.push(1) === 1 ? left.promise : respondCompletion(), bindings);
  await submitNativeChat(page);
  await tryAgain(page, "D5");
  await expect(page.locator(".chat-quota-exhausted")).toBeVisible();
  await pool.query("DELETE FROM anon_daily_message_count");
  await page.clock.setFixedTime(Date.now() + DAY_MS);
  await page.reload();
  await solveTurnstileEntry(page);
  await tryAgain(page, "D5");
  await expectAnswered(page);
  assert.equal(asked.length, 2);
});

void test("an answer cut off by the connection is read on, not asked for again", { timeout: 180_000 }, async (context) => {
  const reply = Promise.withResolvers<Response>();
  context.after(() => { reply.resolve(respondCompletion()); });
  const { native, line, page, posts } = await visit(context, () => reply.promise);
  await submitNativeChat(page);
  line.dropTurn();
  await expect(notice(page, "D4")).toBeVisible({ timeout: ENDING_MS });
  reply.resolve(respondCompletion());
  await tryAgain(page, "D4");
  await expectAnswered(page);
  assert.equal(posts.length, 1);
  assert.equal(native.requests.length, 1);
  assert.equal(await charged(), "1");
});

void test("a question the host received, and the page heard nothing of, runs once and is charged once", { timeout: 180_000 }, async (context) => {
  const { native, page, posts } = await visit(context, respondCompletion);
  await page.route("**/v1/chat", async (route) => { await route.fetch(); await route.abort("connectionreset"); }, { times: 1 });
  await page.getByRole("textbox").fill(QUESTION);
  await page.getByRole("textbox").press("Enter");
  await tryAgain(page, "D4");
  await expectAnswered(page);
  assert.equal(posts.length, 2);
  assert.equal(native.requests.length, 1);
  assert.equal(await admitted(), 1);
  assert.equal(await charged(), "1");
});
