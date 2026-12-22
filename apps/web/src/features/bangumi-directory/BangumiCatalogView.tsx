/**
 * `BangumiCatalogView` — the calm editorial `/anime` index of Bangumi works.
 * Pure props: immutable entries, a controlled search box and callbacks. No
 * network, no storage, no transport — the route wrapper owns every read.
 * Visual law: Kyoto washi flatness, deterministic hue accent per work, no
 * nested cards, no decorative imagery — the works themselves are the content.
 */

import { TextInput, StateNotice } from "../../components/ui/index";
import { cn } from "../../lib/utils";
import { filterCatalogEntries } from "./lib/filter";
import { placeLang } from "../../lib/text-script";
import type { BangumiCatalogEntry, DirectoryCopy } from "./lib/types";
import { HueAccent } from "./HueAccent";

export type BangumiCatalogViewProps = Readonly<{
  entries: readonly BangumiCatalogEntry[];
  copy: DirectoryCopy;
  /** Controlled search term; the wrapper owns the state. */
  query: string;
  onQueryChange: (query: string) => void;
  onOpenBangumi: (bangumiId: string) => void;
  /** The non-content readout states; `ready` renders the cards. */
  dataState: "ready" | "loading" | "error";
  onRetry?: () => void;
  className?: string;
}>;

type EntryCardProps = Readonly<{ entry: BangumiCatalogEntry; copy: DirectoryCopy; onOpenBangumi: (bangumiId: string) => void }>;

function CatalogEntryTitle({ entry }: Readonly<{ entry: BangumiCatalogEntry }>) {
  return (
    <span className="flex flex-col gap-0.5">
      <span lang="ja" className="text-body font-semibold text-ink">{entry.title}</span>
      {entry.localizedTitle === undefined ? null : <span className="text-caption text-ink-secondary">{entry.localizedTitle}</span>}
    </span>
  );
}

function CityFact({ city, unknownLabel }: Readonly<{ city: string | undefined; unknownLabel: string }>) {
  if (city === undefined) return <span>{unknownLabel}</span>;
  return <span lang={placeLang(city)}>{city}</span>;
}

/* The meta line indents by exactly the hue dot's width plus the title row's
 * gap (w-3 + gap-3 = 24px), so the count reads under the TITLE text rather
 * than drifting left of the whole lockup (Pixel QA r1). */
function CatalogEntryMeta({ entry, copy }: Readonly<{ entry: BangumiCatalogEntry; copy: DirectoryCopy }>) {
  return (
    <span className="ml-6 flex items-center gap-2 text-caption text-ink-secondary">
      <span className="tabular-nums">{copy.pointsCountLabel(entry.pointsCount)}</span>
      <span aria-hidden="true">·</span>
      <CityFact city={entry.city} unknownLabel={copy.regionUnknownLabel} />
    </span>
  );
}

/* Kyoto washi rows are flat: one hairline-divided column, no nested card
 * boxes — the works carry the rhythm, not the chrome. */
const ROW_FRAME =
  "ui-tap v4-focus-ring flex w-full flex-col gap-1 px-1 py-3 text-left"
  + " transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none"
  + " hover:bg-surface-subtle active:bg-surface-subtle";

function CatalogEntryCard({ entry, copy, onOpenBangumi }: EntryCardProps) {
  return (
    <li>
      <button type="button" onClick={() => { onOpenBangumi(entry.bangumiId); }} className={ROW_FRAME}>
        <span className="flex items-center gap-3"><HueAccent hueDegrees={entry.hueDegrees} /><CatalogEntryTitle entry={entry} /></span>
        <CatalogEntryMeta entry={entry} copy={copy} />
      </button>
    </li>
  );
}

function CatalogList({ entries, copy, onOpenBangumi }: Readonly<{ entries: readonly BangumiCatalogEntry[]; copy: DirectoryCopy; onOpenBangumi: (bangumiId: string) => void }>) {
  return (
    <ul className="flex flex-col divide-y divide-hairline border-y border-hairline">
      {entries.map((entry) => <CatalogEntryCard key={entry.bangumiId} entry={entry} copy={copy} onOpenBangumi={onOpenBangumi} />)}
    </ul>
  );
}

function catalogStateNotice(props: BangumiCatalogViewProps, filteredCount: number) {
  const copy = props.copy;
  if (props.dataState === "loading") return <StateNotice state="loading" label={copy.loadingLabel} rows={5} />;
  if (props.dataState === "error") return <StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={props.onRetry} />;
  if (props.entries.length === 0) return <StateNotice state="empty" title={copy.emptyCatalogTitle} hint={copy.emptyCatalogHint} />;
  if (filteredCount === 0) return <StateNotice state="empty" title={copy.emptyFilterTitle} hint={copy.emptyFilterHint} />;
  return null;
}

function CatalogContent(props: BangumiCatalogViewProps) {
  const filtered = filterCatalogEntries(props.entries, props.query);
  const notice = catalogStateNotice(props, filtered.length);
  if (notice !== null) return notice;
  return <CatalogList entries={filtered} copy={props.copy} onOpenBangumi={props.onOpenBangumi} />;
}

function SearchBox({ copy, query, onQueryChange }: Readonly<{ copy: DirectoryCopy; query: string; onQueryChange: (query: string) => void }>) {
  return (
    <TextInput
      label={copy.searchLabel}
      placeholder={copy.searchPlaceholder}
      value={query}
      onChange={(event) => { onQueryChange(event.currentTarget.value); }}
    />
  );
}

/* The page ground spans the whole viewport so no seam can appear below the
 * content in either appearance; the editorial column is the calm centered
 * reading measure inside it. */
export function BangumiCatalogView(props: BangumiCatalogViewProps) {
  return (
    <div className={cn("flex min-h-full w-full flex-col bg-washi text-ink", props.className)}>
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-8 sm:px-6">
        <SearchBox copy={props.copy} query={props.query} onQueryChange={props.onQueryChange} />
        <CatalogContent {...props} />
      </div>
    </div>
  );
}
