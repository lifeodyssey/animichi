import test from "node:test";
import assert from "node:assert/strict";
import { SessionStreamPartV2Schema, type ItineraryDraftPart } from "@animichi/contract";
import { createWorkerApp, type WorkerDeps } from "../src/app.ts";
import { gatewayEnv } from "./doubles/entry-env.ts";
import { V2SessionStore } from "../src/v2/session-store.ts";

const POINT = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
const POINT_B = { ...POINT, id: "b", name: "Point B" };
const DRAFT: ItineraryDraftPart = {
  type: "itinerary_draft",
  draftId: "d-1",
  stops: [{
    group: { groupId: "a", anchorPointId: "a", points: [POINT, POINT_B], swapCandidates: [POINT_B] },
    duration: { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 8 },
  }],
  duration: { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 8 },
  totalPointCount: 2,
};
const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;

function fakeCatalog(answer: (body: unknown) => Response = () => Response.json(DRAFT)): { fetch: (request: Request) => Promise<Response> } {
  return { fetch: (request) => request.json().then((body) => Promise.resolve(answer(body)), () => Promise.resolve(answer(undefined))) };
}

function appWith(deps: WorkerDeps = {}) {
  return createWorkerApp({ v2Sessions: new V2SessionStore(), ...deps });
}

async function send(
  app: ReturnType<typeof createWorkerApp>, path: string, init: RequestInit, env: unknown = gatewayEnv({ CATALOG: fakeCatalog() }),
): Promise<Response> {
  return await app.request(`https://api.test${path}`, init, env as never, CTX);
}

function sseParts(text: string): unknown[] {
  return text.split("\n\n").filter((frame) => frame.length > 0).map((frame) => JSON.parse(frame.replace(/^data: /, "")) as unknown);
}

function jsonInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

void test("POST messages drives planning, records fox_stage + itinerary_draft + micro_block, and GET replays them", async () => {
  const app = appWith();
  const message = await send(app, "/v1/v2/sessions/s-1/messages", jsonInit({ text: "plan", request: { pointIds: ["a", "b"] } }));
  assert.equal(message.status, 204);
  const replay = await send(app, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  const parts = sseParts(await replay.text());
  assert.deepEqual(parts.map((part) => (part as { type: string }).type), ["fox_stage", "fox_stage", "itinerary_draft", "micro_block"]);
  for (const part of parts) assert.equal(SessionStreamPartV2Schema.safeParse(part).success, true);
});

void test("stream planning maps an all-unknown catalog refusal to non-retryable invalid_input", async () => {
  const app = appWith();
  const refusal = gatewayEnv({
    CATALOG: fakeCatalog(() => Response.json({ error: "invalid_input", retryable: false, missingPointIds: ["ghost"] }, { status: 422 })),
  });
  const plan = await send(app, "/v1/v2/itinerary/plan", jsonInit({ pointIds: ["ghost"] }), refusal);
  assert.equal(plan.status, 422);
  const planBody = await plan.json<{ error: { code: string; retryable: boolean } }>();
  assert.equal(planBody.error.code, "invalid_input");
  assert.equal(planBody.error.retryable, false);
  const stream = await send(app, "/v1/v2/sessions/s-1/stream", jsonInit({ request: { pointIds: ["ghost"] } }), refusal);
  const parts = sseParts(await stream.text());
  const last = parts.at(-1) as { type: string; code?: string; retryable?: boolean };
  assert.equal(last.type, "session_error");
  assert.equal(last.code, "invalid_input");
  assert.equal(last.retryable, false);
  const replay = await send(app, "/v1/v2/sessions/s-1/stream", { method: "GET" });
  assert.deepEqual(sseParts(await replay.text()), parts);
});
