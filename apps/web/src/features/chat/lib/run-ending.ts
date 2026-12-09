import { RunFailureReason } from "@animichi/contract";

/** What a failed request left behind, as far as telling a run's ending from a lost connection needs it. */
export interface FailedRequest {
  readonly error: Error | undefined;
  readonly lastHttpStatus: () => number | undefined;
}

/** Why the host ended the run, when it says so. The host uses these words for a
 * run that is over and for nothing else; a lost connection, a refused request
 * and a fault the host recovers from all carry other text. */
export function runEnding({ error, lastHttpStatus }: FailedRequest): RunFailureReason | undefined {
  if ((lastHttpStatus() ?? 0) >= 400) return undefined;
  return RunFailureReason.safeParse(error?.message).data;
}
