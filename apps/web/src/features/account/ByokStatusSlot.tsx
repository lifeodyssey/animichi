/**
 * `ByokStatusSlot` — the fixed-height feedback slot of the BYOK controls
 * (FE-T3C zero-jump contract): validation errors, the probe-in-flight
 * spinner, and the saved/valid states all render inside one two-line
 * reservation, so toggling between them moves nothing below it. The slot is
 * always in the accessibility tree (`role` on the live content), with
 * `aria-live` on the wrapper so a new answer announces itself.
 */

import "../../components/ui/ui.css";
import { cn } from "../../lib/utils";
import type { AccountCopyKey } from "./copy";
import type { ByokCredentialStatus } from "./lib/byok-view";
import { failureCopyKey } from "./lib/byok-view";

type Copy = Record<AccountCopyKey, string>;

export interface ByokStatusSlotProps {
  readonly status: ByokCredentialStatus;
  readonly testing: boolean;
  readonly copy: Copy;
}

/* Two caption lines at 1.55 leading plus the vertical rhythm: the tallest
 * content the slot ever carries, so no single-line state can undercut it. */
const SLOT_CLASSES = "mt-1 flex min-h-10 flex-col justify-center";

function spinnerRing(): string {
  return "inline-block h-4 w-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none opacity-70";
}

function TestingLine({ copy }: Readonly<{ copy: Copy }>) {
  return (
    <p role="status" className="flex items-center gap-2 text-caption text-ink-secondary">
      <span aria-hidden="true" className={spinnerRing()} />
      {copy.testingLabel}
    </p>
  );
}

function FailureLine({ failure, copy }: Readonly<{ failure: Extract<ByokCredentialStatus, { kind: "failed" }>["failure"]; copy: Copy }>) {
  return <p role="alert" className="text-caption text-negative">{copy[failureCopyKey(failure)]}</p>;
}

function SavedLines({ status, copy }: Readonly<{ status: Extract<ByokCredentialStatus, { kind: "stored" | "valid" }>; copy: Copy }>) {
  const headline = status.kind === "valid" ? copy.keySavedValid : copy.keyStoredUntested;
  return (
    <div role="status" className="flex flex-col gap-0.5">
      <p className={cn("text-caption", status.kind === "valid" ? "text-positive" : "text-ink")}>{headline}</p>
      {status.vision === true ? <p className="text-caption text-ink-secondary">{copy.visionCapable}</p> : null}
    </div>
  );
}

function SlotContent({ status, testing, copy }: ByokStatusSlotProps) {
  if (testing) return <TestingLine copy={copy} />;
  if (status.kind === "failed") return <FailureLine failure={status.failure} copy={copy} />;
  if (status.kind === "stored" || status.kind === "valid") return <SavedLines status={status} copy={copy} />;
  return <p role="status" className="text-caption text-ink-secondary">{copy.noKeyYet}</p>;
}

export function ByokStatusSlot(props: ByokStatusSlotProps) {
  return (
    <div id="byok-status-slot" aria-live="polite" className={SLOT_CLASSES}>
      <SlotContent {...props} />
    </div>
  );
}
