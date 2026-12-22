/**
 * The edge gateway's error lane: the typed `EdgeHttpError` every door
 * throws, the error-envelope parsing, and the Turnstile-refusal
 * invalidation both the stream-failure path and the raw `!response.ok`
 * path share. The server's affirmative Turnstile refusal — on ANY door —
 * is proof that nothing it holds carries this visitor: the cached pass
 * (expired, clobbered, never landed) is exactly what the refusal is
 * about, so it dies with the token it replaced and the next attempt
 * solves fresh end to end. Every other 403 — ownership, budget — is not
 * about the pass at all and touches nothing.
 */

import { z } from "zod";
import { clearTurnstileToken } from "../../lib/turnstile/token-store";
import { forgetTurnstilePass } from "../../lib/turnstile/pass-exchange";

export class EdgeHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly retryAfterSeconds?: number,
    readonly serverMessage?: string,
  ) {
    super(message);
    this.name = "EdgeHttpError";
  }
}

export function invalidateOnTurnstileRefusal(status: number, code: string | undefined): void {
  if (status !== 403) return;
  if (code !== "turnstile_required" && code !== "turnstile_failed") return;
  clearTurnstileToken();
  forgetTurnstilePass();
}

interface ErrorEnvelope {
  readonly code?: string;
  readonly message?: string;
  readonly retryAfterSeconds?: number;
}

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    retry_after_seconds: z.number(),
  }).partial().optional(),
});

export async function readErrorEnvelope(response: Response): Promise<ErrorEnvelope> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return {};
  }
  return envelopeOf(payload);
}

function envelopeOf(payload: unknown): ErrorEnvelope {
  const parsed = ErrorEnvelopeSchema.safeParse(payload);
  if (!parsed.success || parsed.data.error === undefined) return {};
  const { code, message, retry_after_seconds } = parsed.data.error;
  return {
    ...(code === undefined ? {} : { code }),
    ...(message === undefined ? {} : { message }),
    ...(retry_after_seconds === undefined ? {} : { retryAfterSeconds: retry_after_seconds }),
  };
}

function retryAfterOf(response: Response, bodyValue: number | undefined): number | undefined {
  if (bodyValue !== undefined) return bodyValue;
  const header = response.headers.get("Retry-After");
  if (header === null) return undefined;
  const parsed = Number.parseInt(header, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function errorOf(label: string, response: Response, body: ErrorEnvelope): EdgeHttpError {
  return new EdgeHttpError(
    `${label} answered ${String(response.status)}`,
    response.status,
    body.code,
    retryAfterOf(response, body.retryAfterSeconds),
    body.message,
  );
}

export async function errorForResponse(response: Response, label: string): Promise<EdgeHttpError> {
  const body = await readErrorEnvelope(response);
  invalidateOnTurnstileRefusal(response.status, body.code);
  return errorOf(label, response, body);
}
