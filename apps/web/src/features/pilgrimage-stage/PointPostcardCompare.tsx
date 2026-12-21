/**
 * `PointPostcardCompare` — the Tier-1 field-compare postcard: the anime
 * reference frame and the real-life field photo under one accessible
 * compare slider, the offline 巡礼済 hanko check-in, and the 9:16
 * EXIF-stripped share action. Pure props only — the share blob is produced
 * upstream (EXIF already stripped by the caller); nothing here touches the
 * network, storage, or the clipboard.
 */

import { useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import type { Point } from "@animichi/contract";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { StateNotice } from "../../components/ui/StateNotice";
import { cn } from "../../lib/utils";
import { SLIDER_HANDLE_HIT_PX } from "./lib/constants";
import { clampSliderPercent, percentFromPointer, sliderKeyTarget, sliderValueNow } from "./lib/slider";

export type PointPostcardCompareLabels = Readonly<{
  /** Optional prefix naming the surface — "Compare postcard" — so the section landmark reads as a compare, not bare content. */
  postcardLabel?: string;
  sliderLabel: string;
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

/** The anime frame URL: the explicit prop wins, the Point's own screenshot is the standing fallback. */
export function animeFrameUrlOf(point: Point, animeFrameUrl: string | undefined): string | undefined {
  const url = animeFrameUrl ?? point.screenshot_url;
  return url === "" ? undefined : url;
}

/** Empty means: neither an anime frame nor a field photo exists — nothing to slide at all. */
export function compareIsEmpty(effectiveAnimeUrl: string | undefined, fieldPhotoUrl: string | undefined): boolean {
  return effectiveAnimeUrl === undefined && fieldPhotoUrl === undefined;
}

type DragHandlers = Readonly<{
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
}>;

/** The slider percent of one pointer x, or undefined when the track is not mounted (a detached drag end). */
function pointerPercent(trackRef: Readonly<{ current: HTMLDivElement | null }>, clientX: number): number | undefined {
  const track = trackRef.current;
  if (track === null) return undefined;
  const rect = track.getBoundingClientRect();
  return percentFromPointer(clientX - rect.left, rect.width);
}

function dragDownHandler(dragging: { current: boolean }, trackRef: Readonly<{ current: HTMLDivElement | null }>, setPosition: (position: number) => void) {
  return (event: PointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    const percent = pointerPercent(trackRef, event.clientX);
    if (percent !== undefined) setPosition(percent);
  };
}

function dragMoveHandler(dragging: { current: boolean }, trackRef: Readonly<{ current: HTMLDivElement | null }>, setPosition: (position: number) => void) {
  return (event: PointerEvent<HTMLDivElement>) => {
    const percent = dragging.current ? pointerPercent(trackRef, event.clientX) : undefined;
    if (percent !== undefined) setPosition(percent);
  };
}

function dragEndHandler(dragging: { current: boolean }) {
  return () => {
    dragging.current = false;
  };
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

function frameClipStyle(clipped: number | undefined): Readonly<{ clipPath: string }> | undefined {
  return clipped === undefined ? undefined : { clipPath: `inset(0 ${String(100 - clipped)}% 0 0)` };
}

function FrameLayer({ url, alt, placeholder, clipped }: Readonly<{ url: string | undefined; alt: string; placeholder: string; clipped: number | undefined }>) {
  const clip = frameClipStyle(clipped);
  if (url !== undefined) return <img src={url} alt={alt} className="absolute inset-0 h-full w-full object-cover" style={clip} draggable={false} />;
  return (
    <div className="absolute inset-0 flex items-center justify-center bg-surface-subtle" style={clip}>
      <span className="px-6 text-center text-caption text-ink-secondary">{placeholder}</span>
    </div>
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
      aria-label={sliderLabel} aria-disabled={disabled || undefined} onKeyDown={sliderKeyboardHandler(position, setPosition)}
      onPointerDown={disabled ? undefined : drag.onPointerDown} onPointerMove={drag.onPointerMove} onPointerUp={drag.onPointerUp}
      onPointerCancel={drag.onPointerCancel} className="v4-focus-ring absolute inset-0 cursor-ew-resize touch-none">
      <SliderVisuals position={position} />
    </div>
  );
}

function CheckInStamped({ labels, offlineQueued }: Readonly<{ labels: PointPostcardCompareLabels; offlineQueued: boolean }>) {
  const queued = offlineQueued ? <Badge tone="warning">{labels.offlineQueuedLabel}</Badge> : null;
  return <span className="inline-flex items-center gap-2"><Badge tone="hanko"><span lang="ja">{labels.checkedInLabel}</span></Badge>{queued}</span>;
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

function CompareFrame({ props, position, setPosition, trackRef, drag }: Readonly<{ props: PointPostcardCompareProps; position: number; setPosition: (position: number) => void; trackRef: Readonly<{ current: HTMLDivElement | null }>; drag: DragHandlers }>) {
  const { point, animeFrameUrl, animeFrameAlt, fieldPhotoUrl, fieldPhotoAlt, disabled = false, labels } = props;
  return (
    <div className="relative aspect-[4/5] w-full overflow-hidden rounded-t-2xl bg-surface-subtle">
      <FrameLayer url={animeFrameUrlOf(point, animeFrameUrl)} alt={animeFrameAlt ?? labels.animeFrameAlt} placeholder={labels.animePlaceholder} clipped={undefined} />
      <FrameLayer url={fieldPhotoUrl} alt={fieldPhotoAlt ?? labels.fieldPhotoAlt} placeholder={labels.fieldPlaceholder} clipped={sliderValueNow(position)} />
      <CompareSlider position={position} setPosition={setPosition} sliderLabel={labels.sliderLabel} disabled={disabled} trackRef={trackRef} drag={drag} />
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
  const empty = compareIsEmpty(animeFrameUrlOf(props.point, props.animeFrameUrl), props.fieldPhotoUrl);
  if (empty) return <StateNotice state="empty" title={props.labels.emptyTitle} hint={props.labels.emptyHint} className="m-3" />;
  return <CompareFrame props={props} position={position} setPosition={setPosition} trackRef={trackRef} drag={drag} />;
}

function PostcardFooter({ props, position }: Readonly<{ props: PointPostcardCompareProps; position: number }>) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-separator px-4 py-3">
      <span className="text-caption tabular-nums text-ink-secondary">{`${String(sliderValueNow(position))}%`}</span>
      <span className="min-w-0 flex-1 truncate text-body font-medium text-ink" lang="ja">{props.point.name}</span>
      <CheckInSection props={props} />
      <ShareSection props={props} />
    </div>
  );
}

function useCompareSlider(initialPosition: number | undefined) {
  const [position, setPositionState] = useState(() => clampSliderPercent(initialPosition ?? 50));
  const trackRef = useRef<HTMLDivElement | null>(null);
  const setPosition = (next: number) => {
    setPositionState(clampSliderPercent(next));
  };
  return { position, setPosition, trackRef, drag: useSliderDrag(trackRef, setPosition) };
}

export function PointPostcardCompare(props: PointPostcardCompareProps) {
  const { position, setPosition, trackRef, drag } = useCompareSlider(props.initialPosition);
  return (
    <section aria-label={postcardAriaLabel(props)} className={cn("min-w-0 overflow-hidden rounded-2xl border border-hairline bg-surface", props.className)}>
      <CompareBody props={props} position={position} setPosition={setPosition} trackRef={trackRef} drag={drag} />
      <PostcardFooter props={props} position={position} />
    </section>
  );
}
