import type { ItineraryDraftPart, Point, SessionStreamPartV2 } from "@animichi/contract";
import type { SessionStreamTransport, V4RuntimePorts } from "../../../src/platform/ports";
import { createMemoryWorkbenchGateway, type MemoryWorkbenchGateway, type MemoryWorkbenchOptions } from "../../../src/platform/workbench/memory";
import { createMemoryGuestStore, type MemoryGuestStore } from "../../../src/platform/guest-store/memory";
import { createHeadlessMapSurfaceAdapter } from "../../../src/platform/map-surface/headless";
import { createCaptureShareExportAdapter } from "../../../src/platform/share/capture";
import { createFakeGeoAdapter } from "../../../src/platform/geo";
import type { StageSeed } from "../../../src/features/itinerary-session/contract";

export const POINT_A: Point = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
export const POINT_B: Point = { id: "b", name: "Point B", bangumi_id: "b-1", screenshot_url: "b.jpg", latitude: 35.00005, longitude: 135 };
export const DURATION = { transitMinutes: 1, walkMinutes: 2, dwellMinutes: 3 };

export const SEED: StageSeed = {
  sessionId: "s-1",
  draftId: "draft-1",
  clusters: [{ groupId: "a", anchorPoint: POINT_A, memberPoints: [POINT_B], swapCandidates: [POINT_B], duration: DURATION }],
  totalPointCount: 2,
};

export const DRAFT: ItineraryDraftPart = {
  type: "itinerary_draft",
  draftId: "draft-1",
  stops: [{ group: { groupId: "a", anchorPointId: "a", points: [POINT_A, POINT_B], swapCandidates: [POINT_B] }, duration: DURATION }],
  duration: DURATION,
  totalPointCount: 2,
};

export interface RuntimeFixture {
  readonly ports: V4RuntimePorts;
  readonly workbench: MemoryWorkbenchGateway;
  readonly guestStore: MemoryGuestStore;
}

export function makeRuntime(workbench: MemoryWorkbenchOptions = {}): RuntimeFixture {
  const gateway = createMemoryWorkbenchGateway({ authStatus: { status: "signed_in", accountId: "u1" }, ...workbench });
  const guestStore = createMemoryGuestStore();
  return {
    workbench: gateway,
    guestStore,
    ports: {
      workbench: gateway,
      guestStore,
      mapSurface: createHeadlessMapSurfaceAdapter(),
      shareExport: createCaptureShareExportAdapter(),
      geo: createFakeGeoAdapter({ status: "granted", lat: 35, lng: 135 }),
    },
  };
}

/* A pull queue for stream parts: consumers await the next part, producers
 * (`send`) push response parts in, `close` ends the iteration. */
function partQueue() {
  const buffered: SessionStreamPartV2[] = [];
  const waiting: ((part: SessionStreamPartV2 | undefined) => void)[] = [];
  let closed = false;
  const push = (part: SessionStreamPartV2): void => {
    const waiter = waiting.shift();
    if (waiter !== undefined) waiter(part);
    else buffered.push(part);
  };
  const close = (): void => {
    closed = true;
    for (const waiter of waiting.splice(0)) waiter(undefined);
  };
  const next = (): Promise<SessionStreamPartV2 | undefined> => new Promise((resolve) => {
    const part = buffered.shift();
    if (part !== undefined || closed) { resolve(part); return; }
    waiting.push(resolve);
  });
  return { push, close, next };
}

async function* iterateParts(queue: ReturnType<typeof partQueue>): AsyncGenerator<SessionStreamPartV2> {
  for (;;) {
    const part = await queue.next();
    if (part === undefined) return;
    yield part;
  }
}

/* A streaming transport whose `send` publishes the configured parts back
 * into the SAME parts iterable the Session consumes — the edge's real SSE
 * shape: one transport, both directions. */
function responsiveTransport(parts: readonly SessionStreamPartV2[], sent: string[]): SessionStreamTransport {
  const queue = partQueue();
  return {
    parts: iterateParts(queue),
    send: (text) => { sent.push(text); for (const part of parts) queue.push(part); return Promise.resolve(); },
    close: () => { queue.close(); },
  };
}

/** Wrap a memory gateway so its streams answer sends with the given parts. */
export function streamingGatewayOf(base: MemoryWorkbenchGateway, parts: readonly SessionStreamPartV2[]): MemoryWorkbenchGateway {
  const sent = base.sentMessages;
  return Object.create(base, {
    openSessionStream: { value: () => Promise.resolve(responsiveTransport(parts, sent)) },
  }) as MemoryWorkbenchGateway;
}

/** A tiny PNG-shaped file for screenshot-recognition verb tests. */
export function png(size = 4): File {
  return new File([new Uint8Array(size)], "scene.png", { type: "image/png" });
}

export const CANDIDATE_POINT = { id: "cand-1", name: "宇治橋", bangumi_id: "eupho", screenshot_url: "u.jpg", latitude: 34.9, longitude: 135.8 };

/** A memory runtime whose gateway recognizes the Uji candidate with a clarification. */
export function recognitionRuntime() {
  const recognition = {
    candidates: [{ point: CANDIDATE_POINT, confidence: 0.87 }],
    clarification: "宇治橋で合っていますか？",
  };
  const { ports, workbench } = makeRuntime({ draft: DRAFT, recognition });
  return { ports, workbench };
}
