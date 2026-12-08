import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { expect, type Page } from "@playwright/test";
import { nativeWebServer } from "../../../apps/web/tests/native-server.ts";
import { nativeRecoveryPage, submitNativeChat } from "../../../e2e/native-recovery-driver.ts";
import { solveTurnstileEntry } from "../../../e2e/helpers/turnstile.ts";
import { defaultWorker } from "./default-worker.ts";

// SUT: what a visitor reads when their turn ends without an answer. The turn's
// budget, its recorded reason, the stream and the page are all the real ones;
// only the model provider is scripted, and it never answers.

/** Long enough for the host to reach its first model request on a loaded runner, short enough not to wait out 100 s. */
const DEADLINE_MS = 5_000;
const ENDING_MS = 45_000;

/** The visitor's line to the app; cutting it drops every open connection and refuses the next one. */
async function visitorLine(context: TestContext, app: URL) {
  const open = new Set<Socket>();
  const line = createServer((visitor) => {
    const server = connect(Number(app.port), app.hostname);
    for (const socket of [visitor, server]) open.add(socket.on("error", () => { socket.destroy(); }));
    visitor.pipe(server).pipe(visitor);
  }).listen(0, "127.0.0.1");
  const cut = () => { line.close(); open.forEach((socket) => { socket.destroy(); }); };
  context.after(cut);
  await once(line, "listening");
  return { url: `http://127.0.0.1:${String((line.address() as AddressInfo).port)}/`, cut };
}

async function unansweredTurn(context: TestContext, bindings: Record<string, string> = {}) {
  const left = Promise.withResolvers<Response>();
  context.after(() => { left.resolve(new Response(null, { status: 503 })); });
  const native = await defaultWorker(context, bindings, { model: () => left.promise });
  const line = await visitorLine(context, new URL(await nativeWebServer(context, await native.worker.ready)));
  const page = await nativeRecoveryPage(context, line.url);
  await submitNativeChat(page);
  return { page, line };
}

async function expectEnding(page: Page, state: "D4" | "D5", sentence: string) {
  const notice = page.locator(".chat-interruption");
  await expect(notice).toHaveAttribute("data-state", state, { timeout: ENDING_MS });
  await expect(notice).toContainText(sentence);
}

void test("a turn the host ends at its deadline reads as a timeout, then and on return", { timeout: 180_000 }, async (context) => {
  const { page } = await unansweredTurn(context, { TEST_TURN_DEADLINE_MS: String(DEADLINE_MS) });
  await expectEnding(page, "D5", "This reply timed out");
  await page.reload();
  await solveTurnstileEntry(page);
  await expectEnding(page, "D5", "This reply timed out");
});

void test("a connection lost mid-turn still reads as a dropped connection", { timeout: 180_000 }, async (context) => {
  const { page, line } = await unansweredTurn(context);
  line.cut();
  await expectEnding(page, "D4", "The connection dropped");
});
