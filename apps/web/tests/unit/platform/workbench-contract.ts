import { describe, expect, it } from "vitest";
import { SessionStreamPartV2Schema, type ItineraryDraftPart, type SessionStreamPartV2 } from "@animichi/contract";
import type { WorkbenchGatewayPort } from "../../../src/platform/ports";

type CreateGateway = () => WorkbenchGatewayPort | Promise<WorkbenchGatewayPort>;

async function checkPlanAndSwap(create: CreateGateway): Promise<void> {
  const gateway = await create();
  const draft = await gateway.planGuestItinerary({ pointIds: ["a", "b"] });
  expect(draft.type).toBe("itinerary_draft");
  expect(draft.stops.length).toBeLessThanOrEqual(6);
  expect(draft.totalPointCount).toBeLessThanOrEqual(50);
  const transport = await gateway.openSessionStream("s-1");
  await transport.send("plan");
  const recorded = await readUntilPart(transport.parts, (part) => part.type === "itinerary_draft");
  expect(recorded.some((part) => part.type === "itinerary_draft")).toBe(true);
  transport.close();
  const group = firstGroup(draft);
  const candidate = group.swapCandidates[0];
  expect(candidate).toBeDefined();
  if (candidate === undefined) return;
  const swapped = await gateway.swapStop({ sessionId: "s-1", groupId: group.groupId, replacementPointId: candidate.id });
  expect(swapped.outcome).toBe("swapped");
  if (swapped.outcome === "swapped") expect(swapped.group.anchorPointId).toBe(candidate.id);
  const missing = await gateway.swapStop({ sessionId: "s-1", groupId: group.groupId, replacementPointId: "missing" });
  expect(missing).toEqual({ outcome: "rejected", reason: "not_a_candidate" });
}

async function readUntilPart(
  parts: AsyncIterable<SessionStreamPartV2>,
  done: (part: SessionStreamPartV2) => boolean,
): Promise<SessionStreamPartV2[]> {
  const iterator = parts[Symbol.asyncIterator]();
  const collected: SessionStreamPartV2[] = [];
  for (;;) {
    const next = await iterator.next();
    if (next.done) return collected;
    collected.push(next.value);
    expect(SessionStreamPartV2Schema.safeParse(next.value).success).toBe(true);
    if (done(next.value)) return collected;
  }
}

async function checkStream(create: CreateGateway): Promise<void> {
  const gateway = await create();
  const transport = await gateway.openSessionStream("s-1");
  const seen = await readUntilPart(transport.parts, () => true);
  expect(seen.length).toBeGreaterThan(0);
  transport.close();
  const live = await gateway.openSessionStream("s-1");
  await live.send("hello");
  expect(() => { live.close(); }).not.toThrow();
}

async function checkRecognition(create: CreateGateway): Promise<void> {
  const gateway = await create();
  const result = await gateway.recognizeScreenshots([new Blob(["shot"])]);
  expect(Array.isArray(result.candidates)).toBe(true);
  expect(typeof result.clarification).toBe("string");
}

async function checkSavedRoutes(create: CreateGateway): Promise<void> {
  const gateway = await create();
  const draft = await gateway.planGuestItinerary({ pointIds: ["a", "b"] });
  const pointIds = draftPointIds(draft);
  const saved = await gateway.saveRoute(draft.draftId, "Kyoto walk", pointIds);
  expect(saved.title).toBe("Kyoto walk");
  expect(saved.pointCount).toBe(draft.totalPointCount);
  const again = await gateway.saveRoute(draft.draftId, "Kyoto walk", pointIds);
  expect(again.routeId).toBe(saved.routeId);
  expect((await gateway.listSavedRoutes()).map((route) => route.routeId)).toContain(saved.routeId);
  await gateway.deleteSavedRoute(saved.routeId);
  expect((await gateway.listSavedRoutes()).map((route) => route.routeId)).not.toContain(saved.routeId);
}

async function checkAccount(create: CreateGateway): Promise<void> {
  const gateway = await create();
  const sync = await gateway.syncCheckInOutbox({
    deviceId: "dev-1",
    entries: [{ entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T00:00:00.000Z" }],
  });
  expect(sync.results).toEqual([{ entryId: "e-1", status: "accepted" }]);
  expect(await gateway.readAuthStatus()).toEqual({ status: "signed_in", accountId: "u1" });
  await gateway.claimGuestDraft("dev-1");
  await gateway.claimGuestDraft("dev-1");
}

/** The shared WorkbenchGatewayPort behavioral contract every adapter must pass. */
export function defineWorkbenchContract(name: string, create: CreateGateway): void {
  describe(`${name} — WorkbenchGatewayPort conformance`, () => {
    it("plans a bounded draft, records a stream draft, and swaps one of its stop candidates", () => checkPlanAndSwap(create));
    it("opens a contract-valid stream transport and accepts send/close", () => checkStream(create));
    it("recognizes screenshots with a clarification fallback", () => checkRecognition(create));
    it("saves idempotently, lists, and deletes a SavedRoute", () => checkSavedRoutes(create));
    it("syncs the outbox, reads auth, and claims a guest draft idempotently", () => checkAccount(create));
  });
}

function firstGroup(draft: ItineraryDraftPart) {
  const stop = draft.stops[0];
  if (stop === undefined) throw new Error("expected at least one curated stop");
  return stop.group;
}

export function draftPointIds(draft: ItineraryDraftPart): string[] {
  return [...new Set(draft.stops.flatMap((stop) => stop.group.points.map((point) => point.id)))];
}
