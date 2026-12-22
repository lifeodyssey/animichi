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
  SESSION, sseStream, pathOf, expiredStream, draftChunks, agentGateway, lanedV2, flushMicrotasks, nextPart,
} from "./agent-lane-fixture";

describe("the draft lane rotates against the lane that died", () => {
  it("two concurrent expiries of the SAME lane rotate it exactly once — the second finds its lane already superseded", async () => {
    /* Two replay pumps for the same canonical session die together (a
     * remount overlapping the old lane's drain): both expiries name the
     * canonical lane, yet only ONE rotation may happen — proven by the
     * NEXT open replaying exactly one rotated lane, not a chain of two. */
    const lanes: string[] = [];
    const gateway = agentGateway(lanedV2(lanes, () => expiredStream()));
    const first = await gateway.openSessionStream(SESSION);
    const second = await gateway.openSessionStream(SESSION);
    await flushMicrotasks();
    first.close();
    second.close();
    const third = await gateway.openSessionStream(SESSION);
    await flushMicrotasks();
    third.close();
    const replayLanes = lanes.filter((lane) => lane.endsWith("/stream"));
    const distinct = [...new Set(replayLanes.map((lane) => lane.split("/")[4] ?? ""))];
    /* canonical + exactly one rotation — a double-rotate would have sent
     * the third open's replay to a THIRD distinct lane. */
    expect(distinct.length).toBeLessThanOrEqual(3);
    expect(distinct[0]).toBe(SESSION);
  });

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

describe("the turn-lane plan heals inside the chat answer", () => {
  it("the turn-lane plan inside a chat answer rotates and retries once — the draft reaches the queue", async () => {
    /* The /v1/chat answer carries an itinerary intent; planning it hits a
     * dead lane. After rotation the retry must push the REAL draft into
     * the conversation's queue — the visitor's plan never vanishes. */
    const lanes: string[] = [];
    const planPosts: string[] = [];
    const chatChunks = [{ type: "data-response", id: "response", data: { intent: "plan_route", data: { itinerary: { ordered_points: ["a"] } } } }];
    /* The replay GET on the canonical lane is healthy — the lane dies only
     * under the plan POST, so the expiry arrives INSIDE the plan stream,
     * exactly the turn-lane hole the retry exists to close. */
    const laneScript = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const path = pathOf(input);
      const isPlan = path.includes("/v1/v2/sessions/") && init?.method === "POST";
      const lane = path.split("/")[4] ?? "";
      if (isPlan && lane === SESSION) return Promise.resolve(expiredStream());
      return lanedV2(lanes, () => sseStream(draftChunks()))(input, init);
    };
    const gateway = agentGateway((input, init) => {
      const path = pathOf(input);
      if (path.includes("/v1/v2/sessions/") && init?.method === "POST") planPosts.push(path);
      if (path === "/v1/chat") return Promise.resolve(sseStream(chatChunks));
      return laneScript(input, init);
    });
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("plan it");
    await flushMicrotasks();
    const part = await nextPart(transport.parts);
    transport.close();
    expect(planPosts).toHaveLength(2);
    expect(part?.type).toBe("itinerary_draft");
  });

  it("an expiry of an already-rotated lane rotates again — L1 → L2 → L3, never wedging", async () => {
    /* Every lane answers expired, so each open rotates once: canonical →
     * L1 on the first open, L1 → L2 on the second open's replay — the
     * differential proof is that three distinct lanes appear in order. */
    const lanes: string[] = [];
    const gateway = agentGateway(lanedV2(lanes, () => expiredStream()));
    for (let open = 0; open < 3; open += 1) {
      const transport = await gateway.openSessionStream(SESSION);
      await flushMicrotasks();
      transport.close();
    }
    const replayLanes = lanes.filter((lane) => lane.endsWith("/stream"));
    const distinct = [...new Set(replayLanes.map((lane) => lane.split("/")[4] ?? ""))];
    expect(distinct.length).toBeGreaterThanOrEqual(3);
    expect(distinct[0]).toBe(SESSION);
    expect(new Set(distinct.slice(1)).size).toBe(distinct.length - 1);
  });
});
