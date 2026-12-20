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
  /** How many recovery retries the visitor has started. Settlement arms only
   * on turns begun by one of them: an unrelated Arrange or gallery send that
   * happens to succeed must never erase the restored draft. */
  retryCount?: number;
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

/**
 * The composer's restoration state machine (spec group G5 — ub-mode: the
 * draft's ownership is the data shape, and every transition is one named
 * step):
 *
 *   - `restoration` — the words the machine itself last placed, because they
 *     belong to the failed attempt they were restored from. While the field
 *     holds exactly those words the draft is attempt-owned; the first
 *     keystroke of the visitor's own dissolves the restoration and the text
 *     is visitor-owned from then on.
 *   - `refillRefusedFor` — the restoration words the visitor dissolved. The
 *     machine never rewrites over that dismissal: a failed retry may replace
 *     only its own untouched restored text, never an edit.
 *   - `armed` — a turn observed in flight while a restoration may still be
 *     active. Only the terminal success of a turn that ran AFTER the restore
 *     clears an untouched restoration, and it clears the underlying state —
 *     never a mask — so a later non-composer turn has nothing stale to
 *     resurrect. A turn that completed before the restore armed nothing, so
 *     no unrelated success can eat the draft.
 */
interface RestorationMachine {
  readonly restoration: { current: string | undefined };
  readonly refillRefusedFor: { current: string | undefined };
  /** A retry turn observed busy armed the settlement; its terminal success is
   * the one event that clears the draft. */
  readonly armed: { current: boolean };
  /** The retry count the machine has already accounted for: the count the
   * current restoration was placed under, then every retry number consumed
   * since. A retry counts as new exactly when the live count exceeds it —
   * including one whose busy render batched away entirely. */
  readonly armedForRetry: { current: number };
}

type Refill = Readonly<
  { kind: "restore"; words: string } | { kind: "adopt"; words: string } | { kind: "skip" }
>;

function useRestorationMachine(): RestorationMachine {
  return {
    restoration: useRef<string | undefined>(undefined),
    refillRefusedFor: useRef<string | undefined>(undefined),
    armed: useRef(false),
    armedForRetry: useRef(0),
  };
}

/** Where a failed attempt's words may go: into an empty field, over the
 * machine's own untouched restoration, or as adoption of the same words a
 * reloaded page parked from the draft store — never over anything else. A
 * dismissal of these very words outranks even an empty field: clearing the
 * restored draft is the visitor's decision. */
function refillDecision(words: string, current: string, machine: RestorationMachine): Refill {
  if (machine.refillRefusedFor.current === words) return { kind: "skip" };
  if (machine.restoration.current === current) return { kind: "restore", words };
  if (current === "") return { kind: "restore", words };
  return current === words ? { kind: "adopt", words } : { kind: "skip" };
}

function applyRefill(decision: Refill, machine: RestorationMachine, setText: (text: string) => void): void {
  if (decision.kind === "skip") return;
  if (decision.kind === "restore") setText(decision.words);
  machine.restoration.current = decision.words;
}

/** G5: a failed turn took the visitor's words with it — put them back. The
 * composer's own memory of the handoff (`sent`) serves a failure of a text
 * the visitor typed; a retry's failure falls back to the question itself,
 * since `@ai-sdk/react` 4.0.211 a fast-failing send can complete inside one
 * React batch and the mid-flight render that used to re-arm the memory is no
 * longer guaranteed to exist. Adoption covers the reload: the draft store
 * parks the restored words as plain text, and a failure surface naming the
 * same question re-marks them as its restoration rather than visitor typing. */
function useFailedSendRefill(sendFailed: boolean, failedError: unknown, failedQuestion: string | undefined, sent: { current: string }, machine: RestorationMachine, retryCount: number, setText: (text: string) => void, currentRef: { current: string }) {
  useEffect(() => {
    if (!sendFailed) return;
    const words = sent.current !== "" ? sent.current : failedQuestion ?? "";
    sent.current = "";
    if (words === "") return;
    applyRefill(refillDecision(words, currentRef.current, machine), machine, setText);
    machine.armedForRetry.current = retryCount;
  }, [sendFailed, failedError, failedQuestion, sent, machine, retryCount, setText, currentRef]);
}

/** The one settlement step: reset the bookkeeping, then empty the field's
 * underlying state only while it still holds exactly the machine's words. */
function settleRestoration(machine: RestorationMachine, setText: (text: string) => void, currentRef: { current: string }): void {
  machine.armed.current = false;
  machine.refillRefusedFor.current = undefined;
  const restoration = machine.restoration.current;
  machine.restoration.current = undefined;
  if (restoration !== undefined && currentRef.current === restoration) setText("");
}

/** A NEW recovery retry arrived — the count moved past everything the machine
 * already accounted for. Its outcome decides the draft whichever way the
 * renders batch: busy arms the settlement, a failure consumes the count so no
 * later Arrange can re-arm, and a same-batch success — the busy render
 * `@ai-sdk/react` 4.0.211 collapsed away — settles immediately, because the
 * count itself is the evidence the retry ran. */
function consumeRetry(machine: RestorationMachine, sendFailed: boolean, busy: boolean, retryCount: number, setText: (text: string) => void, currentRef: { current: string }): void {
  machine.armedForRetry.current = retryCount;
  if (busy) { machine.armed.current = true; return; }
  if (sendFailed) { machine.armed.current = false; return; }
  machine.armed.current = false;
  settleRestoration(machine, setText, currentRef);
}

/** No new retry: a failure disarms the machine so a quota release without
 * retry never poses as success, an unrelated busy turn arms nothing, and only
 * the quiet ending of a turn the machine already armed settles the draft. */
function stepIdleMachine(machine: RestorationMachine, sendFailed: boolean, busy: boolean, setText: (text: string) => void, currentRef: { current: string }): void {
  if (sendFailed) { machine.armed.current = false; return; }
  if (!busy && machine.armed.current) settleRestoration(machine, setText, currentRef);
}

/** The restoration settlement's whole state machine: exactly one new-retry
 * branch and one quiet branch, so a batched success, a failed retry, and an
 * unrelated Arrange each have exactly one outcome. */
function useRestorationSettlement(sendFailed: boolean, busy: boolean, retryCount: number, machine: RestorationMachine, setText: (text: string) => void, currentRef: { current: string }) {
  useEffect(() => {
    if (retryCount > machine.armedForRetry.current) {
      consumeRetry(machine, sendFailed, busy, retryCount, setText, currentRef);
      return;
    }
    stepIdleMachine(machine, sendFailed, busy, setText, currentRef);
  }, [sendFailed, busy, retryCount, machine, setText, currentRef]);
}

/** Every restoration claim dissolves: the composer emptied by its own send
 * holds nothing the machine owns, and the dismissal resets with the new
 * attempt whose failure owes the visitor these words back. */
function releaseRestoration(machine: RestorationMachine, retryCount: number): void {
  machine.restoration.current = undefined;
  machine.refillRefusedFor.current = undefined;
  machine.armed.current = false;
  machine.armedForRetry.current = retryCount;
}

/** The send itself: hand the text to the turn, clear the field, remember what
 * left because G5 may have to put it back, and drop every restoration claim —
 * the composer emptied by its own send holds nothing the machine owns, and
 * the dismissal resets with the new attempt: its failure owes the visitor
 * these words back regardless of what they did with the last failure's. */
function useMessageHandoff(onSend: (text: string) => void, sent: { current: string }, machine: RestorationMachine, retryCountRef: { current: number }, setText: (text: string) => void) {
  return useCallback((value: string) => {
    sent.current = value;
    releaseRestoration(machine, retryCountRef.current);
    setText("");
    onSend(value);
  }, [onSend, sent, machine, retryCountRef, setText]);
}

/** The visitor's own typing dissolves the restoration the machine placed:
 * what stands in the field afterwards is visitor-owned, and no retry outcome
 * may rewrite it. The dismissal is recorded per-word so a coincidentally
 * identical retype does not inherit the refusal. */
function useRestorationAwareChange(machine: RestorationMachine, setText: (text: string) => void) {
  return useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    if (machine.restoration.current !== undefined) {
      machine.refillRefusedFor.current = machine.restoration.current;
      machine.restoration.current = undefined;
    }
    setText(event.target.value);
  }, [machine, setText]);
}

function useRestoration(args: { sendFailed: boolean; failedError: unknown; failedQuestion: string | undefined; busy: boolean; retryCount: number }, sent: { current: string }, machine: RestorationMachine, setText: (text: string) => void, currentRef: { current: string }): void {
  useFailedSendRefill(args.sendFailed, args.failedError, args.failedQuestion, sent, machine, args.retryCount, setText, currentRef);
  useRestorationSettlement(args.sendFailed, args.busy, args.retryCount, machine, setText, currentRef);
}

function useComposerView(text: string, onSend: (text: string) => void, sent: { current: string }, machine: RestorationMachine, retryCountRef: { current: number }, setText: (text: string) => void) {
  const commit = useMessageHandoff(onSend, sent, machine, retryCountRef, setText);
  const change = useRestorationAwareChange(machine, setText);
  return { text, change, submit: useMemo(() => makeSubmit(text, commit), [text, commit]) };
}

/** The settling render shows an empty field even before the clearing effect
 * commits: the mask is the render projection of the lifecycle the settlement
 * effect already armed — never of question-text equality, so a partial reply
 * or an earlier identical question cannot masquerade as this turn's success.
 * The effect still owns the truth: it empties the underlying state, and the
 * mask only bridges the one commit in between. */
function settlingMask(text: string, machine: RestorationMachine, sendFailed: boolean, busy: boolean, retryCount: number): string {
  if (busy || sendFailed) return text;
  const owed = machine.armed.current || retryCount > machine.armedForRetry.current;
  const settling = owed && machine.restoration.current !== undefined && text === machine.restoration.current;
  return settling ? "" : text;
}

/** The field's displayed words: the underlying draft, masked in the one
 * settling commit before the clearing effect owns the truth, and persisted
 * exactly as displayed so the parked draft never holds what the visitor
 * cannot see. The mask reads the same owed-settlement condition the machine
 * transitions on — a batched retry success masks in the very commit its
 * count arrives with. */
function useDisplayedDraft(text: string, machine: RestorationMachine, sendFailed: boolean, busy: boolean, retryCount: number): string {
  const displayed = settlingMask(text, machine, sendFailed, busy, retryCount);
  useDraftPersistence(displayed);
  return displayed;
}

/** The mirrors every effect reads instead of stale closure state: the live
 * draft text and the live retry count, both assigned during render. */
function useLiveMirrors(text: string, retryCount: number) {
  const currentRef = useRef(text);
  currentRef.current = text;
  const retryCountRef = useRef(retryCount);
  retryCountRef.current = retryCount;
  return { currentRef, retryCountRef };
}

function useComposer(onSend: (text: string) => void, sendFailed: boolean, failedError: unknown, failedQuestion: string | undefined, busy: boolean, retryCount: number) {
  const [text, setText] = useState(readChatDraft);
  const sent = useRef("");
  const machine = useRestorationMachine();
  const { currentRef, retryCountRef } = useLiveMirrors(text, retryCount);
  useRestoration({ sendFailed, failedError, failedQuestion, busy, retryCount }, sent, machine, setText, currentRef);
  const displayed = useDisplayedDraft(text, machine, sendFailed, busy, retryCount);
  return useComposerView(displayed, onSend, sent, machine, retryCountRef, setText);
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
export function ChatInput({ dict, disabled, busy = false, quotaLocked = false, sendFailed = false, failedQuestion, failedError, retryCount = 0, onSend }: Props) {
  const composer = useComposer(onSend, sendFailed, failedError, failedQuestion, busy, retryCount);
  const withheld = sendWithheld(composer.text, disabled, busy, quotaLocked);
  const submit = withheld ? blockSubmit : composer.submit;
  const trailing = <SendKey dict={dict} withheld={withheld} busy={busy} />;
  const field = <ComposerField dict={dict} disabled={disabled} busy={busy} quotaLocked={quotaLocked} text={composer.text} onChange={composer.change} trailing={trailing} />;
  return (
    <form className={COMPOSER_CLASS} onSubmit={submit}>{field}</form>
  );
}
