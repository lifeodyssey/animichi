/**
 * Washi `StateNotice` — the three non-content states of any v4 surface:
 * `empty` (nothing here yet, with the fox-soft warmth), `loading` (skeleton
 * rows that breathe on the subtle token ground, standing still for
 * reduced-motion readers) and `error` (an alert with an inline retry action,
 * never a dead end). Every state announces itself to a screen reader at the
 * right urgency: status for empty/loading, alert for error.
 */

import type { ReactNode } from "react";
import "./ui.css";
import { Skeleton } from "../../lib/Skeleton";
import { cn } from "../../lib/utils";

export type StateNoticeProps =
  | Readonly<{ state: "empty"; title: string; hint?: string; className?: string; children?: ReactNode }>
  | Readonly<{ state: "loading"; label?: string; rows?: number; className?: string }>
  | Readonly<{ state: "error"; title: string; hint?: string; retryLabel?: string; onRetry?: () => void; className?: string }>;

const DEFAULT_ROWS = 3;

/* Loading rows are the repo's one shared `<Skeleton>` (`src/lib/Skeleton`)
 * — `.claude/rules/css.md` forbids hand-written `animate-pulse` placeholders
 * and this component is the rule's single implementation: `aria-hidden`, the
 * `motion-reduce` still contract, and the caller-owned corner/width. */
function widthFor(index: number): string {
  if (index % 3 === 0) return "w-full";
  return index % 3 === 1 ? "w-3/4" : "w-1/2";
}

function LoadingRows({ rows }: Readonly<{ rows: number }>) {
  return (
    <div className="flex w-full flex-col gap-3">
      {Array.from({ length: rows }, (_, index) => <Skeleton key={index} className={cn("h-4 rounded", widthFor(index))} />)}
    </div>
  );
}

function EmptyNotice({ title, hint, className, children }: Readonly<{ title: string; hint?: string; className?: string; children?: ReactNode }>) {
  return (
    <div role="status" className={cn("flex flex-col items-center gap-2 rounded-2xl border border-hairline bg-fox-soft px-4 py-8 text-center", className)}>
      <span className="text-prose font-semibold text-fox-ink">{title}</span>
      {hint === undefined ? null : <span className="text-caption text-ink-secondary">{hint}</span>}
      {children}
    </div>
  );
}

function LoadingNotice({ label = "読み込み中", rows = DEFAULT_ROWS, className }: Readonly<{ label?: string; rows?: number; className?: string }>) {
  return (
    <div role="status" aria-label={label} className={cn("flex flex-col gap-2 rounded-2xl border border-hairline bg-surface px-4 py-6", className)}>
      <span className="sr-only">{label}</span>
      <LoadingRows rows={rows} />
    </div>
  );
}

function RetryButton({ label, onRetry }: Readonly<{ label: string; onRetry: () => void }>) {
  return <button type="button" onClick={onRetry} className="ui-tap v4-focus-ring mt-2 rounded-full border border-hairline bg-washi px-5 text-caption font-semibold text-ink active:bg-surface-subtle">{label}</button>;
}

function ErrorNotice({ title, hint, retryLabel = "もう一度試す", onRetry, className }: Readonly<{ title: string; hint?: string; retryLabel?: string; onRetry?: () => void; className?: string }>) {
  const hintText = hint === undefined ? null : <span className="text-caption text-ink-secondary">{hint}</span>;
  const retry = onRetry === undefined ? null : <RetryButton label={retryLabel} onRetry={onRetry} />;
  return (
    <div role="alert" className={cn("flex flex-col items-center gap-2 rounded-2xl border border-hairline bg-surface px-4 py-8 text-center", className)}>
      <span className="text-prose font-semibold text-negative">{title}</span>{hintText}{retry}
    </div>
  );
}

export function StateNotice(props: StateNoticeProps) {
  if (props.state === "loading") return <LoadingNotice label={props.label} rows={props.rows} className={props.className} />;
  if (props.state === "error") return <ErrorNotice title={props.title} hint={props.hint} retryLabel={props.retryLabel} onRetry={props.onRetry} className={props.className} />;
  return <EmptyNotice title={props.title} hint={props.hint} className={props.className}>{props.children}</EmptyNotice>;
}
