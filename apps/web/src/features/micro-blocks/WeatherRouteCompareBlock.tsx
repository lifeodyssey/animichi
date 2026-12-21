/**
 * `WeatherRouteCompare` — the two-date weather comparison surface. Flat
 * Kyoto washi: one surface, two columns divided by a single 1px hairline
 * that rotates from horizontal to vertical at the small fold; zero nested
 * cards, zero shadows. Content is agent-authored payload text, rendered as
 * plain text nodes — the renderer never interprets markup. This block has
 * no chrome copy (both columns are fully agent-authored), so unlike its
 * siblings it takes no `labels` prop.
 */

import { cn } from "../../lib/utils";

export type WeatherRouteCompareBlockProps = Readonly<{
  firstLabel: string;
  firstSummary: string;
  secondLabel: string;
  secondSummary: string;
  className?: string;
}>;

function CompareColumn({ label, summary }: Readonly<{ label: string; summary: string }>) {
  return (
    <div className="flex min-w-0 flex-col gap-1 p-4">
      <span className="text-caption font-semibold text-ink-secondary">{label}</span>
      <p className="prose-measure text-body text-ink">{summary}</p>
    </div>
  );
}

export function WeatherRouteCompareBlock({ firstLabel, firstSummary, secondLabel, secondSummary, className }: WeatherRouteCompareBlockProps) {
  return (
    <section className={cn("grid grid-cols-1 divide-y divide-hairline overflow-hidden rounded-2xl border border-hairline bg-surface sm:grid-cols-2 sm:divide-x sm:divide-y-0", className)}>
      <CompareColumn label={firstLabel} summary={firstSummary} />
      <CompareColumn label={secondLabel} summary={secondSummary} />
    </section>
  );
}
