/**
 * @vitest-environment jsdom
 *
 * SUT: the v2 workbench lanes in `handlers-chat.ts` — the curated plan
 * stream that feeds the Act 2 draft canvas and the replay/auth-status
 * stubs. Differentials: a well-formed point list curates stops with swap
 * candidates and walking minutes; a malformed or empty request body falls
 * back to the default Uji point set.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { createMockHandlers } from "../../../src/mocks/handlers";
import { resetMockSessionMemory } from "../../../src/lib/dev-mock-session-storage";
import { server } from "../../msw/node";

beforeEach(() => {
  resetMockSessionMemory();
  globalThis.sessionStorage.clear();
});

const PLAN_URL = "http://localhost:3000/v1/v2/sessions/s-uji/stream";

interface DraftFrame {
  type: string;
  stops?: {
    group: { groupId: string; swapCandidates: unknown[] };
    duration: { walkMinutes: number; dwellMinutes: number };
  }[];
  totalPointCount?: number;
}

function parseFrames(raw: string): DraftFrame[] {
  return raw.split("\n\n")
    .filter((block) => block.startsWith("data: "))
    .map((block) => JSON.parse(block.slice(6)) as DraftFrame);
}

async function plan(body: unknown): Promise<string> {
  const response = await fetch(PLAN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response.text();
}

function firstStopOf(frame: DraftFrame): NonNullable<DraftFrame["stops"]>[number] {
  const stop = frame.stops?.[0];
  if (stop === undefined) throw new Error("draft carries no stops");
  return stop;
}

describe("mock v2 lane plan stream", () => {
  it("curates the requested points into stops with swap candidates and walking minutes", async () => {
    server.use(...createMockHandlers());
    const frames = parseFrames(await plan({ request: { pointIds: ["uji-bridge", "uji-shrine"] } }));
    const draft = frames.find((frame) => frame.type === "itinerary_draft");
    expect(draft?.totalPointCount).toBe(2);
    expect(draft?.stops).toHaveLength(2);
    if (draft === undefined) throw new Error("draft frame missing");
    const stop = firstStopOf(draft);
    expect(stop.group.swapCandidates.length).toBeGreaterThanOrEqual(1);
    expect(stop.duration.walkMinutes).toBe(12);
    expect(stop.duration.dwellMinutes).toBe(15);
    expect(frames.some((frame) => frame.type === "fox_stage")).toBe(true);
  });

  it("filters non-string point ids out of the requested list", async () => {
    server.use(...createMockHandlers());
    const frames = parseFrames(await plan({ request: { pointIds: ["uji-bridge", 7, null, "uji-shrine"] } }));
    expect(frames.find((frame) => frame.type === "itinerary_draft")?.totalPointCount).toBe(2);
  });

  it("falls back to the default Uji points when the body is malformed", async () => {
    server.use(...createMockHandlers());
    for (const body of ["not json", "null"]) {
      const frames = parseFrames(await plan(body));
      expect(frames.find((frame) => frame.type === "itinerary_draft")?.totalPointCount).toBe(4);
    }
  });

  it("falls back to the default Uji points when the request shape is wrong or the list empty", async () => {
    server.use(...createMockHandlers());
    for (const body of [{}, { request: { pointIds: [] } }, { request: { pointIds: "oops" } }]) {
      const frames = parseFrames(await plan(body));
      expect(frames.find((frame) => frame.type === "itinerary_draft")?.totalPointCount).toBe(4);
    }
  });

  it("the GET replay stream answers one inert frame and the auth status reads signed-out", async () => {
    server.use(...createMockHandlers());
    const replay = await fetch(PLAN_URL);
    const text = await replay.text();
    expect(replay.headers.get("content-type")).toContain("text/event-stream");
    expect(text).toContain('"stage":"recognizing"');
    const auth = await fetch("http://localhost:3000/v1/v2/auth/status");
    expect(await auth.json()).toEqual({ status: "signed_out" });
  });
});
