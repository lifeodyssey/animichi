/**
 * Pure mapping from the contract's opening-hours enum onto the Washi Badge
 * tone family. `closing_soon` reads as the warm warning pair rather than a
 * red negative — the Point is still visitable; `hours_unknown` is neutral
 * information, never an alarm.
 */

import type { PointHoursState } from "@animichi/contract";
import type { BadgeTone } from "../../../components/ui/Badge";

export function pointHoursTone(state: PointHoursState): BadgeTone {
  if (state === "open") return "positive";
  if (state === "closing_soon") return "warning";
  if (state === "closed") return "negative";
  return "neutral";
}
