import { Button } from "animal-island-ui-tailwind/button";
import type { ChangeEvent, KeyboardEvent, ReactNode, RefObject } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readChatDraft, writeChatDraft } from "../lib/draft-storage";
import type { ChatDict } from "../i18n";
import { QUOTA_BANNER_ID } from "./ErrorStates/QuotaExhausted";

type Props = Readonly<{
  dict: ChatDict;
  /** A5 / A3: the composer is out of service — the field itself is withheld. */
  disabled: boolean;
  /** G4: a turn is running. The field stays live; only the send key is withheld. */
  busy?: boolean;
  /** D12 (#282 S1.10): the visitor's daily message quota is spent. */
  quotaLocked?: boolean;
  /** G5: the turn that just left failed, so its text belongs back in the field. */
  sendFailed?: boolean;
  /** The failed turn's question, read off the terminal message state: the
   * fallback when a batched send never gave the composer its mid-flight
   * render to remember the handoff. */
  failedQuestion?: string;
  /** The failure's own error instance: two consecutive failures of one retry
   * chain can batch away every intermediate non-error render, so the boolean
   * alone never flips and a deps-keyed refill would fire only once. */
  failedError?: unknown;
  /** The newest question the host has answered. Terminal state only — it
   * flips when the answer arrives, never mid-flight, so nothing here depends
   * on a batched-away intermediate render. */
  answeredQuestion?: string;
  onSend: (text: string) => void;
}>;

type Submittable = Readonly<{ preventDefault: () => void }>;

const COMPOSER_CLASS = "w-full [--animal-font-family:var(--app-font-body)] [--animal-bg-color-secondary:var(--color-muted)]";
/** Keep the library's input ledge; focus changes only the warm, quiet edge. */
const PILL_CLASS = "animal-input-wrapper animal-input-middle h-auto min-h-16 w-full [gap:0.5rem] rounded-[28px] border-2 border-fg/70 bg-card p-2 text-ground-ink focus-within:border-primary-strong night:focus-within:border-primary sm:[gap:0.75rem] [&_.animal-input-suffix]:m-0 motion-reduce:transition-none";
const FIELD_CLASS = "[&_.animal-input-control]:text-base [&_.animal-input-control]:font-semibold [&_.animal-input-control]:leading-6 [&_.animal-input-control]:tracking-normal [&_.animal-input-control]:text-ground-ink [&_.animal-input-control]:caret-primary-strong [&_.animal-input-control::placeholder]:font-normal [&_.animal-input-control::placeholder]:text-muted-fg night:[&_.animal-input-control]:caret-primary";
/** The package Input is single-line only, so the composer mirrors its class
 * structure on a textarea instead: a long draft wraps and the pill grows with
 * it (capped at three lines, then scrolling) rather than hiding the tail
 * behind the old edge fade. Browsers without `field-sizing` keep the
 * one-line field that scrolls, exactly the input's old behavior. */
const GROW_CLASS = "animal-input-control [height:auto] min-h-11 max-h-[4.5rem] resize-none overflow-y-auto [field-sizing:content]";

function useDraftPersistence(text: string): void {
  useEffect(() => { writeChatDraft(text); }, [text]);
}

/** Only ever wired when the send is allowed, so the emptiness check that would
 * belong here lives in `sendWithheld` instead — one owner for one rule. */
function makeSubmit(text: string, commit: (sent: string) => void) {
  return (event: Submittable) => {
    event.preventDefault();
    commit(text.trim());
  };
}

/** G5: a failed turn took the visitor's words with it — put the trimmed payload
 * back in the field rather than making the visitor retype. The composer's own
 * memory of the handoff (`sent`) serves a failure of a text the visitor typed;
 * a retry's failure falls back to the question itself, read off the messages —
 * since `@ai-sdk/react` 4.0.211 a fast-failing send can complete inside one
 * React batch, so the mid-flight render that used to re-arm the memory is no
 * longer guaranteed to exist. The refilled words are marked as the echo: they
 * belong to the question being retried, and once the host answers that
 * question they leave the field again. Assigning the value is what parks the
 * caret at the end (HTML: setting `value` collapses the selection there). */
function useFailedSendRefill(sendFailed: boolean, failedError: unknown, failedQuestion: string | undefined, sent: { current: string }, echo: { current: string }, setText: (text: string) => void) {
  useEffect(() => {
    if (!sendFailed) return;
    const words = sent.current !== "" ? sent.current : failedQuestion ?? "";
    sent.current = "";
    if (words === "") return;
    echo.current = words;
    setText(words);
  }, [sendFailed, failedError, failedQuestion, sent, echo, setText]);
}

/** The send itself: hand the text to the turn, clear the field, and remember
 * what left, because G5 may have to put it back. */
function useMessageHandoff(onSend: (text: string) => void, sent: { current: string }, setText: (text: string) => void) {
  return useCallback((value: string) => {
    sent.current = value;
    setText("");
    onSend(value);
  }, [onSend, sent, setText]);
}

/** The echo the refill placed, masked once its question is answered. Derived
 * in render rather than stripped in an effect: an effect would fire one
 * commit after the answer appears, and a reader in between would see words
 * that no longer belong to anything unanswered. Any edit of the visitor's
 * own dissolves the echo first — the mask never eats new writing. */
function echoMask(text: string, echo: string, answeredQuestion: string | undefined): string {
  if (echo === "" || text !== echo) return text;
  return echo.trim() === (answeredQuestion ?? "").trim() && echo.trim() !== "" ? "" : text;
}

/** The visitor's own typing dissolves any echo the refill left behind. */
function useEchoAwareChange(echo: { current: string }, setText: (text: string) => void) {
  return useCallback((event: ChangeEvent<HTMLTextAreaElement>) => { echo.current = ""; setText(event.target.value); }, [echo, setText]);
}

/** The refill wiring for one failure surface: the G5 effect plus the echo mask. */
function useRefillEcho(args: { sendFailed: boolean; failedError: unknown; failedQuestion: string | undefined; answeredQuestion: string | undefined }, text: string, sent: { current: string }, echo: { current: string }, setText: (text: string) => void): string {
  useFailedSendRefill(args.sendFailed, args.failedError, args.failedQuestion, sent, echo, setText);
  return echoMask(text, echo.current, args.answeredQuestion);
}

function useComposer(onSend: (text: string) => void, sendFailed: boolean, failedError: unknown, failedQuestion: string | undefined, answeredQuestion: string | undefined) {
  const [text, setText] = useState(readChatDraft);
  const sent = useRef("");
  const echo = useRef("");
  const commit = useMessageHandoff(onSend, sent, setText);
  const displayed = useRefillEcho({ sendFailed, failedError, failedQuestion, answeredQuestion }, text, sent, echo, setText);
  useDraftPersistence(displayed);
  const change = useEchoAwareChange(echo, setText);
  return { text: displayed, change, submit: useMemo(() => makeSubmit(displayed, commit), [displayed, commit]) };
}

/** D12 swallows the submit instead of clearing: the draft is the visitor's. */
function blockSubmit(event: Submittable) {
  event.preventDefault();
}

function placeholderFor(dict: ChatDict, quotaLocked: boolean, busy: boolean): string {
  if (quotaLocked) return dict.errorStates.d12InputHint;
  return busy ? dict.busyPlaceholder : dict.inputPlaceholder;
}

/** G3: the send key answers the field. Nothing to send, nothing to press. */
function sendWithheld(text: string, disabled: boolean, busy: boolean, quotaLocked: boolean): boolean {
  return disabled || busy || quotaLocked || text.trim() === "";
}

/** Desktop starts in the field; touch and narrow screens would lose half the
 * page to an opening keyboard, so they wait for a tap instead — the focus rule
 * LoginModal already runs on `(pointer: coarse), (max-width: 640px)`. */
function useDesktopAutofocus(fieldRef: RefObject<HTMLTextAreaElement | null>): void {
  useEffect(() => {
    const narrowOrTouch = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse), (max-width: 640px)").matches;
    if (!narrowOrTouch) fieldRef.current?.focus();
  }, [fieldRef]);
}

/** Enter sends; Shift+Enter breaks a line. An Enter mid-IME-composition
 * confirms the candidate (ja/zh input) and must never send. */
function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>): void {
  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.currentTarget.form?.requestSubmit();
}

function SendGlyph() {
  return (
    <svg className="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M12 19V5m-6 6 6-6 6 6" />
    </svg>
  );
}

const SEND_CLASS = "size-11 min-h-11 shrink-0 border-0 bg-gold p-0 text-gold-ink [--animal-bg-color:var(--color-gold)] [--animal-text-color:var(--color-gold-ink)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary-strong night:focus-visible:outline-primary disabled:bg-muted disabled:text-muted-fg disabled:[--animal-text-color:var(--color-muted-fg)] disabled:opacity-100 motion-reduce:[animation:none] motion-reduce:transition-none";

/** G3: the round gold key goes flat and muted when there is nothing to send. */
function SendKey({ dict, withheld, busy }: Readonly<{ dict: ChatDict; withheld: boolean; busy: boolean }>) {
  return (
    <Button type="primary" htmlType="submit" className={SEND_CLASS} aria-label={dict.send} disabled={withheld} loading={busy} icon={<SendGlyph />} />
  );
}

type FieldProps = Readonly<{
  dict: ChatDict; disabled: boolean; busy: boolean; quotaLocked: boolean;
  text: string; onChange: (event: ChangeEvent<HTMLTextAreaElement>) => void;
  trailing: ReactNode;
}>;

/**
 * The accessible NAME stays the ordinary placeholder in every state — a field
 * whose name changes to "sign in to send this" is a different control to a
 * screen reader. The reason is exposed as a DESCRIPTION instead, pointed at the
 * D12 banner that is already on screen and already announced as an alert.
 */
function ComposerField({ dict, disabled, busy, quotaLocked, text, onChange, trailing }: FieldProps) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useDesktopAutofocus(fieldRef);
  const describedby = quotaLocked ? QUOTA_BANNER_ID : undefined;
  const field = <textarea ref={fieldRef} className={GROW_CLASS} rows={1} value={text} onChange={onChange} onKeyDown={sendOnEnter} disabled={disabled} autoComplete="off" enterKeyHint="send" aria-label={dict.inputPlaceholder} placeholder={placeholderFor(dict, quotaLocked, busy)} aria-describedby={describedby} />;
  return (
    <span className={`${PILL_CLASS} ${FIELD_CLASS}`}>{field}<span className="animal-input-suffix">{trailing}</span></span>
  );
}

/**
 * G4's rule generalised for D12 (#282 S1.10): a running turn and a quota lock
 * both keep the composer editable and keep whatever is already typed — only the
 * send path is withheld, and the placeholder says why. Busy feedback belongs
 * to the send key so the visitor can still read and edit their next thought.
 */
export function ChatInput({ dict, disabled, busy = false, quotaLocked = false, sendFailed = false, failedQuestion, failedError, answeredQuestion, onSend }: Props) {
  const composer = useComposer(onSend, sendFailed, failedError, failedQuestion, answeredQuestion);
  const withheld = sendWithheld(composer.text, disabled, busy, quotaLocked);
  const submit = withheld ? blockSubmit : composer.submit;
  const trailing = <SendKey dict={dict} withheld={withheld} busy={busy} />;
  const field = <ComposerField dict={dict} disabled={disabled} busy={busy} quotaLocked={quotaLocked} text={composer.text} onChange={composer.change} trailing={trailing} />;
  return (
    <form className={COMPOSER_CLASS} onSubmit={submit}>{field}</form>
  );
}
