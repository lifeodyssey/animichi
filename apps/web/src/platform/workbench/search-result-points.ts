/**
 * The one validated projector a `results.rows` payload ever passes through:
 * row-by-row — a malformed row drops out instead of sinking the whole
 * answer, and the cap is the contract's own. BOTH the live stream
 * translation (`chat-stream-adapter`) and the reload hydration
 * (`history-reader`) project through this exact lane, so a row the stream
 * once rendered is bit-for-bit the row a reload restores.
 */

import { MAX_RESULT_POINTS } from "@animichi/contract";

/** One selectable pilgrimage spot: the id the pick submits, the name the button shows. */
export interface SearchResultPoint {
  readonly id: string;
  readonly name: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function resultPointOf(row: unknown): SearchResultPoint[] {
  if (!isRecord(row) || typeof row.id !== "string" || row.id === "") return [];
  if (typeof row.name !== "string" || row.name === "") return [];
  return [{ id: row.id, name: row.name }];
}

/** The validated, capped points one `data.results.rows` payload carries —
 * empty when the intent is not a search or no row validates. */
export function searchResultPointsOf(intent: string, data: unknown): readonly SearchResultPoint[] {
  if (intent !== "search_nearby" && intent !== "search_bangumi") return [];
  const record = isRecord(data) ? data : {};
  const results = isRecord(record.results) ? record.results : undefined;
  const rows = Array.isArray(results?.rows) ? results.rows : [];
  return rows.flatMap((row) => resultPointOf(row)).slice(0, MAX_RESULT_POINTS);
}
