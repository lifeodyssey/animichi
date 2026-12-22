/**
 * The closed 5-block micro-block validation set. A payload outside the
 * catalog fails closed to a plain-text fallback and is never rendered as UI.
 */

import { MicroBlockSchema, type MicroBlock } from "@animichi/contract";

/** The plain-text fallback shown when a micro-block payload is invalid. */
export const MICRO_BLOCK_FALLBACK_TEXT = "This update could not be displayed.";

/** Parse result: either a validated catalog block or the plain-text fallback. */
export type MicroBlockParse =
  | { readonly ok: true; readonly block: MicroBlock }
  | { readonly ok: false; readonly fallback: string };

/** Validate one micro-block payload against the closed catalog. */
export function parseMicroBlock(value: unknown): MicroBlockParse {
  const parsed = MicroBlockSchema.safeParse(value);
  if (parsed.success) return { ok: true, block: parsed.data };
  return { ok: false, fallback: MICRO_BLOCK_FALLBACK_TEXT };
}
