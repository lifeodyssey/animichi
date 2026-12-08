/**
 * Whether the gateway refused a call for want of a signed-in account. Every
 * authenticated surface (users, saved-route saves, the itinerary door) answers
 * 401 for an absent or expired credential, and the oRPC error carries that
 * status; a caller decides what a visitor sees instead.
 */
export function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const status: unknown = (error as Record<string, unknown>).status;
  return typeof status === "number" ? status : undefined;
}

export function isUnauthorized(error: unknown): boolean {
  const status = statusOf(error);
  return status === 401 || status === 403;
}
