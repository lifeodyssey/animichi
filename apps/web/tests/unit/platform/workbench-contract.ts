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

async function checkStream(create: CreateGateway): Promise<void> {
  const gateway = await create();
  const transport = await gateway.openSessionStream("s-1");
  const parts: SessionStreamPartV2[] = [];
  for await (const part of transport.parts) parts.push(part);
  expect(parts.length).toBeGreaterThan(0);
  for (const part of parts) expect(SessionStreamPartV2Schema.safeParse(part).success).toBe(true);
  expect(() => { transport.send("hello"); transport.close(); }).not.toThrow();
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
  const saved = await gateway.saveRoute(draft.draftId, "Kyoto walk");
  expect(saved.title).toBe("Kyoto walk");
  expect(saved.pointCount).toBe(draft.totalPointCount);
  const again = await gateway.saveRoute(draft.draftId, "Kyoto walk");
  expect(again.routeId).toBe(saved.routeId);
  expect((await gateway.listSavedRoutes()).map((route) => route.routeId)).toContain(saved.routeId);
  await gateway.deleteSavedRoute(saved.routeId);
  expect((await gateway.listSavedRoutes()).map((route) => route.routeId)).not.toContain(saved.routeId);
}

async function checkAccount(create: CreateGateway): Promise<void> {
  const gateway = await create();
  await gateway.syncCheckInOutbox({
    deviceId: "dev-1",
    entries: [{ entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T00:00:00.000Z" }],
  });
  expect(await gateway.readAuthStatus()).toEqual({ status: "signed_in", accountId: "u1" });
  await gateway.claimGuestDraft("dev-1");
  await gateway.claimGuestDraft("dev-1");
}

/** The shared WorkbenchGatewayPort behavioral contract every adapter must pass. */
export function defineWorkbenchContract(name: string, create: CreateGateway): void {
  describe(`${name} — WorkbenchGatewayPort conformance`, () => {
    it("plans a bounded draft and swaps one of its stop candidates", () => checkPlanAndSwap(create));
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
