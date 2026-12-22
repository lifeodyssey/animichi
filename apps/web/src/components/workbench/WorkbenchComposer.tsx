/**
 * `WorkbenchComposer` — the prompt row of the conversation pane. Pure
 * props: sending and screenshot selection leave through callbacks — no
 * network, no storage. The draft text is the composer's own concern, so it
 * is never seeded from any channel (AC4); the 44px tap floor comes from the
 * Washi control contract and Enter submits while Shift+Enter keeps a
 * newline.
 */

import { useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { Button } from "../ui/Button";
import type { WorkbenchCopy } from "./workbench-copy";

export type WorkbenchComposerProps = Readonly<{
  copy: WorkbenchCopy;
  busy?: boolean;
  disabled?: boolean;
  onSendMessage: (text: string) => void;
  onAttachScreenshots: (files: readonly File[]) => void;
  className?: string;
}>;

const MAX_MESSAGE_CHARS = 500;

function useComposerDraft() {
  const [draft, setDraft] = useState("");
  return { draft, setDraft };
}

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

function submitKeyDown(event: KeyboardEvent<HTMLTextAreaElement>, submit: () => void): void {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  submit();
}

function inputProps(copy: WorkbenchCopy, draft: string, disabled: boolean, setDraft: (next: string) => void, submit: () => void) {
  return {
    "aria-label": copy.promptLabel, placeholder: copy.promptPlaceholder, rows: 2, maxLength: MAX_MESSAGE_CHARS,
    value: draft, disabled, onChange: (event: ChangeEvent<HTMLTextAreaElement>) => { setDraft(event.target.value); },
    onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => { submitKeyDown(event, submit); },
  };
}

function ComposerInput({ copy, draft, disabled, setDraft, submit }: Readonly<{ copy: WorkbenchCopy; draft: string; disabled: boolean; setDraft: (next: string) => void; submit: () => void }>) {
  const classes = "v4-focus-ring max-h-32 w-full resize-none rounded-xl border border-hairline bg-surface px-4 py-3 text-body text-ink placeholder:text-ink-secondary disabled:cursor-not-allowed disabled:opacity-50";
  return <textarea {...inputProps(copy, draft, disabled, setDraft, submit)} className={classes} />;
}

function PickerInput({ pickerRef, onAttachScreenshots }: Readonly<{ pickerRef: Readonly<{ current: HTMLInputElement | null }>; onAttachScreenshots: (files: readonly File[]) => void }>) {
  return <input ref={pickerRef} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden aria-hidden="true" tabIndex={-1} onChange={(event) => { pickFiles(event, onAttachScreenshots); }} />;
}

function AttachButton({ copy, disabled, onPress }: Readonly<{ copy: WorkbenchCopy; disabled: boolean; onPress: () => void }>) {
  return <Button variant="icon" disabled={disabled} aria-label={copy.attachLabel} onClick={onPress} className="min-h-11 min-w-11 border-separator"><span aria-hidden="true">⊕</span></Button>;
}

function AttachControl({ copy, disabled, onAttachScreenshots }: Readonly<{ copy: WorkbenchCopy; disabled: boolean; onAttachScreenshots: (files: readonly File[]) => void }>) {
  const pickerRef = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <PickerInput pickerRef={pickerRef} onAttachScreenshots={onAttachScreenshots} />
      <AttachButton copy={copy} disabled={disabled} onPress={() => { pickerRef.current?.click(); }} />
    </>
  );
}

function BusyHint({ copy, busy }: Readonly<{ copy: WorkbenchCopy; busy: boolean }>) {
  if (!busy) return null;
  return <span role="status" className="text-caption text-ink-secondary">{copy.composerBusy}</span>;
}

function ComposerActions({ copy, blocked, draft, busy, onAttachScreenshots, submit }: Readonly<{ copy: WorkbenchCopy; blocked: boolean; draft: string; busy: boolean; onAttachScreenshots: (files: readonly File[]) => void; submit: () => void }>) {
  return (
    <div className="mt-2 flex items-center justify-end gap-2">
      <BusyHint copy={copy} busy={busy} />
      <AttachControl copy={copy} disabled={blocked} onAttachScreenshots={onAttachScreenshots} />
      <Button variant="primary" disabled={blocked || draft.trim() === ""} onClick={submit} className="min-h-11">{copy.sendLabel}</Button>
    </div>
  );
}

function ComposerShell({ copy, busy, blocked, draft, setDraft, onAttachScreenshots, submit, className }: Readonly<{ copy: WorkbenchCopy; busy: boolean; blocked: boolean; draft: string; setDraft: (next: string) => void; onAttachScreenshots: (files: readonly File[]) => void; submit: () => void; className?: string }>) {
  return (
    <div className={className}>
      <ComposerInput copy={copy} draft={draft} disabled={blocked} setDraft={setDraft} submit={submit} />
      <ComposerActions copy={copy} blocked={blocked} draft={draft} busy={busy} onAttachScreenshots={onAttachScreenshots} submit={submit} />
    </div>
  );
}

export function WorkbenchComposer({ copy, busy = false, disabled = false, onSendMessage, onAttachScreenshots, className }: WorkbenchComposerProps) {
  const { draft, setDraft } = useComposerDraft();
  const blocked = disabled || busy;
  const submit = () => { if (!blocked) emitMessage(draft, setDraft, onSendMessage); };
  return <ComposerShell copy={copy} busy={busy} blocked={blocked} draft={draft} setDraft={setDraft} onAttachScreenshots={onAttachScreenshots} submit={submit} className={className} />;
}
