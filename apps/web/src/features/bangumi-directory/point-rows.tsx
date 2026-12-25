/**
 * `point-rows.tsx` — the scene gallery of the Bangumi Point directory. The
 * directory reads as a wall of anime stills, not a table: every card leads
 * with its 16:10 scene cover, carries a circular selection indicator that
 * fills with the work's dynamic accent when picked, and captions the scene
 * with its place name and episode line. The cards render inside one scroll
 * container whose position the page remembers across navigation.
 *
 * Selection is not decoration, so the indicator is a crisp 28px ring on the
 * cover — large enough to read at arm's length, and it never overlaps the
 * caption text it would obscure.
 */

import { Fragment, useEffect, useRef } from "react";
import type { ReactNode, UIEvent } from "react";
import { cn } from "../../lib/utils";
import { placeLang } from "../../lib/text-script";
import type { DirectoryCopy, DirectoryPointRow } from "./lib/types";

const CARD_BUTTON_BASE =
  "v4-focus-ring group flex w-full flex-col text-left"
  + " transition-transform duration-[var(--v4-motion-exit)] motion-reduce:transition-none"
  + " disabled:cursor-not-allowed";

function selectionRingClass(selected: boolean): string {
  return cn(
    "absolute right-2 top-2 z-10 flex size-7 items-center justify-center rounded-full border-2 shadow-bar transition-colors duration-[var(--v4-motion-exit)] motion-reduce:transition-none",
    selected ? "border-transparent bg-inari text-on-inari" : "border-white/90 bg-black/25 text-transparent backdrop-blur-sm group-hover:bg-black/40",
  );
}

/** The crisp check a picked card carries inside its accent circle. */
function SelectionCheck() {
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2.5 6.5 4.8 8.8 9.5 3.8" />
    </svg>
  );
}

function coverFrameClass(selected: boolean): string {
  return cn("photo-frame relative aspect-[16/10] w-full overflow-hidden rounded-[10px]", selected ? "ring-2 ring-inari" : "");
}

function SelectionRing({ selected }: Readonly<{ selected: boolean }>) {
  return <span aria-hidden="true" className={selectionRingClass(selected)}><SelectionCheck /></span>;
}

function ToriiCoverFallback({ frame, ring }: Readonly<{ frame: string; ring: ReactNode }>) {
  return (
    <span className={cn(frame, "bg-inari-soft")}>
      <img src="/brand/torii.svg" alt="" width={34} height={34} className="absolute left-1/2 top-1/2 size-8 -translate-x-1/2 -translate-y-1/2 opacity-50" />{ring}
    </span>
  );
}

function SceneCover({ row, selected }: Readonly<{ row: DirectoryPointRow; selected: boolean }>) {
  const ring = <SelectionRing selected={selected} />;
  const frame = coverFrameClass(selected);
  if (row.screenshotUrl !== undefined && row.screenshotUrl !== "") {
    return <span className={frame}><img src={row.screenshotUrl} alt="" loading="lazy" className="block size-full object-cover" />{ring}</span>;
  }
  return <ToriiCoverFallback frame={frame} ring={ring} />;
}

function sceneFacts(row: DirectoryPointRow, copy: DirectoryCopy): readonly ReactNode[] {
  const facts: ReactNode[] = [];
  if (row.episode !== undefined) facts.push(copy.episodeLabel(row.episode));
  if (row.city !== undefined) facts.push(<span lang={placeLang(row.city)}>{row.city}</span>);
  return facts;
}

function SceneMeta({ row, copy }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy }>) {
  const facts = sceneFacts(row, copy);
  if (facts.length === 0) return null;
  return (
    <span className="truncate text-caption text-ink-secondary">
      {facts.map((fact, index) => <Fragment key={index}>{index === 0 ? null : " · "}{fact}</Fragment>)}
    </span>
  );
}

function SceneCaption({ row, copy }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy }>) {
  return (
    <span className="flex min-w-0 flex-col px-0.5 pt-1.5">
      <span lang="ja" className="truncate text-caption font-semibold text-ink">{row.name}</span>
      <SceneMeta row={row} copy={copy} />
    </span>
  );
}

function sceneCardClass(selected: boolean, disabled: boolean): string {
  return cn(CARD_BUTTON_BASE, disabled ? "opacity-45" : "active:scale-[0.985]", selected ? "" : "hover:-translate-y-0.5");
}

interface SceneCardProps {
  readonly row: DirectoryPointRow;
  readonly copy: DirectoryCopy;
  readonly totalRows: number;
  readonly position: number;
  readonly selected: ReadonlySet<string>;
  readonly full: boolean;
  readonly onToggle: (pointId: string) => void;
}

/** One gallery card: the listitem shell carries the position facts, the
 * button the interaction — identical semantics at every window size. */
function SceneCardButton({ row, copy, picked, disabled, onToggle }: Readonly<{ row: DirectoryPointRow; copy: DirectoryCopy; picked: boolean; disabled: boolean; onToggle: () => void }>) {
  return (
    <button type="button" aria-pressed={picked} disabled={disabled} onClick={onToggle} className={sceneCardClass(picked, disabled)}>
      <SceneCover row={row} selected={picked} /><SceneCaption row={row} copy={copy} />
    </button>
  );
}

function SceneCard({ row, copy, totalRows, position, selected, full, onToggle }: SceneCardProps) {
  const picked = selected.has(row.pointId);
  return (
    <div role="listitem" aria-setsize={totalRows} aria-posinset={position}>
      <SceneCardButton row={row} copy={copy} picked={picked} disabled={!picked && full} onToggle={() => { onToggle(row.pointId); }} />
    </div>
  );
}

export interface GalleryProps {
  readonly rows: readonly DirectoryPointRow[];
  readonly copy: DirectoryCopy;
  readonly selected: ReadonlySet<string>;
  readonly full: boolean;
  readonly hueDegrees?: number;
  readonly onToggle: (pointId: string) => void;
  readonly initialScrollTopPx?: number | undefined;
  readonly onScrollChange?: ((scrollTopPx: number) => void) | undefined;
}

function SceneGrid({ rows, copy, selected, full, onToggle }: Omit<GalleryProps, "initialScrollTopPx" | "onScrollChange">) {
  return (
    <div role="list" aria-label={copy.directoryHeading} className="grid grid-cols-2 gap-x-3.5 gap-y-5 pb-4 lg:grid-cols-3">
      {rows.map((row, index) => (
        <SceneCard key={row.pointId} row={row} copy={copy} totalRows={rows.length} position={index + 1} selected={selected} full={full} onToggle={onToggle} />
      ))}
    </div>
  );
}

/* Restoring a position must happen before the first paint the visitor reads:
 * the effect assigns the remembered offset once on mount. The grid renders
 * every card — no windowing — so the restored offset always finds its rows. */
function useRestoredScroll(containerRef: React.RefObject<HTMLDivElement | null>, initialScrollTopPx: number): void {
  useEffect(() => {
    const element = containerRef.current;
    if (element !== null && initialScrollTopPx > 0) element.scrollTop = initialScrollTopPx;
  }, [containerRef, initialScrollTopPx]);
}

/* The shell's fixed chrome the gallery must leave room for: vertical padding,
 * the header block, the selection dock and the gaps between them. The dock
 * floats over the bottom of the scrollport, so the trailing padding inside
 * the grid keeps the final row's caption clear of it. */
const VIEWPORT_CHROME_ALLOWANCE_PX = 208;

function handleScrollOf(onScrollChange: ((px: number) => void) | undefined) {
  return (event: UIEvent<HTMLDivElement>) => { onScrollChange?.(event.currentTarget.scrollTop); };
}

export function SceneGallery(props: GalleryProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  useRestoredScroll(containerRef, props.initialScrollTopPx ?? 0);
  return (
    <div ref={containerRef} onScroll={handleScrollOf(props.onScrollChange)} data-testid="point-directory-scroll" className="min-h-0 w-full flex-1 overflow-y-auto overscroll-contain" style={{ maxHeight: `calc(100dvh - ${String(VIEWPORT_CHROME_ALLOWANCE_PX)}px)` }}>
      <SceneGrid rows={props.rows} copy={props.copy} selected={props.selected} full={props.full} onToggle={props.onToggle} />
    </div>
  );
}
