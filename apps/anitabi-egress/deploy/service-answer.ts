/**
 * Whether the deployed service answers, asked with an unsigned request to one of
 * its operations. A service that runs and holds its secrets refuses it as `auth`,
 * before it spends anything upstream.
 */
import { REFUSAL_HEADER } from "../src/response-marking.ts";
import { FLY_APP } from "./fly-app.ts";

export const SERVICE_QUESTION = `https://${FLY_APP}.fly.dev/anitabi/lite/1`;

/** A new machine takes a while to start, so the question is asked this many times at most. */
export const ATTEMPTS = 10;

const HEALTHY = "401 auth";

/** Ask until the service answers as a healthy one does: null when it did, otherwise what is wrong. */
export async function findingInAnswers(ask: () => Promise<Response>, pause: () => Promise<void>): Promise<string | null> {
  let answer = "";
  for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
    answer = await answerTo(ask);
    if (answer === HEALTHY) return null;
    await pause();
  }
  return `the service did not answer an unsigned request with ${HEALTHY}: the last of ${String(ATTEMPTS)} tries got ${answer}`;
}

async function answerTo(ask: () => Promise<Response>): Promise<string> {
  try {
    const response = await ask();
    return `${String(response.status)} ${response.headers.get(REFUSAL_HEADER) ?? "with no refusal of the service's own"}`;
  } catch {
    return "no answer";
  }
}
