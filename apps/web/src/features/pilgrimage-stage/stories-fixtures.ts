/**
 * Real Kyoto/Uji anime-pilgrimage fixtures for the pilgrimage-stage stories
 * and tests — Points from 《響け！ユーフォニアム》 (Hibike! Euphonium) around
 * Uji and 《ちはやふる》 at Ōmi Jingū, shaped exactly as `@animichi/contract`'s
 * `Point`. Coordinates are the real places; screenshot URLs are stable
 * fixture paths, never live upstream requests.
 */

import type { Point } from "@animichi/contract";
import type { ItinerarySessionView, PointClusterView } from "../itinerary-session/contract";

/** A flat-color SVG postcard frame as a data URI — zero network, zero mocks: the
 * story renders real `<img>` content without any fixture file on disk. */
export function flatPhotoDataUri(hexColor: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1000"><rect width="800" height="1000" fill="${hexColor}"/><text x="400" y="500" text-anchor="middle" font-size="48" fill="#ffffff">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const EUPHONIUM_ID = "bangumi-euphonium";
const CHIHAYAFURU_ID = "bangumi-chihayafuru";

function pointOf(partial: Readonly<Partial<Point>> & Readonly<Pick<Point, "id" | "name" | "latitude" | "longitude">>): Point {
  return {
    bangumi_id: EUPHONIUM_ID,
    title: "響け！ユーフォニアム",
    screenshot_url: flatPhotoDataUri("#c8553d", partial.name),
    ...partial,
  };
}

export const UJI_BRIDGE: Point = pointOf({
  id: "point-uji-bridge",
  name: "宇治橋",
  name_cn: "宇治桥",
  episode: 5,
  latitude: 34.8918,
  longitude: 135.8079,
  city: "宇治市",
});

export const BYODOIN: Point = pointOf({
  id: "point-byodoin",
  name: "平等院",
  name_cn: "平等院",
  episode: 5,
  latitude: 34.8894,
  longitude: 135.8077,
  city: "宇治市",
});

export const UJI_SHRINE: Point = pointOf({
  id: "point-uji-shrine",
  name: "宇治神社",
  name_cn: "宇治神社",
  episode: 8,
  latitude: 34.8897,
  longitude: 135.8104,
  city: "宇治市",
});

export const UJIGAMI_SHRINE: Point = pointOf({
  id: "point-ujigami-shrine",
  name: "宇治上神社",
  name_cn: "宇治上神社",
  episode: 8,
  latitude: 34.8919,
  longitude: 135.8113,
  city: "宇治市",
});

export const KEIHAN_UJI_STATION: Point = pointOf({
  id: "point-keihan-uji",
  name: "京阪宇治駅",
  name_cn: "京阪宇治站",
  episode: 1,
  latitude: 34.8935,
  longitude: 135.8062,
  city: "宇治市",
});

export const AGATA_SHRINE: Point = pointOf({
  id: "point-agata-shrine",
  name: "県神社",
  name_cn: "县神社",
  episode: 8,
  latitude: 34.8906,
  longitude: 135.8051,
  city: "宇治市",
});

export const OMI_JINGU: Point = pointOf({
  id: "point-omi-jingu",
  name: "近江神宮",
  name_cn: "近江神宫",
  bangumi_id: CHIHAYAFURU_ID,
  title: "ちはやふる",
  episode: 3,
  latitude: 34.9874,
  longitude: 135.8693,
  city: "大津市",
});

/** The uji-bridge colocated cluster carries one swap candidate, exercising the swap chips. */
export function clusterOfUjiBridge(): PointClusterView {
  return {
    groupId: "group-uji-bridge",
    anchorPoint: UJI_BRIDGE,
    memberPoints: [UJI_BRIDGE, BYODOIN],
    swapCandidates: [BYODOIN],
    duration: { transitMinutes: 0, walkMinutes: 4, dwellMinutes: 30 },
  };
}

export function clusterOfShrines(): PointClusterView {
  return {
    groupId: "group-uji-shrines",
    anchorPoint: UJI_SHRINE,
    memberPoints: [UJI_SHRINE, UJIGAMI_SHRINE],
    swapCandidates: [UJIGAMI_SHRINE, AGATA_SHRINE, UJI_BRIDGE],
    duration: { transitMinutes: 0, walkMinutes: 7, dwellMinutes: 40 },
  };
}

export function clusterOfStation(): PointClusterView {
  return {
    groupId: "group-keihan-uji",
    anchorPoint: KEIHAN_UJI_STATION,
    memberPoints: [KEIHAN_UJI_STATION],
    swapCandidates: [],
    duration: { transitMinutes: 12, walkMinutes: 9, dwellMinutes: 5 },
  };
}

export function clusterOfOmiJingu(): PointClusterView {
  return {
    groupId: "group-omi-jingu",
    anchorPoint: OMI_JINGU,
    memberPoints: [OMI_JINGU],
    swapCandidates: [],
    duration: { transitMinutes: 34, walkMinutes: 12, dwellMinutes: 60 },
  };
}

/** A four-stop Uji walking day plus the one far shrine — five curated stops. */
export function ujiClusters(): readonly PointClusterView[] {
  return [clusterOfStation(), clusterOfUjiBridge(), clusterOfShrines(), clusterOfOmiJingu()];
}

/** A session view carrying the Uji clusters, settled and ready. */
export function sessionViewOf(overrides?: Partial<ItinerarySessionView>): ItinerarySessionView {
  return { sessionId: "session-story", stage: "settled", seed: undefined, clusters: ujiClusters(), microBlocks: [],
    error: undefined, undoAvailableUntil: undefined, revision: 1, ...overrides };
}
