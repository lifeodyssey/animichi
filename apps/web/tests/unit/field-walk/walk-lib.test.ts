/**
 * SUT: the field-walk pure lib — torii tunnel geometry, walk-state
 * derivations, haversine distance, connectivity/outbox copy and the
 * boundary-parsed draft cluster snapshot.
 */

import { describe, expect, it } from "vitest";
import { toriiGateFrames, toriiGateShapes, tunnelRoadPoints, TUNNEL_VIEWBOX_HEIGHT, TUNNEL_VIEWBOX_WIDTH } from "../../../src/components/field-walk/lib/torii-gates";
import type { ToriiRect, ToriiShape } from "../../../src/components/field-walk/lib/torii-gates";
import { TORII_GATE_COUNT, ARRIVAL_PROXIMITY_METERS } from "../../../src/components/field-walk/lib/constants";
import { distanceMeters } from "../../../src/components/field-walk/lib/distance";
import { connectivityOffline, pointStamp, selectedCluster, walkProgress, withinArrival, clusterDistanceMeters } from "../../../src/components/field-walk/lib/walk-state";
import { offlinePillText, proximityText, walkLocaleOf, walkProgressText } from "../../../src/components/field-walk/lib/walk-copy";
import { parseSeedClusters } from "../../../src/components/field-walk/lib/walk-ledger";
import { sessionViewOf } from "../../../src/components/field-walk/lib/walk-controller";
import { browserConnectivity, browserObjectUrls } from "../../../src/components/field-walk/lib/walk-deps";
import { clusterOfUjiBridge, clusterOfStation, sessionViewOf as stageSessionViewOf, UJI_BRIDGE } from "../../../src/features/pilgrimage-stage/stories-fixtures";

function gateFrameAt(index: number) {
  const frames = toriiGateFrames();
  const frame = frames[index] ?? frames[0];
  if (frame === undefined) throw new RangeError("fixture frame missing");
  return frame;
}

const CHECKED = { syncedPointIds: new Set(["point-uji-bridge"]), queuedPointIds: new Set<string>() };
const VIEW = stageSessionViewOf();

function rectsOf(shapes: readonly ToriiShape[]): ToriiRect[] {
  return shapes.filter((shape): shape is ToriiRect => shape.kind === "rect");
}

describe("torii tunnel geometry", () => {
  it("renders the owner-locked gate count receding toward the horizon", () => {
    const frames = toriiGateFrames();
    expect(frames).toHaveLength(TORII_GATE_COUNT);
    expect(frames[0]?.depth).toBeGreaterThan(frames[TORII_GATE_COUNT - 1]?.depth ?? 0);
    expect(frames.every((frame) => frame.mistMix >= 0 && frame.mistMix < 1)).toBe(true);
    expect(frames[0]?.mistMix).toBeLessThan(frames[TORII_GATE_COUNT - 1]?.mistMix ?? 1);
  });

  it("shapes the authentic gate anatomy: curved kasagi, tablet, tie, grounded columns", () => {
    const shapes = toriiGateShapes(gateFrameAt(2));
    expect(shapes.some((shape) => shape.kind === "path")).toBe(true);
    const rects = rectsOf(shapes);
    expect(rects.length).toBeGreaterThanOrEqual(4);
    for (const shape of rects) {
      expect(shape.height).toBeGreaterThan(0);
      expect(shape.x + shape.width).toBeLessThanOrEqual(TUNNEL_VIEWBOX_WIDTH + 40);
    }
  });

  it("stands every column base on the road perspective, never floating", () => {
    const frame = gateFrameAt(0);
    const shapes = toriiGateShapes(frame);
    const columns = rectsOf(shapes).slice(0, 2);
    const bases = columns.map((shape) => shape.y + shape.height);
    expect(Math.abs((bases[0] ?? 0) - (bases[1] ?? 0))).toBeLessThanOrEqual(1);
    expect(bases[0]).toBeGreaterThan(TUNNEL_VIEWBOX_HEIGHT / 2);
  });

  it("spans the road from the shoulder bottom to the horizon", () => {
    expect(tunnelRoadPoints().split(" ")).toHaveLength(4);
  });
});

describe("walk-state derivations", () => {
  it("counts anchors only for the 2 / 6 progress", () => {
    expect(walkProgress(VIEW, CHECKED)).toEqual({ checkedIn: 1, total: 4 });
    expect(walkProgress(stageSessionViewOf({ clusters: [] }), CHECKED)).toEqual({ checkedIn: 0, total: 0 });
  });

  it("reads the stamp tri-state honestly", () => {
    expect(pointStamp("point-uji-bridge", CHECKED)).toBe("synced");
    expect(pointStamp("point-uji-shrine", CHECKED)).toBe("none");
    expect(pointStamp("x", { syncedPointIds: new Set(), queuedPointIds: new Set(["x"]) })).toBe("queued");
  });

  it("calls offline when the outbox owes entries even while online", () => {
    expect(connectivityOffline({ online: true, pendingOutboxCount: 2, syncing: false })).toBe(true);
    expect(connectivityOffline({ online: true, pendingOutboxCount: 0, syncing: false })).toBe(false);
    expect(connectivityOffline({ online: false, pendingOutboxCount: 0, syncing: false })).toBe(true);
  });

  it("falls back to the first stop when the selection vanished", () => {
    expect(selectedCluster(VIEW, { pointId: "gone" })?.groupId).toBe(VIEW.clusters[0]?.groupId);
    expect(selectedCluster(VIEW, { pointId: UJI_BRIDGE.id })?.groupId).toBe("group-uji-bridge");
  });

  it("withinArrival honors the 100m owner-locked radius", () => {
    expect(ARRIVAL_PROXIMITY_METERS).toBe(100);
    expect(withinArrival(100)).toBe(true);
    expect(withinArrival(101)).toBe(false);
    expect(withinArrival(undefined)).toBe(false);
  });

  it("clusterDistanceMeters is undefined without a granted fix", () => {
    expect(clusterDistanceMeters(undefined, clusterOfUjiBridge())).toBeUndefined();
    expect(clusterDistanceMeters({ status: "denied" }, clusterOfUjiBridge())).toBeUndefined();
    const granted = { status: "granted" as const, latitude: 34.8918, longitude: 135.8079 };
    expect(clusterDistanceMeters(granted, clusterOfUjiBridge())).toBe(0);
  });
});

describe("distance and copy", () => {
  it("measures a real walking distance within meters", () => {
    const ujiStation = { latitude: 34.8935, longitude: 135.8062 };
    const ujiBridge = { latitude: 34.8918, longitude: 135.8079 };
    const meters = distanceMeters(ujiStation, ujiBridge);
    expect(meters).toBeGreaterThan(150);
    expect(meters).toBeLessThan(350);
  });

  it("formats the offline pill as オフライン · 同期待ち N 件", () => {
    expect(offlinePillText(3, "ja")).toBe("オフライン · 同期待ち 3件");
    expect(offlinePillText(2, "en")).toBe("Offline · queued 2");
    expect(walkProgressText(2, 6, "ja")).toBe("2 / 6 巡礼済");
    expect(proximityText(88, true, "ja")).toBe("現地付近");
    expect(proximityText(240, false, "zh")).toBe("240米");
    expect(proximityText(undefined, false, "en")).toBe("");
    expect(walkLocaleOf({ locale: "zh" })).toBe("zh");
    expect(walkLocaleOf(undefined)).toBe("ja");
  });
});

describe("draft cluster boundary parsing", () => {
  it("accepts the persisted shape and drops malformed entries", () => {
    const valid = JSON.stringify([clusterOfStation(), clusterOfUjiBridge()]);
    expect(parseSeedClusters(valid)).toHaveLength(2);
    const mixed = JSON.stringify([clusterOfStation(), { nope: true }, null]);
    expect(parseSeedClusters(mixed)).toHaveLength(1);
  });

  it("returns empty for corrupt or non-array payloads", () => {
    expect(parseSeedClusters("not json")).toEqual([]);
    expect(parseSeedClusters(JSON.stringify({ clusters: [] }))).toEqual([]);
  });

  it("derives the session-shaped view the surface renders", () => {
    const view = sessionViewOf({ phase: "ready", hydrating: false, hydrationFailed: false, clusters: [clusterOfUjiBridge()], draftId: "d", selection: undefined,
      online: true, pendingOutboxCount: 0, syncing: false, syncedPointIds: new Set(), queuedPointIds: new Set(),
      geo: undefined, fieldPhotoUrls: {}, sharing: false, revision: 7 }, "route-x");
    expect(view.sessionId).toBe("route-x");
    expect(view.stage).toBe("settled");
    expect(view.revision).toBe(7);
    expect(sessionViewOf({ phase: "hydrating", hydrating: true, hydrationFailed: false, clusters: [], draftId: undefined, selection: undefined, online: true,
      pendingOutboxCount: 0, syncing: false, syncedPointIds: new Set(), queuedPointIds: new Set(),
      geo: undefined, fieldPhotoUrls: {}, sharing: false, revision: 0 }, "r").stage).toBe("curating");
  });

  it("production seams are real factories", () => {
    const connectivity = browserConnectivity();
    expect(typeof connectivity.subscribe).toBe("function");
    expect(typeof connectivity.online()).toBe("boolean");
    expect(typeof browserObjectUrls().create).toBe("function");
  });
});
