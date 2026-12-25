/**
 * `BangumiCatalogView` — the airy visual `/anime` index of Bangumi works:
 * Kyoto Mincho headline, a 44px search field with 44px region chips, and a
 * two-to-three column grid of work cards, each leading with its 16:10 key
 * visual (or a quiet torii tile in the work's own hue) above the Kyoto
 * Mincho title and the region/point meta. Pure props: the route wrapper
 * owns every read and the controlled search term.
 */

import { useState } from "react";
import { TextInput, StateNotice } from "../../components/ui/index";
import { cn } from "../../lib/utils";
import { filterCatalogEntries } from "./lib/filter";
import { placeLang } from "../../lib/text-script";
import type { BangumiCatalogEntry, DirectoryCopy } from "./lib/types";
import { HueAccent, hueStyle } from "./HueAccent";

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

function CityFact({ city, unknownLabel }: Readonly<{ city: string | undefined; unknownLabel: string }>) {
  if (city === undefined) return <span>{unknownLabel}</span>;
  return <span lang={placeLang(city)}>{city}</span>;
}

interface RegionOption {
  readonly city: string;
  readonly count: number;
}

function regionOptions(entries: readonly BangumiCatalogEntry[]): readonly RegionOption[] {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    if (entry.city === undefined || entry.city === "") continue;
    counts.set(entry.city, (counts.get(entry.city) ?? 0) + 1);
  }
  return [...counts].map(([city, count]) => ({ city, count }));
}

function regionMatches(entry: BangumiCatalogEntry, region: string | null): boolean {
  return region === null || entry.city === region;
}

const COVER_FRAME = "photo-frame relative aspect-[16/10] w-full overflow-hidden rounded-[10px] bg-surface-subtle";

function HueCoverFallback({ entry, frame }: Readonly<{ entry: BangumiCatalogEntry; frame: string }>) {
  return (
    <span aria-hidden="true" style={hueStyle(entry.hueDegrees)} className={frame}>
      <span className="absolute inset-0 bg-bangumi opacity-[0.14]" />
      <img src="/brand/torii.svg" alt="" width={40} height={40} className="absolute left-1/2 top-1/2 size-10 -translate-x-1/2 -translate-y-1/2 opacity-45" />
    </span>
  );
}

function CatalogCover({ entry }: Readonly<{ entry: BangumiCatalogEntry }>) {
  const cover = entry.coverUrl;
  if (cover !== undefined && cover !== "") {
    return <span className={COVER_FRAME}><img src={cover} alt="" loading="lazy" className="block size-full object-cover" /></span>;
  }
  return <HueCoverFallback entry={entry} frame={COVER_FRAME} />;
}

function CatalogEntryMeta({ entry, copy }: Readonly<{ entry: BangumiCatalogEntry; copy: DirectoryCopy }>) {
  return (
    <span className="flex items-center gap-2 text-caption text-ink-secondary">
      <span className="tabular-nums">{copy.pointsCountLabel(entry.pointsCount)}</span>
      <span aria-hidden="true">·</span>
      <CityFact city={entry.city} unknownLabel={copy.regionUnknownLabel} />
    </span>
  );
}

/* The cards breathe on the washi ground: no hairline rows, no ERP table —
 * the work's own key visual carries the rhythm. */
const CARD_FRAME =
  "v4-focus-ring group flex w-full flex-col text-left"
  + " transition-transform duration-[var(--v4-motion-exit)] motion-reduce:transition-none"
  + " hover:-translate-y-0.5 active:scale-[0.985]";

function CatalogTitleLine({ entry, copy }: Readonly<{ entry: BangumiCatalogEntry; copy: DirectoryCopy }>) {
  return <span className="flex items-center gap-2"><span lang="ja" className="min-w-0 truncate font-display text-[1.0625rem] font-semibold text-ink">{entry.title}</span><span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-surface-subtle px-2.5 py-0.5 text-caption font-semibold text-ink-secondary"><HueAccent hueDegrees={entry.hueDegrees} />{copy.pointsCountLabel(entry.pointsCount)}</span></span>;
}

function CatalogCardBody({ entry, copy }: Readonly<{ entry: BangumiCatalogEntry; copy: DirectoryCopy }>) {
  return <span className="flex min-w-0 flex-1 flex-col gap-1 px-0.5 pt-2"><CatalogTitleLine entry={entry} copy={copy} />{entry.localizedTitle === undefined ? null : <span className="truncate text-caption text-ink-secondary">{entry.localizedTitle}</span>}<CatalogEntryMeta entry={entry} copy={copy} /></span>;
}

function CatalogEntryCard({ entry, copy, onOpenBangumi }: Readonly<{ entry: BangumiCatalogEntry; copy: DirectoryCopy; onOpenBangumi: (bangumiId: string) => void }>) {
  return <li><button type="button" onClick={() => { onOpenBangumi(entry.bangumiId); }} className={CARD_FRAME}><CatalogCover entry={entry} /><CatalogCardBody entry={entry} copy={copy} /></button></li>;
}

function CatalogList({ entries, copy, onOpenBangumi }: Readonly<{ entries: readonly BangumiCatalogEntry[]; copy: DirectoryCopy; onOpenBangumi: (bangumiId: string) => void }>) {
  return (
    <ul className="m-0 grid list-none grid-cols-1 gap-x-4 gap-y-6 p-0 sm:grid-cols-2 lg:grid-cols-3">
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

function RegionChip({ label, selected, onSelect }: Readonly<{ label: string; selected: boolean; onSelect: () => void }>) {
  return (
    <button type="button" aria-pressed={selected} onClick={onSelect} className="v4-focus-ring inline-flex h-11 shrink-0 items-center rounded-full border border-hairline bg-surface px-1 text-caption">
      <span className={cn("inline-flex h-8 items-center rounded-full px-3 font-semibold", selected ? "bg-inari-soft text-ink" : "text-ink-secondary")}>{label}</span>
    </button>
  );
}

function FilterBar({ copy, cities, region, onRegion }: Readonly<{ copy: DirectoryCopy; cities: readonly RegionOption[]; region: string | null; onRegion: (next: string | null) => void }>) {
  return (
    <div role="group" aria-label={copy.regionFilterLabel} className="flex flex-wrap items-center gap-2">
      <RegionChip label={copy.allRegionsLabel} selected={region === null} onSelect={() => { onRegion(null); }} />
      {cities.map((city) => <RegionChip key={city.city} label={`${city.city} (${String(city.count)})`} selected={region === city.city} onSelect={() => { onRegion(city.city); }} />)}
    </div>
  );
}

function SearchRow({ copy, query, onQueryChange }: Readonly<{ copy: DirectoryCopy; query: string; onQueryChange: (query: string) => void }>) {
  return (
    <div className="flex items-end gap-2.5">
      <div className="min-w-0 flex-1">
        <TextInput label={copy.searchLabel} placeholder={copy.searchPlaceholder} value={query} onChange={(event) => { onQueryChange(event.currentTarget.value); }} />
      </div>
      <button type="button" onClick={() => { onQueryChange(""); }} className="v4-focus-ring inline-flex h-11 shrink-0 items-center rounded-full border border-hairline bg-washi px-4 text-caption font-semibold text-ink hover:bg-surface-subtle">{copy.clearFiltersLabel}</button>
    </div>
  );
}

function CatalogHeader({ copy }: Readonly<{ copy: DirectoryCopy }>) {
  return (
    <header className="flex flex-col gap-1">
      <h1 className="sr-only m-0 font-display text-[1.5rem] font-semibold leading-tight text-ink md:not-sr-only">{copy.catalogTitle}</h1>
      <p className="m-0 text-caption text-ink-secondary">{copy.catalogSubtitle}</p>
    </header>
  );
}

function CatalogContent(props: BangumiCatalogViewProps & Readonly<{ region: string | null }>) {
  const byRegion = props.entries.filter((entry) => regionMatches(entry, props.region));
  const filtered = filterCatalogEntries(byRegion, props.query);
  const notice = catalogStateNotice(props, filtered.length);
  if (notice !== null) return notice;
  return <CatalogList entries={filtered} copy={props.copy} onOpenBangumi={props.onOpenBangumi} />;
}

function CatalogColumn({ props, region, onRegion }: Readonly<{ props: BangumiCatalogViewProps; region: string | null; onRegion: (next: string | null) => void }>) {
  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-1 flex-col gap-4 px-4 py-8 sm:px-6">
      <CatalogHeader copy={props.copy} /><SearchRow copy={props.copy} query={props.query} onQueryChange={props.onQueryChange} />
      <FilterBar copy={props.copy} cities={regionOptions(props.entries)} region={region} onRegion={onRegion} /><CatalogContent {...props} region={region} />
    </div>
  );
}

/* The page ground spans the whole viewport so no seam can appear below the
 * content in either appearance; the editorial column is the calm centered
 * reading measure inside it. */
export function BangumiCatalogView(props: BangumiCatalogViewProps) {
  const [region, setRegion] = useState<string | null>(null);
  return <div className={cn("flex min-h-full w-full flex-col bg-washi text-ink", props.className)}><CatalogColumn props={props} region={region} onRegion={setRegion} /></div>;
}
