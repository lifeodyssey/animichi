import { http, HttpResponse } from "msw";
import { recordingHead, streamText, CHAT_URL } from "./chat-stream-base";
import { SSE_HEADERS } from "./chat-sse";
import { server } from "./node";

/** A saved conversation, for the cases that come back to one. */
export const SCRIPTED_SESSION = "01992000-0000-7000-8000-000000000007";
const RECORDED_ANSWER = "宇治の聖地を2件、徒歩ルートにまとめました。";

/** An answer is given inside the conversation the request named, as the host gives it. */
type Answer = (sessionId: string) => Response;

interface SentBody {
  readonly messages: readonly { readonly role: string; readonly parts: readonly { readonly text?: string }[] }[];
  readonly origin_lat?: number;
  readonly origin_lng?: number;
}

/** One turn as the chat endpoint received it. */
export interface PostedTurn {
  readonly session: string | null;
  readonly turn: string | null;
  readonly text: string;
  readonly origin: readonly (number | undefined)[];
}

async function postedTurn(request: Request): Promise<PostedTurn> {
  const body = await request.json() as SentBody;
  const asked = body.messages.filter((message) => message.role === "user").at(-1);
  const text = (asked?.parts ?? []).map((part) => part.text ?? "").join("");
  return { session: request.headers.get("x-session-id"), turn: request.headers.get("x-turn-id"), text, origin: [body.origin_lat, body.origin_lng] };
}

/** The host took the turn: from here on the page knows which operation holds it. */
function taken(body: BodyInit, sessionId: string, operationId: string): Response {
  return new HttpResponse(body, { headers: { ...SSE_HEADERS, "x-session-id": sessionId, "x-operation-id": operationId } });
}

function droppedAfter(head: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(head));
      controller.error(new TypeError("network error"));
    },
  });
}

export const neverArrived: Answer = () => HttpResponse.error();
export const refusedWith = (status: number, code = "refused"): Answer => () => HttpResponse.json({ error: { code, message: code } }, { status });
export const answeredWith = (text: string, operationId: string): Answer => (sessionId) =>
  taken(streamText("search", { sessionId }).replace(RECORDED_ANSWER, text), sessionId, operationId);
export const droppedMidway = (operationId: string): Answer => (sessionId) => taken(droppedAfter(recordingHead("search")), sessionId, operationId);
/** The turn's stream ends with the error text the host chose for it. */
export const endedWith = (errorText: string, operationId: string): Answer => (sessionId) => {
  const frames = [{ type: "start", messageId: operationId }, { type: "start-step" }, { type: "error", errorText }];
  return taken(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""), sessionId, operationId);
};

/** A chat endpoint that gives each posted turn the next answer, and every read of the conversation's stream `onRead`. */
export function scriptedChat(answers: readonly Answer[], onRead: Answer = () => new HttpResponse(null, { status: 204 })) {
  const posts: PostedTurn[] = [], reads: (string | null)[] = [];
  const unscripted: Answer = () => new HttpResponse("unscripted turn", { status: 500 });
  server.use(
    http.post(CHAT_URL, async ({ request }) => {
      const post = await postedTurn(request), answer = answers[posts.push(post) - 1] ?? unscripted;
      return answer(post.session ?? SCRIPTED_SESSION);
    }),
    http.get("*/v1/conversations/:sessionId/stream", ({ request, params }) => {
      reads.push(new URL(request.url).searchParams.get("operation_id"));
      return onRead(String(params.sessionId));
    }),
  );
  return { posts, reads };
}

/** The saved conversation holds this question, and the operation it was asked in. */
export function savedQuestion(text: string, operationId: string): void {
  server.use(http.get(`*/v1/conversations/${SCRIPTED_SESSION}/messages`, () => HttpResponse.json({
    messages: [{ role: "user", content: text, operation_id: operationId, created_at: "2026-08-01T00:00:00Z" }], revision: 1, next_offset: null,
  })));
}
