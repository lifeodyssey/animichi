/** @vitest-environment jsdom */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { chatStreamFixture, mapFinalFrameData } from "../../msw/chat-stream-base";
import { sseResponse } from "../../msw/chat-sse";
import { chatNavigationProduction, chatSearch } from "./_chat-page";
import { ask } from "./_clarify-page-live";
import { setLanguages } from "../_i18n";

/**
 * The browser-lane repro: a brand-new empty draft conversation posts its first
 * question and receives the REAL recorded clarify stream VERBATIM — with the
 * `content-type` / `x-vercel-ai-ui-message-stream` headers the recording
 * carries and NOTHING else: no `x-operation-id`, no `start.messageId`. The
 * card the page itself just opened must still be clickable, because a stream
 * answering this page's own POST is fresh by construction. A 409 on the pick
 * re-arms the very same card so the retry rides the same idempotency key.
 */

function haruhiCandidates(): Record<string, unknown>[] {
  return [
    { id: "115908", title: "涼宮ハルヒの憂鬱", title_cn: "凉宫春日的忧郁" },
    { id: "117696", title: "長門有希ちゃんの消失" },
  ];
}

/** The recording verbatim, except the offer the upstream resolve produced:
 * real candidate titles and the open clarification id — the same shape the
 * browser lane patches onto this very recording. */
function liveClarifyStream(): string {
  return chatStreamFixture("clarify")
    .split("\n")
    .map((line) => mapFinalFrameData(line, (data) => ({
      ...data,
      data: { ...(data.data as Record<string, unknown>), clarification_id: 4, candidates: haruhiCandidates() },
    })))
    .join("\n");
}

/** The deterministic search answer a successful pick streams back. */
function pickResultStream(): string {
  return chatStreamFixture("search");
}

interface RecordedPost {
  readonly body: {
    readonly selected_candidate_ids?: readonly string[];
    readonly clarification_id?: number | null;
  };
  readonly turnId: string | null;
}

beforeEach(() => { setLanguages(["ja"]); });
afterEach(() => { document.body.innerHTML = ""; });

/* The verbatim recording keeps the candidate's `title_cn` on the wire (the
 * structured lane drops it), so the rendered option's accessible name is
 * the bilingual form — exactly what the browser lane clicks. */
const HARUHI_OPTION = "涼宮ハルヒの憂鬱(凉宫春日的忧郁)";

function candidateButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: HARUHI_OPTION });
}

describe("a live clarify stream without server operation identity", () => {
  it("arms the fresh card, submits the structured pick, and re-arms after a 409", async () => {
    const posts: RecordedPost[] = [];
    let answeredFirst = false;
    let conflicted = false;
    server.use(http.post(CHAT_URL, async ({ request }) => {
      const body = await request.clone().json() as RecordedPost["body"];
      posts.push({ body, turnId: request.headers.get("x-turn-id") });
      if (body.clarification_id !== undefined) {
        if (!conflicted) { conflicted = true; return HttpResponse.json({ error: { code: "turn_in_flight", message: "busy" } }, { status: 409 }); }
        return sseResponse(pickResultStream());
      }
      if (answeredFirst) return HttpResponse.json({ error: "unscripted question" }, { status: 500 });
      answeredFirst = true;
      return sseResponse(liveClarifyStream());
    }));
    chatNavigationProduction(chatSearch()).mount();
    await ask("ハルヒの聖地");
    /* The card this page's own POST streamed is fresh: clickable at once. */
    await waitFor(() => { expect(candidateButton().disabled).toBe(false); }, { timeout: 10_000 });
    fireEvent.click(candidateButton());
    await waitFor(() => {
      const pick = posts.find((post) => post.body.clarification_id !== undefined);
      expect(pick?.body.selected_candidate_ids).toEqual(["115908"]);
      expect(pick?.body.clarification_id).toBe(4);
    }, { timeout: 10_000 });
    /* The 409 rejects the pick: the same card re-arms for the visitor. */
    await waitFor(() => { expect(candidateButton().disabled).toBe(false); }, { timeout: 10_000 });
    fireEvent.click(candidateButton());
    await waitFor(() => {
      const retries = posts.filter((post) => post.body.clarification_id !== undefined);
      expect(retries).toHaveLength(2);
      expect(retries.at(-1)?.body.selected_candidate_ids).toEqual(["115908"]);
    }, { timeout: 10_000 });
  }, 30_000);
});
