import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { historyReplayCopy } from "../../apps/web/src/features/chat/history-replay-copy";
import { waitingCopy } from "../../apps/web/src/features/chat/waiting-copy";
import type { Locale } from "../../apps/web/src/i18n/locales";
import type { AnonymousVisitor } from "./anonymous-visitor";
import { SSE_HEADERS, chatStreamRecording } from "./chat-stream";
import { messagesRoute } from "./conversation-routes";

/** Everything the chat page can say between its header and its input box, and how
 *  to bring each one up beside a conversation it has to line up with. */
export interface ChatNotice {
  readonly name: string;
  readonly stage: (page: Page, visitor: AnonymousVisitor) => Promise<void>;
  readonly locate: (page: Page, locale: Locale) => Locator;
}

const QUESTION = "看看《你的名字。》的取景地";
const ROUTE_REQUEST = "帮我排一条路线";
const SESSION = "s-notices";
const RESETS_AT = "2099-01-01T00:00:00Z";
type Answer = (route: Route) => Promise<void>;

const stream = (body: string): Answer => (route) => route.fulfill({ status: 200, headers: SSE_HEADERS, body });
const silence: Answer = () => Promise.resolve();
const answered = stream(chatStreamRecording("search"));

function refusal(status: number, code: string): Answer {
  return (route) => route.fulfill({ status, json: { error: { code, message: "refused" } } });
}

/** A daily limit, which also names the way on and when the allowance returns. */
function dailyLimit(code: string, action: "login" | "byok"): Answer {
  return (route) => route.fulfill({ status: 403, json: { error: { code, message: "spent", action, data: { quota_resets_at: RESETS_AT } } } });
}

/** A turn that searched, then ended without an answer. */
export function endedTurn(errorText: string): string {
  const recording = chatStreamRecording("search");
  const searched = recording.slice(0, recording.indexOf('data: {"type":"data-response"'));
  return `${searched}data: ${JSON.stringify({ type: "error", errorText })}\n\ndata: [DONE]\n\n`;
}

async function say(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox").fill(text);
  await page.getByRole("textbox").press("Enter");
}

/** A first question, answered by `answer`. */
function asked(answer: Answer): ChatNotice["stage"] {
  return async (page, visitor) => {
    await page.route("**/v1/chat", answer);
    await visitor.enterChat();
    await say(page, QUESTION);
  };
}

async function askedForRoute(page: Page, visitor: AnonymousVisitor): Promise<void> {
  await asked(answered)(page, visitor);
  await page.locator(".chat-settled").waitFor();
  await say(page, ROUTE_REQUEST);
}

const savedConversation: Answer = (route) => route.fulfill({ json: {
  messages: [
    { role: "user", content: QUESTION, created_at: "2026-08-01T00:00:00Z", response_data: null },
    { role: "assistant", content: "须贺神社的台阶就在四谷。", created_at: "2026-08-01T00:00:01Z", response_data: null },
  ],
  revision: 0, next_offset: null,
} });

/** A return to a saved conversation, whose last turn the host still streams. */
function returned(history: Answer, probeStatus?: number): ChatNotice["stage"] {
  return async (page, visitor) => {
    await page.route(messagesRoute(SESSION), history);
    await page.route(`**/v1/conversations/${SESSION}/stream*`, answered);
    await visitor.enterChat(`/chat?session=${SESSION}`, probeStatus);
  };
}

/** Longer than any wait between the history read's automatic retries. */
const PAST_RETRY_MS = 10_000;

/** A failed history read is announced once its automatic retries are spent; the page's clock is run past them. */
async function returnedToFailedHistory(page: Page, visitor: AnonymousVisitor): Promise<void> {
  await page.clock.install();
  await returned((route) => route.fulfill({ status: 500 }))(page, visitor);
  await expect(async () => {
    await page.clock.fastForward(PAST_RETRY_MS);
    expect(await historyFailure(page, "ja").count()).toBe(1);
  }).toPass();
}

const at = (selector: string): ChatNotice["locate"] => (page) => page.locator(selector);
const strip = (state: string) => at(`.chat-interruption[data-state="${state}"]`);

/** The conversation's own region: where its rows, its loading note and its
 * failure alert all render, labelled by the localized heading. */
const conversation = (page: Page, locale: Locale): Locator =>
  page.getByRole("region", { name: historyReplayCopy(locale).heading });

/** The restore failure, inside the conversation: the only alert the
 * conversation region owns, never the page-level reachability banner. */
const historyFailure = (page: Page, locale: Locale): Locator =>
  conversation(page, locale).getByRole("alert");

export const CHAT_NOTICES: readonly ChatNotice[] = [
  { name: "server unreachable", stage: returned(savedConversation, 503), locate: at(".chat-error-banner") },
  { name: "history failed", stage: returnedToFailedHistory, locate: historyFailure },
  { name: "history loading", stage: returned(silence), locate: (page, locale) => conversation(page, locale).getByRole("status").filter({ hasText: historyReplayCopy(locale).loading }) },
  { name: "previous conversation", stage: returned(savedConversation), locate: (page, locale) => page.getByText(historyReplayCopy(locale).heading, { exact: true }) },
  { name: "waiting for a reply", stage: asked(silence), locate: (page, locale) => page.getByRole("status").filter({ hasText: waitingCopy(locale).label }) },
  { name: "departure question", stage: askedForRoute, locate: at(".chat-departure") },
  { name: "connection dropped", stage: asked((route) => route.abort("connectionreset")), locate: strip("D4") },
  { name: "turn ended early", stage: asked(stream(endedTurn("internal_error"))), locate: strip("D18") },
  { name: "timed out", stage: asked(stream(endedTurn("deadline_exceeded"))), locate: at(".chat-interruption") },
  { name: "session expired", stage: asked(refusal(401, "unauthorized")), locate: at(".chat-session-expired") },
  { name: "rate limited", stage: asked(refusal(429, "rate_limited")), locate: strip("D10") },
  { name: "guest budget spent", stage: asked(dailyLimit("anon_budget_exhausted", "login")), locate: at(".chat-budget-exhausted") },
  { name: "guest messages spent", stage: asked(dailyLimit("anon_quota_exhausted", "login")), locate: at(".chat-quota-exhausted") },
  { name: "own key needs an account", stage: asked(refusal(403, "byok_requires_login")), locate: at(".chat-byok-gate") },
  { name: "own key refused", stage: asked(refusal(403, "byok_credential_rejected")), locate: at(".chat-byok-rejected") },
  { name: "previous message in progress", stage: asked(refusal(409, "turn_in_flight")), locate: strip("D15") },
  { name: "conversation changed", stage: asked(refusal(409, "stale_revision")), locate: strip("D16") },
  { name: "previous step failed", stage: asked(refusal(409, "turn_failed")), locate: strip("D17") },
  { name: "unexpected error", stage: asked(refusal(500, "internal_error")), locate: strip("D18") },
  { name: "member messages spent", stage: asked(dailyLimit("user_quota_exhausted", "byok")), locate: at('.chat-user-limit[data-state="D19"]') },
  { name: "member budget spent", stage: asked(dailyLimit("user_budget_exhausted", "byok")), locate: at('.chat-user-limit[data-state="D20"]') },
];
