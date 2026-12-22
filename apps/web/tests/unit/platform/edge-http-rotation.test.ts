/**
 * SUT: the draft lane's full rotation contract in agent mode — the lane
 * expiry choreography DeepSeek's live probe proved incomplete: rotation
 * keyed on the lane that died (concurrent same-lane expiries rotate once,
 * a rotated lane's own expiry rotates again), the session-scoped plan's
 * single retry, and the turn-lane plan delivering its draft instead of
 * dropping it silently.
 */

import { describe, expect, it } from "vitest";
import {
  SESSION, sseStream, pathOf, expiredStream, draftChunks, agentGateway, lanedV2, flushMicrotasks,
} from "./agent-lane-fixture";

/* Deterministic lane minting: each rotation's fresh UUID is scripted, so
 * the tests can assert EXACT lane identities instead of vague distinct-
 * count shapes — a rotation that never happened is a lane that never
 * appears. */
function mintLanes(): { restore: () => void } {
  const minted = ["lane-1", "lane-2", "lane-3"];
  let index = 0;
  const original = crypto.randomUUID.bind(crypto);
  crypto.randomUUID = (() => minted[index++ % minted.length]) as typeof crypto.randomUUID;
  return { restore: () => { crypto.randomUUID = original; } };
}

/* A replay GET whose chunks the test writes by hand — the only way a
 * belated expiry can be timed AFTER the plan's rotation. */
function controlledReplay(): { stream: ReadableStream<Uint8Array>; write: (chunk: object) => void } {
  let write: (chunk: object) => void = () => undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      write = (chunk) => { controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`)); };
    },
  });
  return { stream, write };
}

function staleLaneScript(stream: ReadableStream<Uint8Array>): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return (input, init) => {
    const path = pathOf(input);
    const lane = path.split("/")[4] ?? "";
    if (init?.method === "POST" && lane === SESSION) return Promise.resolve(expiredStream());
    if (!path.includes("/v1/v2/sessions/")) return Promise.resolve(sseStream([]));
    if (lane === SESSION && !path.includes("itinerary")) return Promise.resolve(new Response(stream, { status: 200 }));
    return Promise.resolve(sseStream(draftChunks()));
  };
}

function swapResponse(): Response {
  const point = { id: "p-9", name: "P", bangumi_id: "b", screenshot_url: "s", latitude: 35, longitude: 135 };
  const group = { groupId: "g", anchorPointId: "p-9", points: [point], swapCandidates: [] };
  return Response.json({ outcome: "swapped", group, undoToken: "u" });
}

function swapRecording(bodies: string[]): (input: RequestInfo | URL, init?: RequestInit) => Response | undefined {
  return (input, init) => {
    if (!pathOf(input).endsWith("/itinerary/swap")) return undefined;
    bodies.push(typeof init?.body === "string" ? init.body : "");
    return swapResponse();
  };
}

describe("the draft lane rotates against the lane that died", () => {
  it("two concurrent expiries of the SAME lane rotate it exactly once — swap posts lane-1, never lane-2", async () => {
    /* Both replay pumps die on the canonical lane together; the expiry
     * keyed on the lane that died must mint EXACTLY one rotation, proven
     * at the falsifiable boundary: the swap body names the minted lane. */
    const minting = mintLanes();
    const lanes: string[] = [];
    const swapBodies: string[] = [];
    const script = lanedV2(lanes, () => expiredStream());
    /* The headers-less lane: no chat headers means no turn-id minting, so
     * rotations are the ONLY randomUUID consumers in this test — the mint
     * sequence reads exactly as the rotation order. */
    const gateway = agentGateway((input, init) => {
      const swapped = swapRecording(swapBodies)(input, init);
      if (swapped !== undefined) return Promise.resolve(swapped);
      return script(input, init);
    }, false);
    const first = await gateway.openSessionStream(SESSION);
    const second = await gateway.openSessionStream(SESSION);
    await flushMicrotasks();
    first.close();
    second.close();
    await gateway.swapStop({ sessionId: SESSION, groupId: "g", replacementPointId: "p-9" });
    minting.restore();
    expect(swapBodies).toHaveLength(1);
    expect(JSON.parse(swapBodies[0] ?? "{}")).toMatchObject({ sessionId: "lane-1" });
  });

  it("a stale replay's expiry after the plan already rotated never rotates again — swap still posts lane-1", async () => {
    /* The replay pump opened on canonical outlives the plan's rotation:
     * its belated expiry names a lane already superseded, so it must be a
     * no-op — with the bug (reading the current lane inside expireLane)
     * the swap would post lane-2, making this test falsifiable. */
    const minting = mintLanes();
    const swapBodies: string[] = [];
    const replay = controlledReplay();
    const laneScript = staleLaneScript(replay.stream);
    const gateway = agentGateway((input, init) => {
      const swapped = swapRecording(swapBodies)(input, init);
      if (swapped !== undefined) return Promise.resolve(swapped);
      return laneScript(input, init);
    }, false);
    const first = await gateway.openSessionStream(SESSION);
    await flushMicrotasks();
    /* The plan dies on canonical and rotates to lane-1 — while the replay
     * pump opened on canonical is still open, the stale survivor. */
    const draft = await gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION);
    expect(draft.type).toBe("itinerary_draft");
    /* NOW the stale pump's expiry arrives: it names canonical, which the
     * rotation already left — exactly one rotation exists, never two. */
    replay.write({ type: "session_error", code: "session_expired", message: "expired", retryable: false });
    await flushMicrotasks();
    first.close();
    await gateway.swapStop({ sessionId: SESSION, groupId: "g", replacementPointId: "p-9" });
    minting.restore();
    expect(JSON.parse(swapBodies[0] ?? "{}")).toMatchObject({ sessionId: "lane-1" });
  });

});

describe("the session-scoped plan heals on the rotated lane", () => {
  it("a session-scoped plan that hits session_expired rotates and retries once — the draft still lands", async () => {
    /* The canonical lane answers expired; whatever the rotation mints
     * answers healthy. The differential proof: the SAME plan call resolves
     * with the draft instead of throwing, and exactly one retry POST ran. */
    const lanes: string[] = [];
    const posts: string[] = [];
    const gateway = agentGateway((input, init) => {
      const path = pathOf(input);
      if (path.includes("/v1/v2/sessions/") && init?.method === "POST") posts.push(path);
      return lanedV2(lanes, (lane) => lane === SESSION ? expiredStream() : sseStream(draftChunks()))(input, init);
    });
    const draft = await gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION);
    expect(draft.type).toBe("itinerary_draft");
    expect(posts).toHaveLength(2);
    expect(posts[0]).toContain(SESSION);
    expect(posts[1]).not.toContain(SESSION);
  });

  it("a second expiry on the retried lane surfaces — the plan does not chase a dying lane forever", async () => {
    const lanes: string[] = [];
    const posts: string[] = [];
    const gateway = agentGateway((input, init) => {
      const path = pathOf(input);
      if (path.includes("/v1/v2/sessions/") && init?.method === "POST") posts.push(path);
      return lanedV2(lanes, () => expiredStream())(input, init);
    });
    await expect(gateway.planGuestItinerary({ pointIds: ["a"] }, SESSION)).rejects.toMatchObject({ code: "session_expired" });
    expect(posts).toHaveLength(2);
  });

});
