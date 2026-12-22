/**
 * `PointPostcardCompare` — the Tier-1 field-compare postcard: the anime
 * reference frame and the real-life field photo under one accessible
 * compare slider, the offline 巡礼済 hanko check-in, and the 9:16
 * EXIF-stripped share action. Pure props only — the share blob is produced
 * upstream (EXIF already stripped by the caller); nothing here touches the
 * network, storage, or the clipboard.
 */

import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { Point } from "@animichi/contract";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { StateNotice } from "../../components/ui/StateNotice";
import { cn } from "../../lib/utils";
import { SLIDER_HANDLE_HIT_PX } from "./lib/constants";
import { clampSliderPercent, sliderKeyTarget, sliderValueNow } from "./lib/slider";
import { animeFrameUrlOf, compareIsEmpty, dragDownHandler, dragEndHandler, dragMoveHandler, frameClipStyle, nonEmptyUrl } from "./lib/postcard";
import { HANKO_STAMP_TEXT } from "./lib/postcard";
import type { DragHandlers } from "./lib/postcard";

export type PointPostcardCompareLabels = Readonly<{
  /** Optional prefix naming the surface — "Compare postcard" — so the section landmark reads as a compare, not bare content. */
  postcardLabel?: string;
  sliderLabel: string;
  animeTag: string;
  fieldTag: string;
  animeFrameAlt: string;
  fieldPhotoAlt: string;
  animePlaceholder: string;
  fieldPlaceholder: string;
  checkInLabel: string;
  checkedInLabel: string;
  offlineQueuedLabel: string;
  shareLabel: string;
  sharingLabel: string;
  loadingLabel: string;
  errorTitle: string;
  errorHint: string;
  retryLabel: string;
  emptyTitle: string;
  emptyHint: string;
}>;

export type PointPostcardCompareProps = Readonly<{
  point: Point;
  animeFrameUrl?: string;
  animeFrameAlt?: string;
  fieldPhotoUrl?: string;
  fieldPhotoAlt?: string;
  initialPosition?: number;
  checkedIn?: boolean;
  offlineQueued?: boolean;
  sharing?: boolean;
  disabled?: boolean;
  loading?: boolean;
  error?: string;
  onCheckIn?: (pointId: string) => void;
  onShare?: (pointId: string) => void;
  onRetry?: () => void;
  labels: PointPostcardCompareLabels;
  className?: string;
}>;

/** The section landmark name: the surface prefix plus the Point name, so it reads as a compare, not bare content. */
export function postcardAriaLabel(props: PointPostcardCompareProps): string {
  if (props.labels.postcardLabel === undefined) return props.point.name;
  return `${props.labels.postcardLabel}: ${props.point.name}`;
}

function useSliderDrag(trackRef: Readonly<{ current: HTMLDivElement | null }>, setPosition: (position: number) => void): DragHandlers {
  const dragging = useRef(false);
  return {
    onPointerDown: dragDownHandler(dragging, trackRef, setPosition),
    onPointerMove: dragMoveHandler(dragging, trackRef, setPosition),
    onPointerUp: dragEndHandler(dragging),
    onPointerCancel: dragEndHandler(dragging),
  };
}

/* An empty layer's prompt is centered inside the half the layer actually owns
 * — the field placeholder on the right of the seam, the anime placeholder on
 * the left — so the clipped overlay can never cut the words in half (V4). */
const PLACEHOLDER_REGION: Readonly<Record<"left" | "right", string>> = {
  left: "left-0 right-1/2",
  right: "left-1/2 right-0",
};

function FrameLayer({ url, alt, placeholder, clipped, side }: Readonly<{ url: string | undefined; alt: string; placeholder: string; clipped: number | undefined; side: "left" | "right" }>) {
  const clip = frameClipStyle(clipped);
  if (url !== undefined) return <img src={url} alt={alt} className="absolute inset-0 h-full w-full object-cover" style={clip} draggable={false} />;
  return (
    <div className={cn("absolute inset-y-0 flex items-center justify-center bg-surface-subtle px-3", PLACEHOLDER_REGION[side])} style={clip}>
      <span className="text-center text-caption text-ink-secondary">{placeholder}</span>
    </div>
  );
}

/* Corner frame tags sit in the top corners as semi-opaque washi pills —
 * never centered, so the 44px ⇔ handle at the split can never cover them. */
function frameTagClass(side: "left" | "right"): string {
  const corner = side === "left" ? "left-3" : "right-3";
  return cn("absolute top-3 rounded-full border border-hairline bg-surface/85 px-2.5 py-1 text-caption font-medium text-ink", corner);
}

function FrameTags({ labels }: Readonly<{ labels: PointPostcardCompareLabels }>) {
  return (
    <>
      <span aria-hidden="true" className={frameTagClass("left")}>{labels.animeTag}</span>
      <span aria-hidden="true" className={frameTagClass("right")}>{labels.fieldTag}</span>
    </>
  );
}

function sliderHandleStyle(position: number): Readonly<{ left: string; minWidth: string; minHeight: string }> {
  const hit = `${String(SLIDER_HANDLE_HIT_PX)}px`;
  return { left: `${String(sliderValueNow(position))}%`, minWidth: hit, minHeight: hit };
}

function SliderVisuals({ position }: Readonly<{ position: number }>) {
  const percentLeft = `${String(sliderValueNow(position))}%`;
  return (
    <>
      <span aria-hidden="true" className="absolute inset-y-0 w-0.5 bg-on-inari opacity-80" style={{ left: percentLeft }} />
      <span aria-hidden="true" className="absolute top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-hairline bg-surface text-caption font-semibold text-ink" style={sliderHandleStyle(position)}>⇔</span>
    </>
  );
}

function sliderKeyboardHandler(position: number, setPosition: (position: number) => void) {
  return (event: KeyboardEvent<HTMLDivElement>) => {
    const target = sliderKeyTarget(event.key, position, event.shiftKey);
    if (target === undefined) return;
    event.preventDefault();
    setPosition(target);
  };
}

function CompareSlider({ position, setPosition, sliderLabel, disabled, trackRef, drag }: Readonly<{ position: number; setPosition: (position: number) => void; sliderLabel: string; disabled: boolean; trackRef: Readonly<{ current: HTMLDivElement | null }>; drag: DragHandlers }>) {
  return (
    <div ref={trackRef} role="slider" tabIndex={disabled ? -1 : 0} aria-valuemin={0} aria-valuemax={100} aria-valuenow={sliderValueNow(position)}
      aria-label={sliderLabel} aria-disabled={disabled || undefined} onKeyDown={disabled ? undefined : sliderKeyboardHandler(position, setPosition)}
      onPointerDown={disabled ? undefined : drag.onPointerDown} onPointerMove={drag.onPointerMove} onPointerUp={drag.onPointerUp}
      onPointerCancel={drag.onPointerCancel} className="v4-focus-ring absolute inset-0 cursor-ew-resize touch-none">
      <SliderVisuals position={position} />
    </div>
  );
}

function CheckInStamped({ labels, offlineQueued }: Readonly<{ labels: PointPostcardCompareLabels; offlineQueued: boolean }>) {
  const queued = offlineQueued ? <Badge tone="warning">{labels.offlineQueuedLabel}</Badge> : null;
  const stamp = <Badge tone="hanko"><span lang="ja">{HANKO_STAMP_TEXT}</span></Badge>;
  return <span className="inline-flex items-center gap-2"><span role="img" aria-label={labels.checkedInLabel}>{stamp}</span>{queued}</span>;
}

function CheckInSection({ props }: Readonly<{ props: PointPostcardCompareProps }>) {
  const { point, checkedIn = false, offlineQueued = false, disabled = false, onCheckIn, labels } = props;
  if (checkedIn) return <CheckInStamped labels={labels} offlineQueued={offlineQueued} />;
  if (onCheckIn === undefined) return null;
  const checkIn = () => {
    onCheckIn(point.id);
  };
  return <Button variant="secondary" disabled={disabled} onClick={checkIn}>{labels.checkInLabel}</Button>;
}

function ShareSection({ props }: Readonly<{ props: PointPostcardCompareProps }>) {
  const { point, sharing = false, disabled = false, onShare, labels } = props;
  if (onShare === undefined) return null;
  const share = () => {
    onShare(point.id);
  };
  return <Button variant="primary" loading={sharing} disabled={disabled} onClick={share}>{sharing ? labels.sharingLabel : labels.shareLabel}</Button>;
}

/* The field photo is the unclipped base layer so it stays visible on the
 * RIGHT under the 現地 tag; the anime frame rides on top clipped from the
 * right by the slider position, so it shows on the LEFT under アニメ. */
function frameLayersOf(props: PointPostcardCompareProps, position: number) {
  const { point, animeFrameUrl, animeFrameAlt, fieldPhotoUrl, fieldPhotoAlt, labels } = props;
  return (
    <>
      <FrameLayer url={nonEmptyUrl(fieldPhotoUrl)} alt={fieldPhotoAlt ?? labels.fieldPhotoAlt} placeholder={labels.fieldPlaceholder} clipped={undefined} side="right" />
      <FrameLayer url={animeFrameUrlOf(point, animeFrameUrl)} alt={animeFrameAlt ?? labels.animeFrameAlt} placeholder={labels.animePlaceholder} clipped={sliderValueNow(position)} side="left" />
    </>
  );
}

function CompareFrame({ props, position, setPosition, trackRef, drag }: Readonly<{ props: PointPostcardCompareProps; position: number; setPosition: (position: number) => void; trackRef: Readonly<{ current: HTMLDivElement | null }>; drag: DragHandlers }>) {
  return (
    <div className="relative aspect-[4/5] w-full overflow-hidden rounded-t-2xl bg-surface-subtle lg:max-h-[54dvh]">
      {frameLayersOf(props, position)}
      <FrameTags labels={props.labels} />
      <CompareSlider position={position} setPosition={setPosition} sliderLabel={props.labels.sliderLabel} disabled={props.disabled === true} trackRef={trackRef} drag={drag} />
    </div>
  );
}

function bodyNotice(props: PointPostcardCompareProps) {
  const { loading = false, error, onRetry, labels } = props;
  if (loading) return <StateNotice state="loading" label={labels.loadingLabel} rows={4} className="m-3" />;
  if (error !== undefined) return <StateNotice state="error" title={labels.errorTitle} hint={labels.errorHint} retryLabel={labels.retryLabel} onRetry={onRetry} className="m-3" />;
  return null;
}

function CompareBody({ props, position, setPosition, trackRef, drag }: Readonly<{ props: PointPostcardCompareProps; position: number; setPosition: (position: number) => void; trackRef: Readonly<{ current: HTMLDivElement | null }>; drag: DragHandlers }>) {
  const notice = bodyNotice(props);
  if (notice !== null) return notice;
  const empty = compareIsEmpty(animeFrameUrlOf(props.point, props.animeFrameUrl), nonEmptyUrl(props.fieldPhotoUrl));
  if (empty) return <StateNotice state="empty" title={props.labels.emptyTitle} hint={props.labels.emptyHint} className="m-3" />;
  return <CompareFrame props={props} position={position} setPosition={setPosition} trackRef={trackRef} drag={drag} />;
}

function readoutOf(position: number, showSlider: boolean) {
  if (!showSlider) return null;
  return <span className="shrink-0 text-caption tabular-nums text-ink-secondary">{`${String(sliderValueNow(position))}%`}</span>;
}

/* Two calm rows: the Point name gets the whole first row with the readout
 * flush right, the actions wrap freely on the second — the 375px footer no
 * longer crushes 宇治橋 into an ellipsis. */
function footerTitleRowOf(props: PointPostcardCompareProps, position: number, showSlider: boolean) {
  return (
    <div className="flex items-center gap-2">
      <span className="min-w-0 flex-1 truncate text-body font-medium text-ink" lang="ja">{props.point.name}</span>
      {readoutOf(position, showSlider)}
    </div>
  );
}

/* Loading and disabled read through the controls' own native state — never
 * an opacity wash, which dilutes contrast below the WCAG floor. */
function footerActionRowOf(props: PointPostcardCompareProps) {
  return <div className="flex flex-wrap items-center gap-2"><CheckInSection props={props} /><ShareSection props={props} /></div>;
}

function PostcardFooter({ props, position, showSlider }: Readonly<{ props: PointPostcardCompareProps; position: number; showSlider: boolean }>) {
  return <div className="flex flex-col gap-1 border-t border-separator px-4 py-3">{footerTitleRowOf(props, position, showSlider)}{footerActionRowOf(props)}</div>;
}

function useCompareSlider(initialPosition: number | undefined) {
  const [position, setPositionState] = useState(() => clampSliderPercent(initialPosition ?? 50));
  const trackRef = useRef<HTMLDivElement | null>(null);
  const setPosition = (next: number) => {
    setPositionState(clampSliderPercent(next));
  };
  return { position, setPosition, trackRef, drag: useSliderDrag(trackRef, setPosition) };
}

export { animeFrameUrlOf, compareIsEmpty, nonEmptyUrl } from "./lib/postcard";

/** True when the interactive compare slider is actually on screen — the percent readout exists only with it. */
export function compareShowsSlider(props: PointPostcardCompareProps): boolean {
  if (props.loading === true || props.error !== undefined) return false;
  return !compareIsEmpty(animeFrameUrlOf(props.point, props.animeFrameUrl), nonEmptyUrl(props.fieldPhotoUrl));
}

export function PointPostcardCompare(props: PointPostcardCompareProps) {
  const { position, setPosition, trackRef, drag } = useCompareSlider(props.initialPosition);
  return (
    <section aria-label={postcardAriaLabel(props)} className={cn("min-w-0 overflow-hidden rounded-2xl border border-hairline bg-surface", props.className)}>
      <CompareBody props={props} position={position} setPosition={setPosition} trackRef={trackRef} drag={drag} />
      <PostcardFooter props={props} position={position} showSlider={compareShowsSlider(props)} />
    </section>
  );
}
