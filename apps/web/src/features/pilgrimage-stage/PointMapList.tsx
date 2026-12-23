/**
 * `AccessiblePointList` — the synchronized fallback list of the Stage map,
 * colocated with `PointMapCanvas`: numbered in stop order, `aria-current`
 * on the selected Point, keyboard-reachable, emitting the host's selection
 * callback. Pure rendering only.
 */

import { Badge } from "../../components/ui/Badge";
import { cn } from "../../lib/utils";
import type { Point } from "@animichi/contract";
import { bangumiHueOf, bangumiLabelOf } from "./lib/clusters";

function pointRowClass(selected: boolean): string {
  const state = selected ? "bg-inari-soft" : "bg-transparent";
  return cn("ui-tap v4-focus-ring flex w-full flex-wrap items-center gap-3 px-3 text-left active:bg-surface-subtle disabled:cursor-default", state);
}

function cityLineOf(point: Point) {
  if (point.city === undefined) return null;
  return <span lang="ja" className="block truncate text-caption text-ink-secondary">{point.city}</span>;
}

function PointRowText({ point }: Readonly<{ point: Point }>) {
  return (
    <span className="min-w-0 flex-1">
      <span lang="ja" className="block truncate text-body font-medium text-ink">{point.name}</span>
      {cityLineOf(point)}
      <span className="sr-only">{point.title ?? point.name}</span>
    </span>
  );
}

function pressPoint(onSelect: ((pointId: string) => void) | undefined, pointId: string): (() => void) | undefined {
  if (onSelect === undefined) return undefined;
  return () => { onSelect(pointId); };
}

function PointRowButton({ point, index, selected, onSelect }: Readonly<{ point: Point; index: number; selected: boolean; onSelect: ((pointId: string) => void) | undefined }>) {
  return (
    <button type="button" aria-current={selected ? "location" : undefined} aria-pressed={selected} disabled={onSelect === undefined} onClick={pressPoint(onSelect, point.id)} className={pointRowClass(selected)}>
      <span className="w-6 shrink-0 text-center text-caption font-semibold tabular-nums text-ink-secondary">{index + 1}</span>
      <PointRowText point={point} />
      <Badge bangumiHue={bangumiHueOf(point.bangumi_id)}><span lang="ja">{bangumiLabelOf(point)}</span></Badge>
    </button>
  );
}

function PointRow(props: Readonly<{ point: Point; index: number; selected: boolean; onSelect: ((pointId: string) => void) | undefined }>) {
  return (
    <li>
      <PointRowButton {...props} />
    </li>
  );
}

const HIDDEN_LIST =
  "sr-only focus-within:not-sr-only focus-within:absolute focus-within:bottom-4 focus-within:left-4 focus-within:z-20 focus-within:max-h-52 focus-within:w-64 focus-within:overflow-y-auto focus-within:rounded-xl focus-within:bg-surface focus-within:shadow-bar";
const VISIBLE_LIST = "min-h-0 overflow-y-auto border-t border-separator bg-surface sm:border-l sm:border-t-0";

export function AccessiblePointList({ points, selectedPointId, onSelectPoint, listLabel, visuallyHidden = false }: Readonly<{ points: readonly Point[]; selectedPointId: string | undefined; onSelectPoint: ((pointId: string) => void) | undefined; listLabel: string; visuallyHidden?: boolean }>) {
  const rows = points.map((point, index) => (
    <PointRow key={point.id} point={point} index={index} selected={point.id === selectedPointId} onSelect={onSelectPoint} />
  ));
  return <nav aria-label={listLabel} className={visuallyHidden ? HIDDEN_LIST : VISIBLE_LIST}><ul className="divide-y divide-separator">{rows}</ul></nav>;
}
