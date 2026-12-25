/**
 * Pure projections of the catalog wire DTOs into the directory view models.
 * The hue derivation is passed in as a function argument — the module stays
 * pure-props end to end and the one canonical implementation
 * (`itinerary-session/bangumi-hue.ts`) is supplied by the composing layer,
 * so the feature never imports across another feature's internals.
 */

import type { AnimeOverview, BangumiDirectoryPoint, PopularBangumi } from "@animichi/contract";
import type { BangumiCatalogEntry, DirectoryPointRow, DirectoryLocale } from "./types";

/** The hue derivation signature: deterministic degrees for one Bangumi id. */
export type HueDerivation = (bangumiId: string) => number;

function optionalText(value: string | null): string | undefined {
  return value === null || value === "" ? undefined : value;
}

function catalogIdentity(row: PopularBangumi, hueFor: HueDerivation): Pick<BangumiCatalogEntry, "bangumiId" | "title" | "hueDegrees" | "coverUrl"> {
  return { bangumiId: row.bangumi_id, title: row.title, hueDegrees: hueFor(row.bangumi_id), coverUrl: optionalText(row.cover_url) };
}

/** Project one popular-ranking row into a catalog entry. `title_cn` is only
 * surfaced on the zh locale — the ja catalog never leaks a Chinese subtitle. */
export function projectCatalogEntry(row: PopularBangumi, hueFor: HueDerivation, locale: DirectoryLocale = "ja"): BangumiCatalogEntry {
  const localizedTitle = locale === "zh" ? optionalText(row.title_cn) : undefined;
  const display = { localizedTitle, city: optionalText(row.city) };
  const facts = { pointsCount: row.points_count };
  return { ...catalogIdentity(row, hueFor), ...display, ...facts };
}

/** Project the whole ranking, preserving the wire order. */
export function projectCatalogEntries(rows: readonly PopularBangumi[], hueFor: HueDerivation, locale: DirectoryLocale = "ja"): readonly BangumiCatalogEntry[] {
  return rows.map((row) => projectCatalogEntry(row, hueFor, locale));
}

function optionalCount(value: number | null): number | undefined {
  return value ?? undefined;
}

/** Project one wire directory point into a directory row. */
export function projectDirectoryRow(point: BangumiDirectoryPoint): DirectoryPointRow {
  const identity = { pointId: point.id, name: point.name, latitude: point.lat, longitude: point.lng, screenshotUrl: optionalText(point.screenshot_url) };
  const facts = { episode: optionalCount(point.episode), timeSeconds: optionalCount(point.time_seconds), city: point.city };
  return { ...identity, ...facts };
}

/** The overview's directory rows in wire (scene) order. Absent `points` —
 * a reader pinned to the pre-directory document — projects as empty, which
 * the detail view honestly renders as its empty state. */
export function projectDirectoryRows(overview: AnimeOverview): readonly DirectoryPointRow[] {
  return (overview.points ?? []).map(projectDirectoryRow);
}
