/**
 * Pure arithmetic for the postcard compare slider: clamping, keyboard
 * stepping, and pointer-to-percent conversion. Units are explicit: every
 * position is a percentage of the track width, 0–100.
 */

import {
  SLIDER_KEY_STEP_PERCENT,
  SLIDER_MAX_PERCENT,
  SLIDER_SHIFT_STEP_PERCENT,
} from "./constants";

/** Clamp a percent position into the inclusive 0–100 range. */
export function clampSliderPercent(position: number): number {
  if (position < 0) return 0;
  if (position > SLIDER_MAX_PERCENT) return SLIDER_MAX_PERCENT;
  return position;
}

/** Round a slider position to whole percents for the accessible readout. */
export function sliderValueNow(position: number): number {
  return Math.round(clampSliderPercent(position));
}

/** The percent position a horizontal pointer offset maps to on a track. */
export function percentFromPointer(offsetXPx: number, trackWidthPx: number): number {
  if (trackWidthPx <= 0) return 0;
  return clampSliderPercent((offsetXPx / trackWidthPx) * SLIDER_MAX_PERCENT);
}

/**
 * The next slider position for one keyboard key. Arrow keys step by
 * `SLIDER_KEY_STEP_PERCENT`, Shift widens the step to
 * `SLIDER_SHIFT_STEP_PERCENT`; Home/End jump to the ends. An unrelated key
 * returns undefined so the caller leaves the default behaviour alone.
 */
export function sliderKeyTarget(key: string, position: number, shiftKey: boolean): number | undefined {
  const step = shiftKey ? SLIDER_SHIFT_STEP_PERCENT : SLIDER_KEY_STEP_PERCENT;
  if (key === "ArrowLeft" || key === "ArrowDown") return clampSliderPercent(position - step);
  if (key === "ArrowRight" || key === "ArrowUp") return clampSliderPercent(position + step);
  if (key === "Home") return 0;
  if (key === "End") return SLIDER_MAX_PERCENT;
  return undefined;
}
