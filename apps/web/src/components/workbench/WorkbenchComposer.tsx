/**
 * `WorkbenchComposer` — the concentric rounded dual-state prompt box
 * (`R18 → R11`, Ryugi `d-flow-1-launchpad` / `m-flow-2-chat-draft`). Pure
 * props: sending and screenshot selection leave through callbacks — no
 * network, no storage. `16px` input avoids iOS auto-zoom, every button keeps
 * the 44px tap floor, and Enter submits while Shift+Enter keeps a newline.
 */

import { useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { cn } from "../../lib/utils";
import type { WorkbenchCopy } from "./workbench-copy";

export type WorkbenchComposerProps = Readonly<{
  copy: WorkbenchCopy;
  busy?: boolean;
  disabled?: boolean;
  variant?: "launchpad" | "dock";
  /** Optional Act 2 draft summary tray (`✓ N 駅案` + compact save CTA). */
  draftCount?: number;
  onSaveDraft?: () => void;
  onSendMessage: (text: string) => void;
  onAttachScreenshots: (files: readonly File[]) => void;
  className?: string;
}>;

const MAX_MESSAGE_CHARS = 500;

function emitMessage(draft: string, setDraft: (next: string) => void, onSendMessage: (text: string) => void): void {
  const text = draft.trim();
  if (text === "") return;
  onSendMessage(text);
  setDraft("");
}

function pickFiles(event: ChangeEvent<HTMLInputElement>, onAttachScreenshots: (files: readonly File[]) => void): void {
  const files = event.target.files === null ? [] : Array.from(event.target.files);
  event.target.value = "";
  if (files.length > 0) onAttachScreenshots(files);
}

function submitKeyDown(event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>, submit: () => void): void {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  submit();
}

const TEXT_FIELD_BASE = "ui-tap-input v4-focus-ring min-w-0 flex-1 border-0 bg-transparent text-base leading-snug text-ink outline-none placeholder:text-ink-secondary disabled:cursor-not-allowed disabled:opacity-50";

function LaunchpadArea({ copy, draft, disabled, setDraft, submit }: Readonly<{ copy: WorkbenchCopy; draft: string; disabled: boolean; setDraft: (next: string) => void; submit: () => void }>) {
  return <textarea aria-label={copy.promptLabel} placeholder={copy.promptPlaceholder} rows={2} maxLength={MAX_MESSAGE_CHARS} value={draft} disabled={disabled} onChange={(event) => { setDraft(event.target.value); }} onKeyDown={(event) => { submitKeyDown(event, submit); }} className={cn(TEXT_FIELD_BASE, "max-h-32 w-full resize-none rounded-[11px] px-2 py-2.5")} />;
}

function DockField({ copy, draft, disabled, setDraft, submit }: Readonly<{ copy: WorkbenchCopy; draft: string; disabled: boolean; setDraft: (next: string) => void; submit: () => void }>) {
  return <input type="text" aria-label={copy.promptLabel} placeholder={copy.dockPromptPlaceholder} maxLength={MAX_MESSAGE_CHARS} value={draft} disabled={disabled} onChange={(event) => { setDraft(event.target.value); }} onKeyDown={(event) => { submitKeyDown(event, submit); }} className={cn(TEXT_FIELD_BASE, "h-11 px-1")} />;
}

function PickerInput({ pickerRef, onAttachScreenshots }: Readonly<{ pickerRef: Readonly<{ current: HTMLInputElement | null }>; onAttachScreenshots: (files: readonly File[]) => void }>) {
  return <input ref={pickerRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden aria-hidden="true" tabIndex={-1} onChange={(event) => { pickFiles(event, onAttachScreenshots); }} />;
}

function PhotoIcon() {
  return (
    <svg aria-hidden="true" width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="8.5" cy="10.5" r="1.5" /><path d="m21 15-4.5-4.5L7 19" />
    </svg>
  );
}

function CompassIcon() {
  return (
    <svg aria-hidden="true" width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" /><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5" />
    </svg>
  );
}

const TOOL_BOX = "v4-focus-ring group inline-flex h-11 shrink-0 items-center justify-center rounded-[11px] border-0 bg-transparent p-0 disabled:cursor-not-allowed disabled:opacity-50";
const TOOL_PAINT = "inline-flex h-8 items-center gap-1.5 rounded-[8px] bg-surface-subtle px-2.5 text-caption font-semibold text-ink group-hover:bg-fill";

function AttachControl({ copy, disabled, showLabel, onAttachScreenshots }: Readonly<{ copy: WorkbenchCopy; disabled: boolean; showLabel: boolean; onAttachScreenshots: (files: readonly File[]) => void }>) {
  const pickerRef = useRef<HTMLInputElement | null>(null);
  return (
    <><PickerInput pickerRef={pickerRef} onAttachScreenshots={onAttachScreenshots} />
      <button type="button" disabled={disabled} aria-label={copy.attachLabel} onClick={() => { pickerRef.current?.click(); }} className={cn(TOOL_BOX, showLabel ? "min-w-11" : "w-11")}>
        <span className={TOOL_PAINT}><PhotoIcon />{showLabel ? <span className="hidden sm:inline">{copy.attachChipLabel}</span> : null}</span>
      </button>
    </>
  );
}

function NearbyChip({ copy, disabled, onSendMessage }: Readonly<{ copy: WorkbenchCopy; disabled: boolean; onSendMessage: (text: string) => void }>) {
  return (
    <button type="button" disabled={disabled} onClick={() => { onSendMessage(copy.nearbyQuery); }} className={cn(TOOL_BOX, "w-auto min-w-11")}>
      <span className={cn(TOOL_PAINT, "whitespace-nowrap")}><CompassIcon /><span>{copy.nearbyChipLabel}</span></span>
    </button>
  );
}

function BusyHint({ copy, busy }: Readonly<{ copy: WorkbenchCopy; busy: boolean }>) {
  if (!busy) return null;
  return <span role="status" className="truncate text-caption text-ink-secondary">{copy.composerBusy}</span>;
}

const SEND_BASE = "ui-tap v4-focus-ring inline-flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[11px] px-4 text-caption font-semibold transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] motion-reduce:transition-none";
const SEND_ACTIVE = "bg-inari text-on-inari hover:bg-inari-pressed";
const SEND_IDLE = "bg-surface-subtle text-ink-secondary cursor-not-allowed";

function LaunchpadSubmit({ copy, disabled, onClick }: Readonly<{ copy: WorkbenchCopy; disabled: boolean; onClick: () => void }>) {
  return (
    <button type="button" disabled={disabled} aria-label={copy.sendLabel} onClick={onClick} className={cn(SEND_BASE, disabled ? SEND_IDLE : SEND_ACTIVE)}>
      <span>{copy.sendLabel}</span><span aria-hidden="true">↑</span>
    </button>
  );
}

function DockSubmit({ copy, disabled, onClick }: Readonly<{ copy: WorkbenchCopy; disabled: boolean; onClick: () => void }>) {
  const tone = disabled ? SEND_IDLE : SEND_ACTIVE;
  return (
    <button type="button" disabled={disabled} aria-label={copy.dockSendLabel} onClick={onClick} className="v4-focus-ring relative inline-flex h-11 min-w-11 shrink-0 items-center justify-center border-0 bg-transparent px-0.5 disabled:cursor-not-allowed">
      <span className={cn("inline-flex h-9 items-center gap-1 whitespace-nowrap rounded-[11px] px-3 text-caption font-semibold transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] motion-reduce:transition-none", tone)}>
        <span>{copy.dockSendLabel}</span><span aria-hidden="true">↑</span>
      </span>
    </button>
  );
}

function DraftTray({ copy, draftCount, disabled, onSaveDraft }: Readonly<{ copy: WorkbenchCopy; draftCount: number | undefined; disabled: boolean; onSaveDraft?: () => void }>) {
  if (draftCount === undefined || draftCount === 0 || onSaveDraft === undefined) return null;
  const status = copy.draftCountBadge.replace("{count}", String(draftCount));
  return (
    <div className="flex items-center justify-between gap-2 border-b-[length:var(--hairline)] border-separator px-3 py-1.5">
      <span className="min-w-0 truncate text-caption font-semibold tabular-nums text-positive">✓ {status}</span>
      <button type="button" disabled={disabled} onClick={onSaveDraft} className="ui-tap v4-focus-ring relative -my-1.5 inline-flex h-11 shrink-0 items-center rounded-[11px] px-0.5"><span className="inline-flex h-8 items-center rounded-[8px] bg-inari px-3 text-caption font-semibold text-on-inari transition-colors duration-[var(--dur-press)] ease-[var(--ease-out)] hover:bg-inari-pressed motion-reduce:transition-none">{copy.saveDraftShort}</span></button>
    </div>
  );
}

function DockRow({ props, draft, setDraft, blocked, submit }: Readonly<{ props: WorkbenchComposerProps; draft: string; setDraft: (next: string) => void; blocked: boolean; submit: () => void }>) {
  return (
    <div className="flex h-12 items-center gap-1.5 px-1.5 pl-2.5">
      <AttachControl copy={props.copy} disabled={blocked} showLabel={false} onAttachScreenshots={props.onAttachScreenshots} /><DockField copy={props.copy} draft={draft} disabled={blocked} setDraft={setDraft} submit={submit} /><BusyHint copy={props.copy} busy={props.busy === true} /><DockSubmit copy={props.copy} disabled={blocked || draft.trim() === ""} onClick={submit} />
    </div>
  );
}

function DockComposer({ props, draft, setDraft, blocked, submit }: Readonly<{ props: WorkbenchComposerProps; draft: string; setDraft: (next: string) => void; blocked: boolean; submit: () => void }>) {
  return (
    <div className="rounded-[18px] bg-surface outline outline-1 outline-border">
      <DraftTray copy={props.copy} draftCount={props.draftCount} disabled={blocked} onSaveDraft={props.onSaveDraft} />
      <DockRow props={props} draft={draft} setDraft={setDraft} blocked={blocked} submit={submit} />
    </div>
  );
}

function LaunchpadTools({ props, blocked }: Readonly<{ props: WorkbenchComposerProps; blocked: boolean }>) {
  return <div className="flex min-w-0 items-center gap-1.5"><AttachControl copy={props.copy} disabled={blocked} showLabel onAttachScreenshots={props.onAttachScreenshots} /><NearbyChip copy={props.copy} disabled={blocked} onSendMessage={props.onSendMessage} /><BusyHint copy={props.copy} busy={props.busy === true} /></div>;
}

function LaunchpadBar({ props, draft, blocked, submit }: Readonly<{ props: WorkbenchComposerProps; draft: string; blocked: boolean; submit: () => void }>) {
  return <div className="flex items-center justify-between gap-2 pt-1"><LaunchpadTools props={props} blocked={blocked} /><LaunchpadSubmit copy={props.copy} disabled={blocked || draft.trim() === ""} onClick={submit} /></div>;
}

function LaunchpadComposer({ props, draft, setDraft, blocked, submit }: Readonly<{ props: WorkbenchComposerProps; draft: string; setDraft: (next: string) => void; blocked: boolean; submit: () => void }>) {
  return (
    <div className="rounded-[18px] border border-border bg-surface transition-colors focus-within:border-ink/30">
      <div className="flex flex-col px-2.5 py-2">
        <LaunchpadArea copy={props.copy} draft={draft} disabled={blocked} setDraft={setDraft} submit={submit} />
        <LaunchpadBar props={props} draft={draft} blocked={blocked} submit={submit} />
      </div>
    </div>
  );
}

export function WorkbenchComposer(props: WorkbenchComposerProps) {
  const [draft, setDraft] = useState("");
  const blocked = props.disabled === true || props.busy === true;
  const submit = () => { if (!blocked) emitMessage(draft, setDraft, props.onSendMessage); };
  const variant = props.variant ?? "dock";
  const body = variant === "dock"
    ? <DockComposer props={props} draft={draft} setDraft={setDraft} blocked={blocked} submit={submit} />
    : <LaunchpadComposer props={props} draft={draft} setDraft={setDraft} blocked={blocked} submit={submit} />;
  return <div className={props.className}>{body}</div>;
}
