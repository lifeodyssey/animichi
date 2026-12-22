/**
 * `SearchResultPoints` — the pilgrimage spots a place-selection answer
 * found, as a row of Washi chips. Tapping one is the host's own candidate
 * lane: the point plans into the session-scoped draft through
 * `onSelectPoint`, which is host interaction wiring and never part of the
 * agent-authored payload — the strict wire schema validates only `points`.
 */

import type { ResultPoint } from "@animichi/contract";
import { Chip } from "../../components/ui/Badge";
import { cn } from "../../lib/utils";

export type SearchResultPointsBlockProps = Readonly<{
  points: readonly ResultPoint[];
  disabled?: boolean;
  onSelectPoint?: (pointId: string) => void;
  className?: string;
}>;

function ResultPointChip({ point, disabled, onSelectPoint }: Readonly<{ point: ResultPoint; disabled: boolean; onSelectPoint: ((pointId: string) => void) | undefined }>) {
  return (
    <Chip tone="inari" disabled={disabled} onSelect={onSelectPoint === undefined ? undefined : () => { onSelectPoint(point.id); }}>
      {point.name}
    </Chip>
  );
}

export function SearchResultPointsBlock({ points, disabled = false, onSelectPoint, className }: SearchResultPointsBlockProps) {
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {points.map((point) => <ResultPointChip key={point.id} point={point} disabled={disabled} onSelectPoint={onSelectPoint} />)}
    </div>
  );
}
