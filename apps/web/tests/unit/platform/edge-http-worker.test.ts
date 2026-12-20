import { describe, expect, it, vi } from "vitest";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { GuestStorePort, V4RuntimePorts, WorkbenchGatewayPort } from "../../../src/platform/ports";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { createMemoryGuestStore } from "../../../src/platform/guest-store/memory";
import { createHeadlessMapSurfaceAdapter } from "../../../src/platform/map-surface/headless";
import { createCaptureShareExportAdapter } from "../../../src/platform/share/capture";
import { createFakeGeoAdapter } from "../../../src/platform/geo";
import { createRealWorkerEdge } from "./_real-worker-edge";
import { POINT_A, TEST_DRAFT } from "./fixtures";

const ENTRY = { entryId: "e-1", pointId: "a", checkedInAt: "2026-12-20T00:00:00.000Z" };
const STREAM_PATH = "https://edge.test/v1/v2/sessions/s-sse/messages";

type EdgeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function gatewayFor(fetchImpl: EdgeFetch): WorkbenchGatewayPort {
  return createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl });
}

async function collectParts(gateway: WorkbenchGatewayPort, sessionId: string): Promise<SessionStreamPartV2[]> {
  const transport = await gateway.openSessionStream(sessionId);
  const parts: SessionStreamPartV2[] = [];
  for await (const part of transport.parts) parts.push(part);
  transport.close();
  return parts;
}

async function postPlanningMessage(fetchImpl: EdgeFetch): Promise<void> {
  const response = await fetchImpl(STREAM_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "plan", request: { pointIds: ["a", "b"] } }),
  });
  expect(response.status).toBe(204);
}

function runtimePorts(workbench: WorkbenchGatewayPort, guestStore: GuestStorePort): V4RuntimePorts {
  return {
    workbench,
    guestStore,
    mapSurface: createHeadlessMapSurfaceAdapter(),
    shareExport: createCaptureShareExportAdapter(),
    geo: createFakeGeoAdapter({ status: "granted", lat: 35, lng: 135 }),
  };
}

describe("edge-http over the real workers/api v2 HTTP handler", () => {
  it("opens a fresh stream, records a planned draft with micro-block, swaps, and syncs outbox idempotently", async () => {
    const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
    const gateway = gatewayFor(edge.fetchImpl);
    const fresh = await collectParts(gateway, "s-e2e");
    expect(fresh.some((part) => part.type === "session_error")).toBe(false);
    await gateway.planGuestItinerary({ pointIds: ["a", "b"] });
    const transport = await gateway.openSessionStream("s-e2e");
    await transport.send("plan");
    transport.close();
    const parts = await collectParts(gateway, "s-e2e");
    expect(parts.map((part) => part.type)).toEqual(expect.arrayContaining(["fox_stage", "itinerary_draft", "micro_block"]));
    const swapped = await gateway.swapStop({ sessionId: "s-e2e", groupId: "a", replacementPointId: "b" });
    expect(swapped.outcome).toBe("swapped");
    const first = await gateway.syncCheckInOutbox({ deviceId: "dev-1", entries: [ENTRY] });
    expect(first.results).toEqual([{ entryId: "e-1", status: "accepted" }]);
    const again = await gateway.syncCheckInOutbox({ deviceId: "dev-1", entries: [ENTRY] });
    expect(again.results).toEqual([{ entryId: "e-1", status: "already_applied" }]);
    expect(edge.checkIns.size()).toBe(1);
  });

  it("saves an SSE-delivered draft with all anchor and member point_ids before and after swap or reconnect", async () => {
    const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
    const gateway = gatewayFor(edge.fetchImpl);
    await postPlanningMessage(edge.fetchImpl);
    const guestStore = createMemoryGuestStore();
    const session = createItinerarySession({ sessionId: "s-sse", ports: runtimePorts(gateway, guestStore), deviceId: "dev-1" });
    await vi.waitFor(() => { expect(session.snapshot().clusters).toHaveLength(1); });
    expect(session.act({ type: "save_route", title: "Kyoto" }, "user").type).toBe("accepted");
    await vi.waitFor(() => { expect(edge.savedRouteBodies).toHaveLength(1); });
    expect(edge.savedRouteBodies[0]).toEqual({ title: "Kyoto", point_ids: ["a", "b"] });
    session.dispose();
    const reconnected = createItinerarySession({ sessionId: "s-sse", ports: runtimePorts(gateway, guestStore), deviceId: "dev-1" });
    await vi.waitFor(() => { expect(reconnected.snapshot().clusters).toHaveLength(1); });
    expect(reconnected.act({ type: "swap_anchor", groupId: "a", replacementPointId: "b" }, "user").type).toBe("accepted");
    expect(reconnected.act({ type: "save_route", title: "Kyoto swap" }, "user").type).toBe("accepted");
    await vi.waitFor(() => { expect(edge.savedRouteBodies).toHaveLength(2); });
    expect(edge.savedRouteBodies[1]).toEqual({ title: "Kyoto swap", point_ids: ["b", "a"] });
    reconnected.dispose();
  });
});

describe("edge-http screenshot recognition over the real v2 handler", () => {
  it("transmits bounded screenshot payloads and returns matched candidates and zero-candidate clarification", async () => {
    const seen: unknown[] = [];
    const matchedEdge = createRealWorkerEdge({
      draft: TEST_DRAFT,
      recognizer: { recognize: (images) => { seen.push(images); return [{ point: POINT_A, confidence: 0.9 }]; } },
    });
    const matched = await gatewayFor(matchedEdge.fetchImpl).recognizeScreenshots([new Blob(["shot"], { type: "image/png" })]);
    expect(matched.candidates.map((candidate) => candidate.point.id)).toEqual(["a"]);
    expect(matched.clarification).toBeUndefined();
    expect(seen[0]).toEqual([{ mediaType: "image/png", byteLength: 4, dataBase64: "c2hvdA==" }]);
    const emptyEdge = createRealWorkerEdge({ draft: TEST_DRAFT });
    const empty = await gatewayFor(emptyEdge.fetchImpl).recognizeScreenshots([new Blob(["shot"])]);
    expect(empty.candidates).toEqual([]);
    expect(typeof empty.clarification).toBe("string");
  });
});
