import { expect, test as base, type Page } from "@playwright/test";

/**
 * The hermetic transport of the v4 `/chat` workbench (FE-T3A). The v1 chat
 * page is gone: the workbench speaks the v2 session protocol —
 *
 *   GET  /v1/v2/sessions/:id/stream      (the replay stream, opened on mount)
 *   POST /v1/v2/sessions/:id/messages    (one visitor turn; the SSE answer)
 *   GET  /v1/v2/auth/status              (signed-in posture for the save flow)
 *   POST /v1/v2/itinerary/plan           (guest planning)
 *   POST /v1/v2/screenshots/recognize    (screenshot recognition)
 *   POST /v1/v2/guest/claim              (deferred-save claim)
 *   POST /v1/users/saved-routes          (the save itself)
 *
 * Text turns ride `POST /v1/chat` (the production agent tier): the fixture
 * scripts its UIMessage SSE answer, which the workbench translates back into
 * the v2 parts — fox stages, assistant text, drafts — these specs assert on.
 * There is no /healthz probe on this surface: entering the workbench is a
 * plain navigation plus waiting for the replay stream request, which fires
 * only once the client runtime has mounted. The anonymous challenge mounts
 * but interaction-only stays invisible in a hermetic lane.
 */

export const WORKBENCH_SSE_HEADERS = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-store",
};

/** One `data:` frame plus the blank-line separator the edge's framing uses. */
export function sseFrame(part: unknown): string {
  return `data: ${JSON.stringify(part)}\n\n`;
}

export function sseBody(parts: readonly unknown[]): string {
  return parts.map((part) => sseFrame(part)).join("");
}

/** One `data:` frame of a UIMessage chunk, in the format `POST /v1/chat` answers. */
export function uiMessageStream(chunks: readonly unknown[]): string {
  return chunks.map((chunk) => sseFrame(chunk)).join("") + "data: [DONE]\n\n";
}

/** A realistic production answer: the respond envelope the agent emits for a general_qa reply. */
export const FOX_QA_ANSWER = { intent: "general_qa", message: "宇治は『響け！ユーフォニアム』の舞台です。宇治橋から歩きましょう。" };

/** The UIMessage chunks of one answered general_qa turn. */
export function agentQaChunks(): readonly unknown[] {
  return [{ type: "data-response", id: "response", data: FOX_QA_ANSWER }];
}

/** The UIMessage chunks of one planning turn: the itinerary the fox built —
 *  the workbench plans it through the session-scoped door, which is where
 *  the fixture's replay-stream wildcard answers the draft frames. */
export function agentItineraryChunks(pointIds: readonly string[]): readonly unknown[] {
  return [{ type: "data-response", id: "response", data: { intent: "plan_route", data: { itinerary: { ordered_points: [...pointIds] } } } }];
}

/** The UIMessage chunks of one failed turn: the in-band error chunk the
 *  agent emits when its upstream died. */
export function agentErrorChunks(): readonly unknown[] {
  return [{ type: "error", errorText: "upstream error" }];
}

function clarifyCandidatesOf(choices: readonly unknown[]): readonly unknown[] {
  return choices.map((choice) => {
    const chip = choice as { id: string; label: string };
    return { id: chip.id, title: chip.label };
  });
}

function clarifyChunksOf(block: { question?: string; choices?: readonly unknown[] }): readonly unknown[] {
  const data = { intent: "clarify", message: block.question ?? "", data: { candidates: clarifyCandidatesOf(block.choices ?? []) } };
  return [{ type: "data-response", id: "response", data }];
}

function microBlockChunksOf(block: { kind?: string; question?: string; choices?: readonly unknown[] } | undefined): readonly unknown[] {
  if (block?.kind !== "ClarifyChoiceChips") return [];
  return clarifyChunksOf(block);
}

/** The UIMessage chunks one v2 stream part corresponds to in the agent's
 *  answer format — the fixture's translation layer, mirroring the edge
 *  adapter's inverse. */
export function agentChunksForPart(part: unknown): readonly unknown[] {
  if (typeof part !== "object" || part === null || !("type" in part)) return [];
  const typed = part as { type: string; message?: string; block?: { kind?: string; question?: string; choices?: readonly unknown[] } };
  if (typed.type === "session_error") return [{ type: "error", errorText: typed.message ?? "upstream error" }];
  if (typed.type === "micro_block") return microBlockChunksOf(typed.block);
  if (typed.type === "itinerary_draft") return agentItineraryChunks(["p1", "p2"]);
  return [];
}

const UJI_BRIDGE = { id: "p1", name: "宇治橋", bangumi_id: "eupho", screenshot_url: "https://image.anitabi.cn/u.jpg", latitude: 34.891, longitude: 135.807 };
const UJI_SHRINE = { id: "p2", name: "宇治神社", bangumi_id: "eupho", screenshot_url: "https://image.anitabi.cn/u2.jpg", latitude: 34.892, longitude: 135.808 };
const DURATION = { transitMinutes: 12, walkMinutes: 9, dwellMinutes: 40 };

/** The two-stop Uji draft the fox's answer carries in these specs. */
export const UJI_DRAFT = {
  type: "itinerary_draft",
  draftId: "draft-e2e",
  stops: [
    { group: { groupId: "g1", anchorPointId: "p1", points: [UJI_BRIDGE, UJI_SHRINE], swapCandidates: [UJI_SHRINE] }, duration: DURATION },
  ],
  duration: DURATION,
  totalPointCount: 2,
};

/** The clarify chips micro-block the fox sends when it needs a choice. */
export const CLARIFY_BLOCK = {
  type: "micro_block",
  block: {
    kind: "ClarifyChoiceChips",
    question: "どちらの日程にしましょう？",
    choices: [
      { id: "sat", label: "土曜日" },
      { id: "sun", label: "日曜日" },
    ],
  },
};

export class WorkbenchVisitor {
  readonly #page: Page;

  constructor(page: Page) {
    this.#page = page;
  }

  /** The auth SDK's session probe answers 401: the page reads as signed out. */
  async stubSignedOutSession(): Promise<void> {
    await this.#page.route("**/api/auth/get-session", (route) =>
      route.fulfill({ status: 401, json: { error: "no session" } }),
    );
  }

  /** The workbench's own auth probe: anonymous unless the spec says signed in. */
  async stubAuthStatus(signedIn = false): Promise<void> {
    await this.#page.route("**/v1/v2/auth/status", (route) =>
      route.fulfill({
        json: signedIn ? { status: "signed_in", accountId: "e2e-account" } : { status: "signed_out" },
      }),
    );
  }

  /** The session stream door, for both verbs: GET is the replay the mount
   *  opens (a single inert `fox_stage recognizing` frame, then the response
   *  ends — the production fresh-session replay), and POST is the planning
   *  write the agent-itinerary chain and the directory handoff make, which
   *  the edge answers with the planned draft frames. */
  async stubReplayStream(extraFrames: readonly unknown[] = []): Promise<void> {
    await this.#page.route("**/v1/v2/sessions/*/stream", (route) => {
      if (route.request().method() === "POST") {
        return route.fulfill({ status: 200, headers: WORKBENCH_SSE_HEADERS, body: sseBody([{ type: "fox_stage", stage: "planning" }, UJI_DRAFT]) });
      }
      return route.fulfill({
        status: 200,
        headers: WORKBENCH_SSE_HEADERS,
        body: sseBody([{ type: "fox_stage", stage: "recognizing" }, ...extraFrames]),
      });
    });
  }

  /** Answer every visitor turn with the same outcome, expressed the way the
   *  production agent answers: v2 stream parts are translated into the
   *  UIMessage chunks the turn would have produced — a session_error is the
   *  in-band error chunk, a clarify micro-block the clarify envelope, and an
   *  itinerary_draft the plan envelope whose points the session-scoped door
   *  then plans into the recorded draft. */
  async stubTurnAnswers(parts: readonly unknown[]): Promise<void> {
    await this.stubAgentChat(parts.flatMap(agentChunksForPart));
  }

  /** The production agent turn: every `POST /v1/chat` answers the same
   *  UIMessage stream — text deltas, data parts, tool badges — which the
   *  workbench translates into v2 stream parts on the live queue. */
  async stubAgentChat(chunks: readonly unknown[]): Promise<void> {
    await this.#page.route("**/v1/chat", (route) =>
      route.fulfill({ status: 200, headers: WORKBENCH_SSE_HEADERS, body: uiMessageStream(chunks) }),
    );
  }

  /** The Turnstile SDK, stubbed the way the hermetic lane needs it: the
   *  widget "solves" itself the instant it renders, so the challenge seam
   *  arms and the held-token headers flow without any of the specs paying
   *  the real `TURNSTILE_WAIT_MS` (15s!) per send. The solve is honest —
   *  it goes through the same `options.callback` the vendor would invoke. */
  async stubSelfSolvingTurnstile(): Promise<void> {
    await this.#page.route("https://challenges.cloudflare.com/**", (route) => route.fulfill({
      contentType: "application/javascript",
      body: "window.turnstile = { render: (el, options) => { setTimeout(() => options.callback('e2e-turnstile-token'), 0); return 'e2e-widget'; }, reset: () => {}, remove: () => {} };",
    }));
  }

  /** Load `/chat` hermetically and wait until the client runtime has mounted —
   *  the replay stream request is the proof, exactly as `/healthz` was before. */
  async enterWorkbench(path = "/chat"): Promise<void> {
    await this.stubSelfSolvingTurnstile();
    await this.stubSignedOutSession();
    await this.stubAuthStatus();
    await this.stubReplayStream();
    const mounted = this.#page.waitForResponse((response) => response.url().includes("/v1/v2/sessions/") && response.url().endsWith("/stream"));
    await this.#page.goto(path);
    await mounted;
    await expect(this.#page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first()).toBeVisible();
  }
}

/** Type a message into the composer and send it with Enter. */
export async function sendWorkbenchMessage(page: Page, text: string): Promise<void> {
  const input = page.getByRole("textbox", { name: /キツネ|狐狸|fox/u }).first();
  await input.fill(text);
  await input.press("Enter");
}

export const test = base.extend<{ workbenchVisitor: WorkbenchVisitor }>({
  workbenchVisitor: async ({ page }, use) => {
    /* The default agent answer is registered BEFORE anything the spec adds:
     * Playwright matches the most recently registered route first, so every
     * spec's own `/v1/chat` route shadows this one instead of the reverse. */
    const visitor = new WorkbenchVisitor(page);
    await visitor.stubAgentChat(agentQaChunks());
    await use(visitor);
  },
});

export { expect };
