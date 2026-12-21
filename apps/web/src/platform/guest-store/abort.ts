/** The error a guest-store write rejects with once its AbortSignal is cancelled. */
export function draftAbortError(): Error {
  const error = new Error("Draft write aborted");
  error.name = "AbortError";
  return error;
}
