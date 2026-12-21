/**
 * Pure handoff helpers: the Point-selection → `/chat` search-params mapping.
 * The keys (`bangumiId`, `pointIds`) are the typed contract of
 * `parseChatSearch`; the wire form joins the selection order with commas,
 * and the serializer encodes reserved characters exactly once.
 */

import type { PointSelection } from "./types";

/** The search object a `/chat` navigation carries for the handoff. */
export interface ChatHandoffSearch {
  readonly bangumiId: string;
  readonly pointIds: string;
}

/** Serialize one selection into the typed `/chat` search object. */
export function handoffSearchOf(selection: PointSelection): ChatHandoffSearch {
  return { bangumiId: selection.bangumiId, pointIds: selection.pointIds.join(",") };
}

/** Parse the wire form back into the selection's id list, dropping blanks. */
export function handoffPointIds(pointIds: string): readonly string[] {
  return pointIds.split(",").map((id) => id.trim()).filter((id) => id !== "");
}
