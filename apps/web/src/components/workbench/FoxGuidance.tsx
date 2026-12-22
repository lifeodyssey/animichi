/**
 * `FoxGuidance` — the calm status strip of the fox concierge. Pure props:
 * the host maps the session stage plus saving/error posture into one
 * guidance key and the strip renders it as a quiet `role="status"` line —
 * vermilion only while the fox is working, ink-quiet at rest, never an
 * alarm colour for ordinary progress.
 */

import { cn } from "../../lib/utils";
import type { GuidanceKey, WorkbenchCopy } from "./workbench-copy";

export type FoxGuidanceTone = "quiet" | "working" | "alert";

export type FoxGuidanceProps = Readonly<{
  guidance: GuidanceKey;
  copy: WorkbenchCopy;
  /** The specific failure copy for alert posture — validation errors name
   * their own cause instead of the generic error line. */
  detail?: string;
  onDismissError?: () => void;
  className?: string;
}>;

export function foxGuidanceToneOf(guidance: GuidanceKey): FoxGuidanceTone {
  if (guidance === "guidanceError") return "alert";
  if (guidance === "guidanceIdle" || guidance === "guidanceDraftReady") return "quiet";
  return "working";
}

/* The quiet dot reads on every ground: ink at reduced opacity keeps its
 * contrast against both washi and sumi surfaces where a subtle-surface dot
 * would vanish into the ground it sits on. */
function toneClasses(tone: FoxGuidanceTone): string {
  if (tone === "working") return "bg-inari/90 text-on-inari";
  if (tone === "alert") return "bg-negative/85 text-on-inari";
  return "bg-ink-secondary/70 text-ink-secondary";
}

function guidanceLabel(copy: WorkbenchCopy, guidance: GuidanceKey): string {
  return copy[guidance];
}

/* The dismiss control belongs to an ACTIVE error: every other posture —
 * idle, working, draft-ready — renders nothing, so a button labelled
 * "dismiss the error" never sits beside a state that has no error. */
function DismissButton({ copy, guidance, onDismissError }: Readonly<{ copy: WorkbenchCopy; guidance: GuidanceKey; onDismissError?: () => void }>) {
  if (guidance !== "guidanceError" || onDismissError === undefined) return null;
  return (
    <button type="button" aria-label={copy.dismissErrorLabel} onClick={onDismissError} className="ui-tap v4-focus-ring ml-auto flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary">
      <span aria-hidden="true">×</span>
    </button>
  );
}

function guidanceText(copy: WorkbenchCopy, guidance: GuidanceKey, detail: string | undefined): string {
  if (guidance === "guidanceError" && detail !== undefined) return detail;
  return guidanceLabel(copy, guidance);
}

export function FoxGuidance({ guidance, copy, detail, onDismissError, className }: FoxGuidanceProps) {
  const tone = foxGuidanceToneOf(guidance);
  return (
    <div role="status" aria-label={copy.guidanceStatusLabel} className={cn("flex items-center gap-2 px-4 py-2 text-caption", className)}>
      <span aria-hidden="true" className={cn("h-2 w-2 rounded-full", toneClasses(tone))} />
      <span className="text-ink-secondary">{guidanceText(copy, guidance, detail)}</span>
      <DismissButton copy={copy} guidance={guidance} onDismissError={onDismissError} />
    </div>
  );
}
