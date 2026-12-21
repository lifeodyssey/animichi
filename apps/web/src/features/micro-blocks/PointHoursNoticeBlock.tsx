/**
 * `PointHoursNotice` — one Point's opening-hours state as a semantic Washi
 * `Badge` plus the optional agent-authored detail sentence. The state name
 * itself is chrome (a closed enum), so it comes from `labels.pointHours`,
 * never from the payload — a Japanese UI never shows a raw `closing_soon`
 * enum key, and a screen reader voices the localized word. `pointId` is
 * identity data for the host, not display copy.
 */

import type { PointHoursState } from "@animichi/contract";
import { Badge } from "../../components/ui/Badge";
import { cn } from "../../lib/utils";
import { DEFAULT_MICRO_BLOCK_LABELS, type MicroBlockLabels } from "./lib/labels";
import { pointHoursTone } from "./lib/point-hours";

export type PointHoursNoticeBlockProps = Readonly<{
  pointId: string;
  state: PointHoursState;
  detail?: string;
  labels?: MicroBlockLabels;
  className?: string;
}>;

function DetailLine({ detail }: Readonly<{ detail: string | undefined }>) {
  if (detail === undefined) return null;
  return <span className="text-caption text-ink-secondary">{detail}</span>;
}

export function PointHoursNoticeBlock({ state, detail, labels = DEFAULT_MICRO_BLOCK_LABELS, className }: PointHoursNoticeBlockProps) {
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-2", className)}>
      <Badge tone={pointHoursTone(state)}>{labels.pointHours[state]}</Badge>
      <DetailLine detail={detail} />
    </span>
  );
}
