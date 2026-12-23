/**
 * `BangumiDetailView` — the `/anime/$bangumiId` Point directory. Pure props:
 * immutable rows, live selection state and callbacks; the route wrapper owns
 * every read and the navigation. Three contracts are load-bearing here:
 *
 * 1. Dynamic hue: the surface re-derives the accent token family from the
 *    Bangumi's deterministic hue (scoped `bangumi-hue-surface`, both
 *    appearances), never overriding text or background tokens.
 * 2. Virtualization: beyond `POINT_LIST_VIRTUALIZATION_THRESHOLD` rows the
 *    list renders only the visible window plus overscan rows, positioned over
 *    one full-height spacer; `aria-setsize` always reports the true total and
 *    `aria-posinset` the true 1-based position, so the a11y tree stays honest
 *    about rows the DOM does not carry.
 * 3. Multi-select handoff: selection lives outside the windowing, so a pick
 *    survives any scroll; it is capped by `MAX_ITINERARY_POINTS` and leaves
 *    through the `onStartItinerary` callback only.
 *
 * The shell is the page: the washi ground spans the whole viewport (no seam
 * below the content in either appearance), and the editorial column centers
 * inside it. The scroll viewport flexes between header and selection bar, so
 * the bar never floats mid-viewport and rows never clip mid-glyph.
 */

import { useMemo } from "react";
import { Button, StateNotice } from "../../components/ui/index";
import { cn } from "../../lib/utils";
import { MAX_ITINERARY_POINTS, POINT_LIST_VIRTUALIZATION_THRESHOLD } from "./lib/constants";
import { selectionIsFull, togglePointSelection } from "./lib/selection";
import type { DirectoryCopy, DirectoryLocale, PointSelection } from "./lib/types";
import { HueAccent, hueStyle } from "./HueAccent";
import { FlatPointList, VirtualPointList, type ListSharedProps } from "./point-rows";
import "./directory.css";

export type BangumiDetailViewProps = Readonly<{
  bangumiId: string;
  /** The work's own title as the catalog serves it (B5): the page's h1 is
   * the REAL work name, never the bare id. Absent on a broken-ingest wire —
   * the headline falls back to the id it already was. */
  workTitle?: string;
  /** The localized work title the catalog knows (zh today, C2). */
  workTitleCn?: string;
  /** The interface language in force: zh headlines `workTitleCn`; ja/en keep
   * the Japanese original. */
  locale?: DirectoryLocale;
  /** Number of distinct regions the overview clusters into, for the
   * subtitle's region count. */
  regionCount?: number;
  hueDegrees: number;
  rows: readonly import("./lib/types").DirectoryPointRow[];
  selectedPointIds: readonly string[];
  onSelectionChange: (pointIds: readonly string[]) => void;
  onStartItinerary: (selection: PointSelection) => void;
  copy: DirectoryCopy;
  /** Restored scroll position of the directory list, in px; applied on mount. */
  initialScrollTopPx?: number;
  /** Reports the live scroll position so a wrapper can persist it across navigation. */
  onScrollChange?: (scrollTopPx: number) => void;
  dataState?: "ready" | "loading" | "error";
  onRetry?: () => void;
  className?: string;
}>;

function SelectionCount({ count, full, copy }: Readonly<{ count: number; full: boolean; copy: DirectoryCopy }>) {
  return (
    <>
      <span className="tabular-nums text-caption text-ink-secondary" aria-live="polite">{copy.selectedCountLabel(count, MAX_ITINERARY_POINTS)}</span>
      {full ? <span className="text-caption text-warning-ink">{copy.selectionFullHint}</span> : null}
    </>
  );
}

/* A disabled CTA keeps quiet paper and readable ink instead of washed-out
 * accent translucency — scoped to this button only; the shared primitive
 * stays untouched. */
const DISABLED_CTA = "disabled:opacity-100 disabled:border disabled:border-hairline disabled:bg-washi disabled:text-ink-secondary";

function SelectionActions({ copy, disabled, onClear, onStart }: Readonly<{ copy: DirectoryCopy; disabled: boolean; onClear: () => void; onStart: () => void }>) {
  return (
    <><Button variant="ghost" className="px-3.5" disabled={disabled} onClick={onClear}>{copy.clearSelectionLabel}</Button>
      <Button variant="primary" className={cn(DISABLED_CTA, "gap-1.5 px-3.5")} disabled={disabled} onClick={onStart}><span>{copy.startItineraryLabel}</span><span aria-hidden="true">→</span></Button></>
  );
}

function SelectionBar({ count, full, copy, onClear, onStart }: Readonly<{ count: number; full: boolean; copy: DirectoryCopy; onClear: () => void; onStart: () => void }>) {
  return (
    <div className="sticky bottom-[calc(var(--size-capsule)+0.5rem)] z-[var(--z-panel)] -mx-4 flex flex-wrap items-center gap-2.5 border-t-[length:var(--hairline)] border-separator bg-washi px-4 py-3 sm:-mx-6 sm:px-6 md:bottom-0">
      <SelectionCount count={count} full={full} copy={copy} /><span className="flex-1" /><SelectionActions copy={copy} disabled={count === 0} onClear={onClear} onStart={onStart} />
    </div>
  );
}

function DetailStates({ state, copy, onRetry }: Readonly<{ state: "loading" | "error"; copy: DirectoryCopy; onRetry?: (() => void) | undefined }>) {
  if (state === "loading") return <StateNotice state="loading" label={copy.loadingLabel} rows={6} />;
  return <StateNotice state="error" title={copy.errorTitle} hint={copy.errorHint} retryLabel={copy.retryLabel} onRetry={onRetry} />;
}

interface DetailBodyProps extends ListSharedProps {
  readonly dataState: "ready" | "loading" | "error";
  readonly onRetry?: (() => void) | undefined;
  readonly initialScrollTopPx?: number | undefined;
  readonly onScrollChange?: ((scrollTopPx: number) => void) | undefined;
}

function DetailRows({ initialScrollTopPx, onScrollChange, ...shared }: ListSharedProps & Pick<DetailBodyProps, "initialScrollTopPx" | "onScrollChange">) {
  if (shared.rows.length > POINT_LIST_VIRTUALIZATION_THRESHOLD) {
    return <VirtualPointList {...shared} initialScrollTopPx={initialScrollTopPx ?? 0} onScrollChange={onScrollChange} />;
  }
  return <FlatPointList {...shared} />;
}

function DetailBody({ dataState, onRetry, ...listProps }: DetailBodyProps) {
  if (dataState === "loading" || dataState === "error") return <DetailStates state={dataState} copy={listProps.copy} onRetry={onRetry} />;
  if (listProps.rows.length === 0) return <StateNotice state="empty" title={listProps.copy.noPointsTitle} hint={listProps.copy.noPointsHint} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DetailRows {...listProps} initialScrollTopPx={listProps.initialScrollTopPx} onScrollChange={listProps.onScrollChange} />
    </div>
  );
}

/* B5 (Pixel QA r1): the detail page carried no identity of its own — the
 * visitor landing on `/anime/<id>` read a bare point table under the shell
 * and could not tell WHICH work they were looking at. The h1 is the work's
 * real title (data, so `lang="ja"` like every Japanese proper noun), the
 * subtitle counts the regions and spots the directory serves, and the hue
 * dot ties the headline to the accent strip the rows below carry. A wire
 * that omits the title falls back to the bare id the page always had. */
type DetailHeading = Readonly<{ text: string; lang: "ja" | undefined; subtitle: string | undefined }>;

/** The h1's identity: zh headlines the Chinese title (no `lang="ja"`) and
 * demotes the distinct Japanese original to a subtitle; ja/en keep the
 * Japanese original as the headline. */
function headingOf(locale: DirectoryLocale, workTitle: string | undefined, workTitleCn: string | undefined, bangumiId: string): DetailHeading {
  const zhTitle = locale === "zh" && workTitleCn !== undefined && workTitleCn !== "" ? workTitleCn : undefined;
  if (zhTitle === undefined) {
    return { text: workTitle ?? bangumiId, lang: workTitle === undefined ? undefined : "ja", subtitle: undefined };
  }
  return { text: zhTitle, lang: undefined, subtitle: workTitle === undefined || workTitle === zhTitle ? undefined : workTitle };
}

function DetailTitle({ hueDegrees, heading }: Readonly<{ hueDegrees: number; heading: DetailHeading }>) {
  return (
    <span className="flex items-center gap-3"><HueAccent hueDegrees={hueDegrees} variant="dot" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <h1 lang={heading.lang} className="m-0 font-display text-[1.5rem] font-semibold leading-tight text-ink">{heading.text}</h1>
        {heading.subtitle === undefined ? null : <p lang="ja" className="text-caption text-ink-secondary">{heading.subtitle}</p>}
      </span>
    </span>
  );
}

/* The subtitle carries the counts only — the directory's NAME belongs to
 * the section h2 below: the h1 names the work, the h2 names its point
 * directory, and the rows sit under it. The empty state's accessible
 * structure depends on that landmark (the a11y e2e pair pins it), and a
 * heading nested inside the subtitle paragraph would be no heading at all.
 * The counts sit under the TITLE text, indented by the hue dot's width plus
 * the lockup gap (w-3 + gap-3 = 24px), matching the catalog rows (P3). */
function DetailHeader({ hueDegrees, copy, count, bangumiId, workTitle, workTitleCn, locale, regionCount }: Readonly<{ hueDegrees: number; copy: DirectoryCopy; count: number; bangumiId: string; workTitle?: string; workTitleCn?: string; locale?: DirectoryLocale; regionCount?: number }>) {
  const regions = copy.regionsCountLabel(regionCount ?? 0);
  const subtitle = `${regions} · ${copy.pointsCountLabel(count)}`;
  const heading = headingOf(locale ?? "ja", workTitle, workTitleCn, bangumiId);
  const counts = <p className="tabular-nums ml-6 text-caption text-ink-secondary">{subtitle}</p>;
  const section = <h2 className="m-0 font-display text-[1.0625rem] font-semibold text-ink">{copy.directoryHeading}</h2>;
  return <header className="flex flex-col gap-1"><DetailTitle hueDegrees={hueDegrees} heading={heading} />{counts}{section}</header>;
}

function startSelection(props: BangumiDetailViewProps): PointSelection {
  return { bangumiId: props.bangumiId, pointIds: props.selectedPointIds };
}

function DetailFooter(props: BangumiDetailViewProps) {
  const bar = {
    count: props.selectedPointIds.length,
    full: selectionIsFull(props.selectedPointIds),
    copy: props.copy,
    onClear: () => { props.onSelectionChange([]); },
    onStart: () => { props.onStartItinerary(startSelection(props)); },
  };
  return <SelectionBar {...bar} />;
}

function useToggleSelection(selectedPointIds: readonly string[], onSelectionChange: (ids: readonly string[]) => void): (pointId: string) => void {
  return useMemo(
    () => (pointId: string) => { onSelectionChange(togglePointSelection(selectedPointIds, pointId)); },
    [selectedPointIds, onSelectionChange],
  );
}

function detailBodyProps(props: BangumiDetailViewProps, selected: ReadonlySet<string>, onToggle: (pointId: string) => void): DetailBodyProps {
  const scroll = { initialScrollTopPx: props.initialScrollTopPx, onScrollChange: props.onScrollChange };
  const list = { rows: props.rows, copy: props.copy, selected, full: selectionIsFull(props.selectedPointIds), hueDegrees: props.hueDegrees, onToggle };
  return { dataState: props.dataState ?? "ready", onRetry: props.onRetry, ...scroll, ...list };
}

function DetailColumn(props: BangumiDetailViewProps & Readonly<{ selected: ReadonlySet<string>; onToggle: (pointId: string) => void }>) {
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col gap-4 px-4 py-8 sm:px-6">
      <DetailHeader hueDegrees={props.hueDegrees} copy={props.copy} count={props.rows.length} bangumiId={props.bangumiId} workTitle={props.workTitle} workTitleCn={props.workTitleCn} locale={props.locale} regionCount={props.regionCount} />
      <DetailBody {...detailBodyProps(props, props.selected, props.onToggle)} />
      <DetailFooter {...props} />
    </div>
  );
}

function DetailSurface(props: BangumiDetailViewProps & Readonly<{ selected: ReadonlySet<string>; onToggle: (pointId: string) => void }>) {
  return (
    <div data-anime={props.bangumiId} style={hueStyle(props.hueDegrees)} className={cn("bangumi-hue-surface flex min-h-full w-full flex-col bg-washi text-ink", props.className)}>
      <DetailColumn {...props} />
    </div>
  );
}

export function BangumiDetailView(props: BangumiDetailViewProps) {
  const selected = useMemo(() => new Set(props.selectedPointIds), [props.selectedPointIds]);
  const onToggle = useToggleSelection(props.selectedPointIds, props.onSelectionChange);
  return <DetailSurface {...props} selected={selected} onToggle={onToggle} />;
}
