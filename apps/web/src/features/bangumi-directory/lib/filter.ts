/**
 * Pure catalog filtering: case-insensitive substring matching over the work
 * title (both languages), the city and the region metadata a card carries.
 * Search state is the caller's; these functions never mutate their inputs.
 */

import type { BangumiCatalogEntry } from "./types";

/** Normalize one query term: trimmed, lowercased; empty terms match nothing. */
export function normalizeQuery(term: string): string {
  return term.trim().toLowerCase();
}

/** Whether one catalog entry answers the normalized query. */
export function entryMatchesQuery(entry: BangumiCatalogEntry, query: string): boolean {
  if (query === "") return true;
  return searchableText(entry).some((text) => text.includes(query));
}

function searchableText(entry: BangumiCatalogEntry): readonly string[] {
  return [entry.title, entry.localizedTitle ?? "", entry.city ?? ""].map((text) => text.toLowerCase());
}

/** Filter the catalog by the raw (unnormalized) query, preserving catalog order. */
export function filterCatalogEntries(
  entries: readonly BangumiCatalogEntry[],
  term: string,
): readonly BangumiCatalogEntry[] {
  const query = normalizeQuery(term);
  if (query === "") return entries;
  return entries.filter((entry) => entryMatchesQuery(entry, query));
}
