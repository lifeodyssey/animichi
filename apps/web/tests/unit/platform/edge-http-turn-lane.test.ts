/**
 * SUT: the turn-lane plan — the plan the fox's own answer triggers inside
 * the conversation — healing and surfacing honestly: one rotation retry
 * delivers the draft, a double expiry reads as a retryable failure.
 */

import { describe, expect, it } from "vitest";
import {
  SESSION, sseStream, pathOf, expiredStream, draftChunks, agentGateway, lanedV2, flushMicrotasks, nextPart,
} from "./agent-lane-fixture";

describe("the turn-lane plan's double expiry surfaces", () => {
  it("both the initial plan and the rotated retry expiring pushes the typed planning failure", async () => {
    /* Every lane answers expired: the plan rotates and retries once, the
     * retry dies the same death, and the visitor must READ that as a
     * retryable failure — silently dropping it would strand the turn. */
    const lanes: string[] = [];
    const chatChunks = [{ type: "data-response", id: "response", data: { intent: "plan_route", data: { itinerary: { ordered_points: ["a"] } } } }];
    const script = lanedV2(lanes, () => expiredStream());
    const gateway = agentGateway((input, init) => {
      const path = pathOf(input);
      if (path === "/v1/chat") return Promise.resolve(sseStream(chatChunks));
      /* The replay GET on canonical is healthy — only the plan POSTs die. */
      if (path.includes("/v1/v2/sessions/") && init?.method !== "POST") return Promise.resolve(sseStream([]));
      return script(input, init);
    });
    const transport = await gateway.openSessionStream(SESSION);
    await transport.send("plan it");
    await flushMicrotasks();
    const part = await nextPart(transport.parts);
    transport.close();
    expect(part).toMatchObject({ type: "session_error", code: "planning_failed", retryable: true });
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
