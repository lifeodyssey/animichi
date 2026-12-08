import test from "node:test";
import { expect, type Page } from "@playwright/test";
import { nativeWebServer } from "../../../apps/web/tests/native-server.ts";
import { nativeRecoveryPage, submitNativeChat } from "../../../e2e/native-recovery-driver.ts";
import { solveTurnstileEntry } from "../../../e2e/helpers/turnstile.ts";
import { defaultWorker, respondCompletion } from "./default-worker.ts";
import { operationToolsNetwork } from "./operation-tools-fixture.ts";

// SUT: a conversation read back after a reload, from the host's own history to
// the page. Only the model and the catalog are scripted.

const SETTLED_MS = 30_000;

/** The questions and the answers; the newest turn's answer sits in a card of its own. */
async function expectConversation(page: Page) {
  for (const text of ["Find the pilgrimage places", "Finished", "And which is the nearest?", "Hello from the native host"]) {
    await expect(page.locator(".chat-message").getByText(text, { exact: true })).toHaveCount(1, { timeout: SETTLED_MS });
  }
}

void test("two turns that called tools read the same after a reload", { timeout: 180_000 }, async (context) => {
  const tools = operationToolsNetwork(false), asked: number[] = [];
  const native = await defaultWorker(context, {}, { catalog: tools.catalog, model: (request) => asked.push(1) <= 2 ? tools.model(request) : respondCompletion() });
  const page = await nativeRecoveryPage(context, await nativeWebServer(context, await native.worker.ready));
  await submitNativeChat(page);
  await expect(page.locator(".chat-settled")).toBeVisible({ timeout: SETTLED_MS });
  await page.getByRole("textbox").fill("And which is the nearest?");
  await page.getByRole("textbox").press("Enter");
  await expectConversation(page);
  await page.reload();
  await solveTurnstileEntry(page);
  await expectConversation(page);
  await expect(page.locator("main")).not.toContainText(/tool_calls|search_bangumi|\{"/);
});
