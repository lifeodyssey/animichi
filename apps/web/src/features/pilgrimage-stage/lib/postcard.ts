/**
 * Pure compare helpers of the pilgrimage-stage postcard — URL normalization,
 * emptiness, clip styles, slider drag handler factories, and the hanko stamp
 * constant. No React, no host IO.
 */

import type { PointerEvent } from "react";
import type { Point } from "@animichi/contract";
import { percentFromPointer } from "./slider";

/** The stamped hanko text is constant Japanese regardless of locale — the localized name rides the accessible label. */
export const HANKO_STAMP_TEXT = "巡礼済";

/** Trimmed non-empty media URL, or undefined — an empty or whitespace-only string is never a valid frame. */
export function nonEmptyUrl(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  const trimmed = url.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** The anime frame URL: the explicit prop wins, the Point's own screenshot is the standing fallback. */
export function animeFrameUrlOf(point: Point, animeFrameUrl: string | undefined): string | undefined {
  return nonEmptyUrl(animeFrameUrl ?? point.screenshot_url);
}

/** Empty means: neither an anime frame nor a field photo exists — nothing to slide at all. */
export function compareIsEmpty(effectiveAnimeUrl: string | undefined, fieldPhotoUrl: string | undefined): boolean {
  return effectiveAnimeUrl === undefined && fieldPhotoUrl === undefined;
}

export type DragHandlers = Readonly<{
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
}>;

/** The clip style of the top frame layer at one split percent, or none when the layer is the unclipped base. */
export function frameClipStyle(clipped: number | undefined): Readonly<{ clipPath: string }> | undefined {
  return clipped === undefined ? undefined : { clipPath: `inset(0 ${String(100 - clipped)}% 0 0)` };
}

/** The slider percent of one pointer x, or undefined when the track is not mounted (a detached drag end). */
function pointerPercent(trackRef: Readonly<{ current: HTMLDivElement | null }>, clientX: number): number | undefined {
  const track = trackRef.current;
  if (track === null) return undefined;
  const rect = track.getBoundingClientRect();
  return percentFromPointer(clientX - rect.left, rect.width);
}

export function dragDownHandler(dragging: { current: boolean }, trackRef: Readonly<{ current: HTMLDivElement | null }>, setPosition: (position: number) => void) {
  return (event: PointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    const percent = pointerPercent(trackRef, event.clientX);
    if (percent !== undefined) setPosition(percent);
  };
}

export function dragMoveHandler(dragging: { current: boolean }, trackRef: Readonly<{ current: HTMLDivElement | null }>, setPosition: (position: number) => void) {
  return (event: PointerEvent<HTMLDivElement>) => {
    const percent = dragging.current ? pointerPercent(trackRef, event.clientX) : undefined;
    if (percent !== undefined) setPosition(percent);
  };
}

export function dragEndHandler(dragging: { current: boolean }) {
  return () => {
    dragging.current = false;
  };
}
