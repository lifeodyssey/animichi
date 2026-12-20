import { useCallback, useRef, useState } from "react";
import { clearAuthToken } from "../../lib/auth/auth-session";
import { OPERATION_REFUSED_CODE } from "./lib/error-classifier";
import { runEnding } from "./lib/run-ending";
import type { ChatSession } from "./use-chat-session";

export interface StreamRecovery {
  readonly recover: () => void;
  readonly recoverLatest: () => void;
  readonly recoverExpired: () => void;
  readonly recovering: boolean;
  /** Monotonic count of recovery attempts the visitor started. The composer's
   * restoration settlement keys on it: only a turn begun by an actual retry —
   * never an unrelated Arrange or gallery send — may clear a restored draft. */
  readonly retryCount: number;
}

export type RecoverableChat = Pick<ChatSession,
  "clearError" | "error" | "lastErrorCode" | "lastHttpStatus" | "postedTurn" | "resend" | "resendAnew" | "resumeStream">;

/** Structured selection retries retain their own typed request key. */
export interface FailedStepResend {
  readonly failed: boolean;
  readonly resend: () => void;
}

/** What a retry may resend besides the page's own messages. */
export interface RetrySources {
  readonly failedPick?: FailedStepResend;
  /** The question a reloaded page finds in its saved conversation. */
  readonly saved?: string;
}

/**
 * Where the newest question got to, from what the host has said of it and never
 * from the notice on screen: the host and the browser both call a turn timed out,
 * and only the host's is over.
 *  - `ended`: the host is done with it, or has voided its key;
 *  - `unsent`: the page posted it and no operation came back, so it may never
 *    have arrived;
 *  - `held`: an operation took it, and may still be answering.
 */
type TurnFate = "ended" | "unsent" | "held";

function turnFate(chat: RecoverableChat): TurnFate {
  if (runEnding(chat) !== undefined || chat.lastErrorCode() === OPERATION_REFUSED_CODE) return "ended";
  const posted = chat.postedTurn();
  return posted !== undefined && posted.operationId === undefined ? "unsent" : "held";
}

/** An ended question is asked anew and an unsent one under its own key, which the host runs once; a held one is read. */
function retryTurn(chat: RecoverableChat, saved: string | undefined): Promise<void> {
  const fate = turnFate(chat);
  chat.clearError();
  if (fate === "unsent") return chat.resend();
  const asked = fate === "ended" ? chat.resendAnew(saved) : undefined;
  return asked ?? chat.resumeStream({ metadata: { latest: false } });
}

function attempt(retry: () => Promise<void>, mark: (value: boolean) => void, setRetryCount: (update: (count: number) => number) => void): void {
  mark(true);
  setRetryCount((count) => count + 1);
  void retry().catch(() => undefined).then(() => { mark(false); });
}

/** One retry at a time: a second press before the page has rendered the first must not send again. */
function useSingleRetry() {
  const running = useRef(false), [recovering, setRecovering] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const mark = useCallback((value: boolean) => { running.current = value; setRecovering(value); }, []);
  const run = useCallback((retry: () => Promise<void>) => {
    if (!running.current) attempt(retry, mark, setRetryCount);
  }, [mark]);
  return { run, recovering, retryCount };
}

export function useStreamRecovery(chat: RecoverableChat, { failedPick, saved }: RetrySources = {}): StreamRecovery {
  const { run, recovering, retryCount } = useSingleRetry();
  const retry = useCallback(() => { run(() => retryTurn(chat, saved)); }, [run, chat, saved]);
  const recoverLatest = useCallback(() => { run(() => readLatest(chat)); }, [run, chat]);
  const recoverExpired = useCallback(() => { clearAuthToken(); retry(); }, [retry]);
  return { recover: useRecoverFailedStep(retry, run, failedPick), recoverLatest, recoverExpired, recovering, retryCount };
}

function readLatest(chat: RecoverableChat): Promise<void> {
  chat.clearError();
  return chat.resumeStream({ metadata: { latest: true } });
}

/** A structured resend is still the visitor's retry: it rides the same
 * single-flight runner as a text retry so the retry count advances with it —
 * the composer's restoration settlement keys on that count, and a pick retry
 * that bypassed it would leave the restored title in the composer forever
 * after its own success. */
function useRecoverFailedStep(retry: () => void, run: (step: () => Promise<void>) => void, failedPick: FailedStepResend | undefined) {
  return useCallback(() => {
    if (failedPick?.failed !== true) { retry(); return; }
    const resend = failedPick.resend;
    run(() => { resend(); return Promise.resolve(); });
  }, [retry, run, failedPick]);
}
