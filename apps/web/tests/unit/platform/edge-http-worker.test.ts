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

type EdgeFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function gatewayFor(fetchImpl: EdgeFetch): WorkbenchGatewayPort {
  return createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl });
}

async function readUntil(
  parts: AsyncIterable<SessionStreamPartV2>,
  done: (part: SessionStreamPartV2) => boolean,
): Promise<SessionStreamPartV2[]> {
  const iterator = parts[Symbol.asyncIterator]();
  const collected: SessionStreamPartV2[] = [];
  for (;;) {
    const next = await iterator.next();
    if (next.done) return collected;
    collected.push(next.value);
    if (done(next.value)) return collected;
  }
}

async function seedSessionDraft(gateway: WorkbenchGatewayPort, sessionId: string): Promise<void> {
  await gateway.planGuestItinerary({ pointIds: ["a", "b"] });
  const transport = await gateway.openSessionStream(sessionId);
  await transport.send("plan");
  transport.close();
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

describe("edge-http live stream delivery", () => {
  it("delivers message parts on the same live iterator, replays, swaps, and syncs outbox idempotently", async () => {
    const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
    const gateway = gatewayFor(edge.fetchImpl);
    await gateway.planGuestItinerary({ pointIds: ["a", "b"] });
    const transport = await gateway.openSessionStream("s-live");
    const received = await (async () => {
      const iterator = transport.parts[Symbol.asyncIterator]();
      const seen: SessionStreamPartV2[] = [];
      const first = await iterator.next();
      if (!first.done) seen.push(first.value);
      const sending = transport.send("plan");
      while (!seen.some((part) => part.type === "itinerary_draft")) {
        const next = await iterator.next();
        if (next.done) break;
        seen.push(next.value);
      }
      await sending;
      while (!seen.some((part) => part.type === "micro_block")) {
        const next = await iterator.next();
        if (next.done) break;
        seen.push(next.value);
      }
      return seen;
    })();
    expect(received.map((part) => part.type)).toEqual(expect.arrayContaining(["fox_stage", "itinerary_draft", "micro_block"]));
    transport.close();
    const replayed = await readUntil((await gateway.openSessionStream("s-live")).parts, (part) => part.type === "micro_block");
    expect(replayed.map((part) => part.type)).toEqual(expect.arrayContaining(["fox_stage", "itinerary_draft", "micro_block"]));
    const swapped = await gateway.swapStop({ sessionId: "s-live", groupId: "a", replacementPointId: "b" });
    expect(swapped.outcome).toBe("swapped");
    const first = await gateway.syncCheckInOutbox({ deviceId: "dev-1", entries: [ENTRY] });
    expect(first.results).toEqual([{ entryId: "e-1", status: "accepted" }]);
    const again = await gateway.syncCheckInOutbox({ deviceId: "dev-1", entries: [ENTRY] });
    expect(again.results).toEqual([{ entryId: "e-1", status: "already_applied" }]);
    expect(edge.checkIns.size()).toBe(1);
  });
});

describe("edge-http session runtime over the real workers/api v2 HTTP handler", () => {
  it("saves an SSE-delivered draft with all anchor and member point_ids before and after swap or reconnect", async () => {
    const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
    const gateway = gatewayFor(edge.fetchImpl);
    await seedSessionDraft(gateway, "s-sse");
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
