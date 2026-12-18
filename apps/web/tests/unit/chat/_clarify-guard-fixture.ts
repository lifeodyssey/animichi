import { screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "../../msw/node";
import { CHAT_URL } from "../../msw/chat-handlers";
import { TEST_ORIGIN } from "../../msw/fixtures";
import { sseResponse } from "../../msw/chat-sse";
import { clarifyOperationInFlight, healthySelectionCatalog } from "./_route-watch";

export const HARUHI_LABEL = "涼宮ハルヒの憂鬱";

export type Snapshot = Awaited<ReturnType<typeof clarifyOperationInFlight>>["finalSnapshot"];

export function messagesHandler(sessionId: string, serve: () => Promise<Snapshot> | Snapshot, count?: { reads: number }) {
  return http.get(`${TEST_ORIGIN}/v1/conversations/${sessionId}/messages`, async () => {
    if (count) count.reads += 1;
    return HttpResponse.json(await serve() as never);
  });
}

/* The pick's turn must COMPLETE with the selection's own verdict for a
 * resolution to land: the response is the REAL deterministic selection
 * stream `executeSelection` settles — never a model recording in its place.
 * `executePick` also commits the selection entry, so every later history
 * snapshot agrees the id closed, exactly as the production lane leaves it. */
export function watchPosts(posts: Request[], executePick: (candidateId: string) => Promise<{ bytes: () => Promise<string>; headers: Record<string, string> }>) {
  server.use(http.post(CHAT_URL, async ({ request }) => {
    posts.push(request.clone());
    const body = await request.clone().json() as { selected_candidate_ids?: string[] };
    const pick = await executePick(body.selected_candidate_ids?.[0] ?? "115908");
    return new HttpResponse(await pick.bytes(), { headers: pick.headers });
  }));
}

/** A settled successful pick, executed through the production selection path. */
export function healthyPick(watch: { executePick: (candidateId: string, catalog: (request: Request) => Promise<Response>) => Promise<{ bytes: () => Promise<string>; headers: Record<string, string> }> }) {
  return (candidateId: string) => watch.executePick(candidateId, healthySelectionCatalog());
}

/** One recorded replay, served byte-identically however often the page
 * reconnects: the native edge projects the same committed operation into
 * every resume read, so the bytes never depend on which read arrived first. */
export function replayBytes(make: () => Promise<Response>): () => Promise<HttpResponse<ReadableStream<Uint8Array>>> {
  let bytes: Promise<string> | undefined;
  return async () => {
    bytes ??= (await make()).text();
    return sseResponse(await bytes);
  };
}

export function candidateButtons(): HTMLButtonElement[] {
  return screen.getAllByRole<HTMLButtonElement>("button", { name: HARUHI_LABEL });
}

export function candidateButton(index = 0): HTMLButtonElement {
  const button = candidateButtons()[index];
  if (!button) throw new Error("no candidate rendered");
  return button;
}
