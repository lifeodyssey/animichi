import { hasAuthSession } from "../../../lib/auth/auth-session";
import { getByokConfig } from "../../../lib/byok/byok-storage";

function payer(): "byok" | "user" | "anon" {
  if (getByokConfig() !== null) return "byok";
  return hasAuthSession() ? "user" : "anon";
}

/** What the host's daily refusals turn on: who pays for a question asked now,
 * and the UTC day it counts against. Of the visitor's own key it says only that
 * there is one. */
export function askingTerms(): string {
  return `${payer()}-${new Date().toISOString().slice(0, 10)}`;
}
