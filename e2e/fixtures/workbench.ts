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
 * There is no Turnstile gate and no /healthz probe on this surface: entering
 * the workbench is a plain navigation plus waiting for the replay stream
 * request, which fires only once the client runtime has mounted.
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

  /** The replay stream the mount opens: the production fresh-session replay
   *  is a single inert `fox_stage recognizing` frame, then the response ends. */
  async stubReplayStream(extraFrames: readonly unknown[] = []): Promise<void> {
    await this.#page.route("**/v1/v2/sessions/*/stream", (route) =>
      route.fulfill({
        status: 200,
        headers: WORKBENCH_SSE_HEADERS,
        body: sseBody([{ type: "fox_stage", stage: "recognizing" }, ...extraFrames]),
      }),
    );
  }

  /** Answer every visitor turn with the same SSE part list. */
  async stubTurnAnswers(parts: readonly unknown[]): Promise<void> {
    await this.#page.route("**/v1/v2/sessions/*/messages", (route) =>
      route.fulfill({ status: 200, headers: WORKBENCH_SSE_HEADERS, body: sseBody(parts) }),
    );
  }

  /** Load `/chat` hermetically and wait until the client runtime has mounted —
   *  the replay stream request is the proof, exactly as `/healthz` was before. */
  async enterWorkbench(path = "/chat"): Promise<void> {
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
    await use(new WorkbenchVisitor(page));
  },
});

export { expect };
