/**
 * Pure account-identity helpers for the settings dialog (FE-T3C): the
 * signed-in account label comes from the session JWT's claims, decoded
 * locally — the token is already the artifact every API call carries, so a
 * second round trip just to render the label would be pure cost. This is a
 * READ-ONLY projection: verification happens at the edge on every request;
 * a forged label here could only mislabel its owner's own screen.
 *
 * The mapping from the app's `AuthStatus` to the dialog's `AccountView`
 * also lives here, so the three postures (pending/guest/signed-in) are
 * decided in one pure, testable place.
 */

import type { AuthStatus } from "../../../lib/auth/session";
import type { AccountView } from "../AccountSection";

function decodePayload(segment: string): unknown {
  const base64 = segment.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

/** The email claim of a session JWT, or undefined for a malformed/absent one. */
export function emailClaimOf(token: string): string | undefined {
  const segment = token.split(".")[1];
  if (!segment) return undefined;
  try {
    return claimOf(decodePayload(segment));
  } catch {
    return undefined;
  }
}

function claimOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null || !("email" in payload)) return undefined;
  const email = payload.email;
  return typeof email === "string" && email !== "" ? email : undefined;
}

/** The dialog posture for one auth answer: pending stays pending (the label
 * arrives asynchronously), anonymous renders the guest prompt, and a
 * signed-in visitor renders their label — the email when the token carries
 * it, the generic signed-in marker otherwise. */
export function accountViewOf(status: AuthStatus, email: string | undefined): AccountView {
  if (status === "pending") return { kind: "pending" };
  if (status === "anonymous") return { kind: "guest" };
  return { kind: "signed_in", label: email };
}
