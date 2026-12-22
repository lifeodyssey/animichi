import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { RecomputeStatus } from "../components/SelectionTray";
import { isTurnActive } from "../lib/turn-gate";
import type { ChatSession, ChatUIMessage } from "../use-chat-session";
import type { CandidatePick } from "../../../platform/workbench/candidate-pick";
import { useFiringPoint, useSelectionSettle } from "./use-selection-settle";
import type { FiringPoint } from "./use-selection-settle";
import { selectionSucceededIn } from "./use-clarify-resolution";
import type { SetSelectionStatus } from "./use-selection-settle";

/**
 * The channel a clarify-candidate pick travels on. `useClarifyPickState` below
 * is the session's implementation (W1 #1220): `pick` fires the structured
 * selection through the deterministic channel, the shared settle watcher
 * reports it settled or failed, and `resend` retries the failed pick itself
 * (same message, same idempotency key) instead of replaying history — a failed
 * pick re-arms the clarify card through `status`. The photo offer's own channel
 * — which confirmed a sessionless offer and reported no failure state of its
 * own — was deleted with the photo search surface in #1604.
 */
export interface ClarifyPickTurn {
  /** Whether a structured selection channel is wired at all. */
  readonly enabled: boolean;
  /** The shared status gate's verdict: may a send fire right now? */
  readonly sendable: boolean;
  readonly status: RecomputeStatus;
  readonly lastPick: CandidatePick | undefined;
  readonly pick: (pick: CandidatePick) => void;
  readonly resend: () => void;
}

/** Outside a pick scope (history rows, bare card tests) picks fall back to free text. */
const DISABLED_PICK: ClarifyPickTurn = {
  enabled: false,
  sendable: true,
  status: "idle",
  lastPick: undefined,
  pick: () => undefined,
  resend: () => undefined,
};

/** A settled transcript row is evidence, never a live channel — UNLESS the
 * server's own projection still names its clarification as the open one.
 * `native-selection.ts` records a successful pick without opening a new
 * model operation, so the replay keeps offering the ORIGINAL clarify
 * operation long after its id closed; row age alone can never tell the two
 * apart, only `pending_clarification_id` can. */
export interface ClarifyAuthority {
  /** Whether a card carrying this clarification id may send a pick NOW. */
  readonly mayPick: (clarificationId: number | undefined) => boolean;
}

/** Bare card surfaces (stories, isolated tests) carry no transcript verdict:
 * they keep the historical live behaviour. */
const UNWIRED_AUTHORITY: ClarifyAuthority = { mayPick: () => true };

const ClarifyAuthorityContext = createContext<ClarifyAuthority>(UNWIRED_AUTHORITY);

export function ClarifyAuthorityProvider({ authority, children }: Readonly<{ authority: ClarifyAuthority; children: ReactNode }>) {
  return <ClarifyAuthorityContext.Provider value={authority}>{children}</ClarifyAuthorityContext.Provider>;
}

export function useClarifyAuthority(): ClarifyAuthority {
  return useContext(ClarifyAuthorityContext);
}

const ClarifyPickContext = createContext<ClarifyPickTurn>(DISABLED_PICK);

type SetPick = (pick: CandidatePick) => void;

/** The pre-send boundary, written before the SDK mutates a single message:
 * a same-batch answer can already sit in the first busy render's messages. */
function captureBoundary(chat: ChatSession, firingPoint: FiringPoint): void {
  firingPoint.capture(chat.messages.length, chat.error);
}

function firePick(chat: ChatSession, setStatus: SetSelectionStatus, setLastPick: SetPick, firingPoint: FiringPoint, pick: CandidatePick) {
  if (isTurnActive(chat.status)) return;
  setLastPick(pick);
  captureBoundary(chat, firingPoint);
  setStatus("busy");
  chat.sendCandidatePick(pick);
}

function usePick(chat: ChatSession, setStatus: SetSelectionStatus, setLastPick: SetPick, firingPoint: FiringPoint) {
  return useCallback(
    (pick: CandidatePick) => { firePick(chat, setStatus, setLastPick, firingPoint, pick); },
    [chat, setStatus, setLastPick, firingPoint],
  );
}

function useResend(chat: ChatSession, lastPick: CandidatePick | undefined, setStatus: SetSelectionStatus, firingPoint: FiringPoint) {
  const { resendCandidatePick, status } = chat;
  return useCallback(() => {
    if (lastPick === undefined || isTurnActive(status)) return;
    captureBoundary(chat, firingPoint);
    setStatus("busy");
    resendCandidatePick(lastPick);
  }, [resendCandidatePick, status, lastPick, setStatus, chat, firingPoint]);
}

/** The live pick turn; owned by ChatPage, shared through the provider. */
function usePickTurnState(sessionKey?: string) {
  const [status, setStatus] = useState<RecomputeStatus>("idle");
  const [lastPick, setLastPick] = useState<CandidatePick>();
  const [prevKey, setPrevKey] = useState(sessionKey);
  if (prevKey !== sessionKey) { setPrevKey(sessionKey); setStatus("idle"); setLastPick(undefined); }
  return { status, setStatus, lastPick, setLastPick };
}

/** The settle watcher reads only the TRANSPORT: an HTTP 200 turn whose
 * envelope declares the selection itself a failure (`success: false`, the
 * server's own business verdict) settles "idle" there — while the id is
 * still open server-side. A turn the transport carried but the business
 * rejected is a failed pick: the card re-arms through the shared `failed`
 * state, and no success machinery may treat it as resolved. */
function settleBusiness(status: RecomputeStatus, messages: readonly ChatUIMessage[], index: number, setStatus: SetSelectionStatus): void {
  if (status === "idle" && !selectionSucceededIn(messages, index)) setStatus("failed");
}

function useBusinessOutcome(status: RecomputeStatus, chat: ChatSession, setStatus: SetSelectionStatus, firingPoint: FiringPoint): void {
  const windowIndex = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (status === "busy") { windowIndex.current ??= firingPoint.count.current ?? chat.messages.length; return; }
    if (windowIndex.current === undefined) return;
    settleBusiness(status, chat.messages, windowIndex.current, setStatus);
    windowIndex.current = undefined;
  }, [status, chat.messages, setStatus, firingPoint]);
}

/** The live pick turn; owned by ChatPage, shared through the provider. */
export function useClarifyPickState(chat: ChatSession, sessionKey?: string): ClarifyPickTurn {
  const { status, setStatus, lastPick, setLastPick } = usePickTurnState(sessionKey);
  const firingPoint = useFiringPoint();
  const pick = usePick(chat, setStatus, setLastPick, firingPoint);
  const resend = useResend(chat, lastPick, setStatus, firingPoint);
  useSelectionSettle(status, chat, setStatus, firingPoint);
  useBusinessOutcome(status, chat, setStatus, firingPoint);
  const sendable = !isTurnActive(chat.status);
  return useMemo(() => ({ enabled: true, sendable, status, lastPick, pick, resend }), [sendable, status, lastPick, pick, resend]);
}

type ProviderProps = Readonly<{ turn: ClarifyPickTurn; children: ReactNode }>;

export function ClarifyPickProvider({ turn, children }: ProviderProps) {
  return <ClarifyPickContext.Provider value={turn}>{children}</ClarifyPickContext.Provider>;
}

export function useClarifyPick(): ClarifyPickTurn {
  return useContext(ClarifyPickContext);
}
