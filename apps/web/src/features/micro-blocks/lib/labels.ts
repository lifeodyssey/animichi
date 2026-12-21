/**
 * Localized chrome copy for the four micro-blocks. The block content itself
 * (labels, summaries, questions) is authored by the agent inside the payload;
 * this module owns only the renderer chrome a machine cannot infer from the
 * payload: the transit/walk strip units, the Point opening-hours state names,
 * and the fail-closed plain-text notice. Japanese is the authored default —
 * `labels` on `MicroBlockRenderer` overrides per story or consumer locale.
 */

import type { PointHoursState } from "@animichi/contract";

export type MicroBlockLabels = Readonly<{
  /** Unit caption under the transit minute readout, e.g. "電車". */
  transitUnit: string;
  /** Unit caption under the walk minute readout, e.g. "徒歩". */
  walkUnit: string;
  /** Accessible + visible caption for the minutes figure, e.g. "分". */
  minutesUnit: string;
  /** Opening-hours state names keyed by the contract enum. */
  pointHours: Readonly<Record<PointHoursState, string>>;
  /** Fail-closed notice rendered when a payload fails validation. */
  invalidBlockNotice: string;
}>;

export const DEFAULT_MICRO_BLOCK_LABELS: MicroBlockLabels = {
  transitUnit: "電車",
  walkUnit: "徒歩",
  minutesUnit: "分",
  pointHours: {
    open: "営業中",
    closing_soon: "まもなく閉店",
    closed: "本日休業",
    hours_unknown: "営業時間不明",
  },
  invalidBlockNotice: "この回答は表示できません",
};

/** Merge a partial locale override over the Japanese defaults. */
export function microBlockLabels(overrides?: Partial<MicroBlockLabels>): MicroBlockLabels {
  if (overrides === undefined) return DEFAULT_MICRO_BLOCK_LABELS;
  return {
    ...DEFAULT_MICRO_BLOCK_LABELS,
    ...overrides,
    pointHours: overrides.pointHours ?? DEFAULT_MICRO_BLOCK_LABELS.pointHours,
  };
}
