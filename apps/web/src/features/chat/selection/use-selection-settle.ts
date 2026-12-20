import { useCallback, useEffect, useRef } from "react";
import type { RefObject } from "react";
import { isTurnActive } from "../lib/turn-gate";
import type { RecomputeStatus } from "../components/SelectionTray";
import type { ChatSession, ChatUIMessage } from "../use-chat-session";

/**
 * Settlement watcher shared by the fired selection turns (point recompute and
 * clarify-candidate pick): a `busy` turn settles once its chat turn is over —
 * `idle` on success, `failed` on a settled error.
 *
 * Settlement must never depend on having SEEN a transient intermediate
 * render: `@ai-sdk/react` 4.0.211 consolidated `useChat` onto one batched
 * snapshot, so a turn that begins and ends inside one React batch — an
 * instant refusal, or a fast stream — can collapse `submitted`/`streaming`
 * away entirely, and a watcher that demanded a visible active phase first
 * would wait forever. Terminal evidence only, in precedence order:
 *
 *  - an exposed error: the SDK sets it only when the request is over;
 *  - assistant content beyond the pick's firing point: a streamed answer
 *    exists, so the turn is done when it is no longer active;
 *  - an observed active phase (the un-batched common case).
 *
 * A `busy` render with none of the three — the render the pick's own state
 * update commits before the send has even fired — settles nothing.
 */

export type SetSelectionStatus = (status: RecomputeStatus) => void;

type WatcherStep = Readonly<{
  status: RecomputeStatus;
  chatStatus: ChatSession["status"];
  error: Error | undefined;
  evidence: TurnEvidence;
  setStatus: SetSelectionStatus;
}>;

/** What proves the pick's turn has run, independent of render batching. */
interface TurnEvidence {
  readonly started: RefObject<boolean>;
  readonly sinceIndex: RefObject<number | undefined>;
  /** The error instance already exposed when the turn fired. Errors are only
   * cleared on a successful send path — a turn that starts with one still
   * carries it in the early renders — so an error is terminal evidence of
   * THIS turn only when it differs from what was already there. */
  readonly errorAtFire: RefObject<Error | undefined>;
  readonly messages: readonly Pick<ChatUIMessage, "role">[];
}

/** New assistant content past the pick's firing point — an actual assistant
 * message, never the bare user echo of the pick itself. */
function answerArrived(evidence: TurnEvidence): boolean {
  const sinceIndex = evidence.sinceIndex.current;
  return sinceIndex !== undefined && evidence.messages.slice(sinceIndex).some((message) => message.role === "assistant");
}

/** A busy selection settles once its turn is over, on terminal evidence only. */
function settleBusy({ chatStatus, error, evidence, setStatus }: WatcherStep): void {
  if (isTurnActive(chatStatus)) {
    evidence.started.current = true;
    return;
  }
  if (error !== undefined && error !== evidence.errorAtFire.current) setStatus("failed");
  else if (evidence.started.current || answerArrived(evidence)) setStatus("idle");
}

/** One watcher step; a later non-selection turn going active clears a stale verdict. */
function stepWatcher(step: WatcherStep): void {
  if (step.status === "busy") {
    settleBusy(step);
    return;
  }
  step.evidence.started.current = false;
  step.evidence.sinceIndex.current = undefined;
  step.evidence.errorAtFire.current = undefined;
  if (step.status === "failed" && isTurnActive(step.chatStatus)) step.setStatus("idle");
}

type EvidenceRefs = Readonly<{
  started: RefObject<boolean>;
  sinceIndex: RefObject<number | undefined>;
  errorAtFire: RefObject<Error | undefined>;
}>;

/**
 * The turn's firing point, written synchronously BEFORE the SDK send mutates
 * anything: the pre-send message count everything after belongs to, and the
 * error already exposed then. `@ai-sdk/react` 4.0.211 batches the whole turn
 * into one commit, so a same-batch successful answer can already sit in the
 * messages the first busy render sees — a boundary captured from that render
 * would land AFTER the answer and the turn would never settle (r1 BLOCKER 1).
 */
export interface FiringPoint {
  readonly count: { current: number | undefined };
  readonly error: { current: Error | undefined };
  readonly capture: (messageCount: number, error: Error | undefined) => void;
}

/** The mutable firing point every firing hook owns and the watcher reads. */
export function useFiringPoint(): FiringPoint {
  const count = useRef<number | undefined>(undefined);
  const error = useRef<Error | undefined>(undefined);
  const capture = useCallback((messageCount: number, exposed: Error | undefined) => {
    count.current = messageCount;
    error.current = exposed;
  }, []);
  return { count, error, capture };
}

/** The turn's firing point, taken on the first busy render only — preferring
 * the pre-send capture over whatever the batched render already shows. */
function captureFiringPoint(status: RecomputeStatus, evidence: EvidenceRefs, firingPoint: FiringPoint, messages: readonly unknown[], error: Error | undefined): void {
  if (status !== "busy" || evidence.sinceIndex.current !== undefined || evidence.started.current) return;
  evidence.sinceIndex.current = firingPoint.count.current ?? messages.length;
  evidence.errorAtFire.current = firingPoint.count.current !== undefined ? firingPoint.error.current : error;
}

/** No firing hook wired: the watcher falls back to render-time capture. */
const EMPTY_FIRING_POINT: FiringPoint = { count: { current: undefined }, error: { current: undefined }, capture: () => undefined };

export function useSelectionSettle(status: RecomputeStatus, chat: ChatSession, setStatus: SetSelectionStatus, firingPoint?: FiringPoint): void {
  const started = useRef(false);
  const sinceIndex = useRef<number | undefined>(undefined);
  const errorAtFire = useRef<Error | undefined>(undefined);
  const { status: chatStatus, error, messages } = chat;
  useEffect(() => {
    captureFiringPoint(status, { started, sinceIndex, errorAtFire }, firingPoint ?? EMPTY_FIRING_POINT, messages, error);
    stepWatcher({ status, chatStatus, error, evidence: { started, sinceIndex, errorAtFire, messages }, setStatus });
  }, [status, chatStatus, error, messages, setStatus, firingPoint]);
}
