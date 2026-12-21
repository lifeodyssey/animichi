/**
 * `TransitWalkStrip` — the per-leg time readout. The contract forbids
 * ambiguity: transit minutes and walk minutes are never summed into one
 * number, so the strip renders two adjacent tabular-figure segments, each
 * carrying its own unit caption (電車 / 徒歩). Figures use `tabular-nums`
 * per the two-typeface token law — time digits never jump column to column.
 */

import { cn } from "../../lib/utils";
import { DEFAULT_MICRO_BLOCK_LABELS, type MicroBlockLabels } from "./lib/labels";

export type TransitWalkStripBlockProps = Readonly<{
  transitMinutes: number;
  walkMinutes: number;
  labels?: MicroBlockLabels;
  className?: string;
}>;

function MinuteSegment({ minutes, unit, minutesUnit }: Readonly<{ minutes: number; unit: string; minutesUnit: string }>) {
  return (
    <span className="inline-flex items-baseline gap-1">
      <span className="text-caption text-ink-secondary">{unit}</span>
      <span className="tabular-nums text-prose font-semibold text-ink">{minutes}</span>
      <span className="text-caption text-ink-secondary">{minutesUnit}</span>
    </span>
  );
}

export function TransitWalkStripBlock({ transitMinutes, walkMinutes, labels = DEFAULT_MICRO_BLOCK_LABELS, className }: TransitWalkStripBlockProps) {
  return (
    <span className={cn("inline-flex items-center gap-3 rounded-full border border-hairline bg-surface px-4 py-2", className)}>
      <MinuteSegment minutes={transitMinutes} unit={labels.transitUnit} minutesUnit={labels.minutesUnit} />
      <span aria-hidden="true" className="h-4 w-px bg-separator" />
      <MinuteSegment minutes={walkMinutes} unit={labels.walkUnit} minutesUnit={labels.minutesUnit} />
    </span>
  );
}
