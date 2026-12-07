import { z } from "zod";

/**
 * Anonymous-access limit codes (issues #274 S1.8, #282 S1.10) and the payload
 * they carry. These are the *rejection* half of the anonymous contract: the
 * edge and the container ingress emit them on a `403` and the web client
 * classifies them into distinct fallback states. They live here because three
 * tiers have to agree on the literal string and the payload shape — a private
 * copy per tier is exactly how a D11/D12 banner degrades into a generic
 * "session expired".
 *
 * The two limits are deliberately separate, not two names for one thing: the
 * budget is a *global dollar* ceiling shared by every anonymous visitor; the
 * quota is *one identity's* daily message allowance. Only the quota can be
 * lifted by that visitor signing in — or by waiting for `quota_resets_at`.
 *
 * `403 + code` (rather than `429`) matches the `anon_budget_exhausted`
 * precedent; `quota_resets_at` carries the information a `Retry-After` would
 * have, so the client can auto-unlock and name the time instead of guessing at
 * "today", which is wrong across every timezone but the server's.
 */

/** Global anonymous daily-dollar breaker (X4); the API Worker's breaker (`workers/api/src/protect/cost-breaker.ts`) imports it. */
export const ANON_BUDGET_EXHAUSTED_CODE = "anon_budget_exhausted";

/** Per-identity daily message quota (S1.10). */
export const ANON_QUOTA_EXHAUSTED_CODE = "anon_quota_exhausted";

/** Every anonymous-limit rejection code, for exhaustive handling. */
export type AnonLimitCode =
  | typeof ANON_BUDGET_EXHAUSTED_CODE
  | typeof ANON_QUOTA_EXHAUSTED_CODE;

/** Payload on an `anon_quota_exhausted` rejection: when the allowance returns. */
export const AnonQuotaExhaustedData = z.object({
  quota_resets_at: z.iso.datetime({ offset: true }),
});
/** Inferred TS type for the anonymous quota rejection payload. */
export type AnonQuotaExhaustedData = z.infer<typeof AnonQuotaExhaustedData>;

/**
 * The full wire envelope both anonymous-limit rejections share: `code` +
 * `message` + `action: "login"` at the top level, with `data` present only
 * for the quota rejection (`AnonQuotaExhaustedData`) and absent for the
 * budget breaker's envelope.
 */
export const AnonLimitErrorEnvelope = z.object({
  error: z.object({
    code: z.enum([ANON_BUDGET_EXHAUSTED_CODE, ANON_QUOTA_EXHAUSTED_CODE]),
    message: z.string(),
    action: z.literal("login"),
    data: AnonQuotaExhaustedData.optional(),
  }),
});
/** Inferred TS type for the anonymous-limit 403 wire envelope. */
export type AnonLimitErrorEnvelope = z.infer<typeof AnonLimitErrorEnvelope>;

/**
 * Read `quota_resets_at` out of a parsed 403 body, if present. Returns
 * `undefined` for the budget rejection (whose envelope has no `data`) and
 * for anything that doesn't parse as `AnonLimitErrorEnvelope` at all — the
 * caller should already know it is looking at an anonymous-limit rejection
 * (e.g. `code === ANON_QUOTA_EXHAUSTED_CODE`) before reaching for this. The
 * one blessed extraction site (issue #282 review): every consumer reads the
 * nested shape through here instead of hand-rolling
 * `body?.error?.data?.quota_resets_at` at each call site.
 */
export function readQuotaResetsAt(body: unknown): string | undefined {
  const parsed = AnonLimitErrorEnvelope.safeParse(body);
  return parsed.success ? parsed.data.error.data?.quota_resets_at : undefined;
}

/**
 * Logged-in daily-limit codes and the payload they carry. The two classes the
 * identity matrix governs each get their own pair: anonymous visitors hit the
 * `ANON_*` pair above; a verified human hits the pair below when they spend
 * the platform's model key instead of their own.
 *
 * `user_budget_exhausted` is a *global dollar* ceiling shared by every
 * logged-in free turn of the day; `user_quota_exhausted` is *one user's* daily
 * message allowance. Both recover at the next UTC midnight, so unlike the
 * anonymous pair the reset instant is REQUIRED data on both codes — the client
 * can always name the recovery time. The escape hatch is not `login` (the
 * caller is signed in) but `action: "byok"`: a visitor who brings their own
 * key is exempt from both limits, so the UI offers the settings deep-link
 * instead of a sign-in prompt.
 */

/** Shared logged-in daily-dollar breaker; the admission tier's reserve path and mid-conversation authority both read it. */
export const USER_BUDGET_EXHAUSTED_CODE = "user_budget_exhausted";

/** Per-user daily message quota. */
export const USER_QUOTA_EXHAUSTED_CODE = "user_quota_exhausted";

/** Every logged-in-limit rejection code, for exhaustive handling. */
export type UserLimitCode =
  | typeof USER_BUDGET_EXHAUSTED_CODE
  | typeof USER_QUOTA_EXHAUSTED_CODE;

/** Payload on a logged-in limit rejection: when both limits return (next UTC midnight). */
export const UserQuotaExhaustedData = z.object({
  quota_resets_at: z.iso.datetime({ offset: true }),
});
/** Inferred TS type for the logged-in limit rejection payload. */
export type UserQuotaExhaustedData = z.infer<typeof UserQuotaExhaustedData>;

/**
 * The full wire envelope both logged-in limit rejections share: `code` +
 * `message` + `action: "byok"`, with the reset instant required on both codes
 * (both limits recover at the next UTC midnight; `readUserQuotaResetsAt` is
 * the one blessed extraction site for it, mirroring the anonymous pair).
 */
export const UserLimitErrorEnvelope = z.object({
  error: z.object({
    code: z.enum([USER_BUDGET_EXHAUSTED_CODE, USER_QUOTA_EXHAUSTED_CODE]),
    message: z.string(),
    action: z.literal("byok"),
    data: UserQuotaExhaustedData,
  }),
});
/** Inferred TS type for the logged-in limit 403 wire envelope. */
export type UserLimitErrorEnvelope = z.infer<typeof UserLimitErrorEnvelope>;

/**
 * Read `quota_resets_at` out of a parsed 403 body carrying a logged-in limit
 * code. Returns `undefined` for anything that doesn't parse as
 * `UserLimitErrorEnvelope` — the caller should already know it is looking at a
 * logged-in limit rejection before reaching for this.
 */
export function readUserQuotaResetsAt(body: unknown): string | undefined {
  const parsed = UserLimitErrorEnvelope.safeParse(body);
  return parsed.success ? parsed.data.error.data.quota_resets_at : undefined;
}

/** Users-service error codes are feature-namespaced: ROUTE_*, CHECKIN_*, SHARE_*. */
export interface ErrorRegistryItem {
  readonly status: number;
  readonly category: string;
  readonly message: string;
  readonly data: z.ZodType;
}

type ErrorRegistry = Readonly<Record<string, ErrorRegistryItem>>;
type ErrorCode<Registry extends ErrorRegistry> = keyof Registry & string;
type PickedError<Registry extends ErrorRegistry, Code extends ErrorCode<Registry>> = Pick<
  Registry[Code],
  "status" | "message" | "data"
>;
type PickedErrors<Registry extends ErrorRegistry, Code extends ErrorCode<Registry>> = {
  [Key in Code]: PickedError<Registry, Key>;
};

function registryItem<Registry extends ErrorRegistry>(
  registry: Registry,
  code: ErrorCode<Registry>,
): ErrorRegistryItem {
  const item: ErrorRegistryItem | undefined = registry[code];
  if (!item) throw new Error(`Unknown error code: ${code}`);
  return item;
}

/** Pick oRPC error entries while dropping registry-only category metadata. */
export function pickErrors<Registry extends ErrorRegistry, const Code extends ErrorCode<Registry>>(
  registry: Registry,
  codes: readonly Code[],
): PickedErrors<Registry, Code> {
  const entries = codes.map((code) => {
    const { status, message, data } = registryItem(registry, code);
    return [code, { status, message, data }] as const;
  });
  return Object.fromEntries(entries) as PickedErrors<Registry, Code>;
}
