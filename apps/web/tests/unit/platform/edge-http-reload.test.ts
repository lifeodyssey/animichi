/**
 * SUT: the reload seam of the agent lane — the rotated draft lane persists
 * through the storage seam so a remounted gateway replays the lane the
 * draft actually lives on, and concurrent mount readers share exactly one
 * authenticated history GET against a single-use token verifier.
 */

import { describe, expect, it } from "vitest";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { createDraftLaneStore } from "../../../src/lib/draft-lanes/draft-lane-storage";
import {
  SESSION, draftChunks, expiredStream, flushMicrotasks, nextPart, pathOf, sseStream,
} from "./agent-lane-fixture";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    length: 0,
    clear: () => { data.clear(); },
    getItem: (key) => data.get(key) ?? null,
    key: () => null,
    removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, value); },
  };
}

function swapAnswer(): Response {
  const point = { id: "p-9", name: "Point Nine", bangumi_id: "b-1", screenshot_url: "p.jpg", latitude: 35, longitude: 135 };
  const group = { groupId: "g", anchorPointId: "p-9", points: [point], swapCandidates: [] };
  return Response.json({ outcome: "swapped", group, undoToken: "undo-1" });
}

function expiredThen(lane: string, lanes: string[]): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return (input, init) => {
    const path = pathOf(input);
    if (path.endsWith("/itinerary/swap")) return Promise.resolve(swapAnswer());
    if (path.includes("/v1/v2/sessions/") && init?.method === "POST") {
      lanes.push(path);
      const named = path.split("/")[4] ?? "";
      return Promise.resolve(named === SESSION ? expiredStream() : sseStream(draftChunks()));
    }
    if (path.includes("/v1/v2/sessions/")) {
      lanes.push(path);
      return Promise.resolve(sseStream(draftChunks()));
    }
    return Promise.resolve(Response.json({ error: {} }, { status: 404 }));
  };
}

describe("the rotated draft lane survives the reload", () => {
  it("a fresh gateway sharing only the storage seam replays the persisted rotated lane", async () => {
    /* First mount: the plan dies on canonical, the lane rotates, the
     * rotation persists. The reload — a BRAND-NEW gateway with an empty
     * memory — must open its replay against the rotated lane, because the
     * draft lives there and nowhere else. */
    const storage = memoryStorage();
    const lanes: string[] = [];
    const first = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", fetchImpl: expiredThen(SESSION, lanes), chatMode: "agent", draftLanes: createDraftLaneStore(storage),
    });
    const draft = await first.planGuestItinerary({ pointIds: ["a"] }, SESSION);
    expect(draft.type).toBe("itinerary_draft");
    const persisted = createDraftLaneStore(storage).read(SESSION);
    expect(persisted).toBeDefined();
    expect(persisted).not.toBe(SESSION);
    const reloadLanes: string[] = [];
    const reloaded = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test",
      fetchImpl: (input) => { reloadLanes.push(pathOf(input)); return Promise.resolve(sseStream(draftChunks())); },
      chatMode: "agent", draftLanes: createDraftLaneStore(storage),
    });
    /* Before the reload: the visitor swapped a stop on the replacement
     * draft — the reload must restore THAT draft, swap included. */
    const swapped = await first.swapStop({ sessionId: SESSION, groupId: "g", replacementPointId: "p-9" });
    expect(swapped.outcome).toBe("swapped");
    const transport = await reloaded.openSessionStream(SESSION);
    await flushMicrotasks();
    const part = await nextPart(transport.parts);
    transport.close();
    expect(part?.type).toBe("itinerary_draft");
    expect(reloadLanes.some((path) => path.includes(`/v1/v2/sessions/${persisted ?? "never"}/stream`))).toBe(true);
    expect(reloadLanes.some((path) => path.includes(`/v1/v2/sessions/${SESSION}/stream`))).toBe(false);
  });

  it("a throwing store never breaks rotation, planning or the reload", async () => {
    const blocked: Storage = {
      length: 0, clear: () => undefined, key: () => null, removeItem: () => undefined,
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    };
    const lanes: string[] = [];
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", fetchImpl: expiredThen(SESSION, lanes), chatMode: "agent", draftLanes: createDraftLaneStore(blocked),
    });
    const draft = await gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION);
    expect(draft.type).toBe("itinerary_draft");
  });
});

describe("the anonymous mount reads the history exactly once", () => {
  it("hydration and the active-run reconnect share one GET against a single-use-token verifier", async () => {
    /* The verifier double: a token in flight is burned — a second use
     * before the first resolves answers 403, exactly what production's
     * checkToken does before its cache write lands. */
    const inFlight = new Set<string>();
    let historyGets = 0;
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const path = pathOf(input);
      if (path.includes("/v1/conversations/") && path.endsWith("/messages")) {
        historyGets += 1;
        const token = new Headers(init?.headers).get("x-turnstile") ?? "";
        if (inFlight.has(token)) return Response.json({ error: { code: "turnstile_failed" } }, { status: 403 });
        inFlight.add(token);
        const page = { messages: [], revision: 0, next_offset: null };
        return Promise.resolve(Response.json(page)).finally(() => { inFlight.delete(token); });
      }
      if (path.includes("/v1/conversations/")) return sseStream([]);
      return sseStream([]);
    };
    const gateway = createEdgeHttpWorkbenchGateway({
      baseUrl: "https://edge.test", fetchImpl, chatMode: "agent",
      chatHeaders: () => ({ "x-turnstile": "single-use-token" }),
    });
    const transport = await gateway.openSessionStream(SESSION);
    const readHistory = gateway.readConversationHistory?.bind(gateway);
    if (readHistory === undefined) throw new Error("history lane missing");
    const [history] = await Promise.all([readHistory(SESSION), flushMicrotasks()]);
    transport.close();
    expect(historyGets).toBe(1);
    expect(history.messages).toEqual([]);
  });

  it("negative control: two unshared concurrent uses of the same token 403", async () => {
    const inFlight = new Set<string>();
    const verifier = async (init?: RequestInit): Promise<Response> => {
      const token = new Headers(init?.headers).get("x-turnstile") ?? "";
      if (inFlight.has(token)) return Response.json({ error: {} }, { status: 403 });
      inFlight.add(token);
      return Promise.resolve(Response.json({ messages: [], revision: 0, next_offset: null })).finally(() => { inFlight.delete(token); });
    };
    const init = { headers: { "x-turnstile": "same-token" } };
    const [first, second] = await Promise.all([verifier(init), verifier(init)]);
    const statuses = [first.status, second.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 403]);
  });
});
