/**
 * Pure state-machine and email-validation behavior of the deferred-auth
 * lib. The reducer contract is the drawer's safety argument: a resend keeps
 * the confirmation visible, the double-submit window is closed by the
 * submitting/resending states, and the claim is idempotent — retry re-enters
 * claiming from error and duplicate settles are harmless.
 */

import { describe, expect, it } from "vitest";
import { validateEmail } from "../../../src/features/deferred-auth/lib/email";
import { IDLE_SEND_PHASE, NO_CLAIM_PHASE, claimReducer, isSendBusy, sendReducer } from "../../../src/features/deferred-auth/lib/auth-drawer-reducer";
import { deferredAuthLabels, DEFAULT_DEFERRED_AUTH_LABELS } from "../../../src/features/deferred-auth/lib/labels";

describe("validateEmail", () => {
  it("requires an address for empty and whitespace-only input", () => {
    expect(validateEmail("")).toEqual({ ok: false, error: "email_required" });
    expect(validateEmail("   ")).toEqual({ ok: false, error: "email_required" });
  });

  it("rejects malformed addresses", () => {
    for (const input of ["foo@", "@bar.com", "foo@bar", "plain", "a @bar.com"]) {
      expect(validateEmail(input)).toEqual({ ok: false, error: "email_invalid" });
    }
  });

  it("normalizes a valid address to lowercase trimmed form", () => {
    expect(validateEmail("  Fan@Example.COM  ")).toEqual({ ok: true, email: "fan@example.com" });
  });
});

describe("sendReducer", () => {
  it("moves idle → submitting → sent with the normalized recipient", () => {
    const submitting = sendReducer(IDLE_SEND_PHASE, { type: "send_started" });
    expect(submitting).toEqual({ status: "submitting" });
    expect(sendReducer(submitting, { type: "send_succeeded", email: "a@b.co" })).toEqual({ status: "sent", email: "a@b.co" });
  });

  it("keeps the confirmation visible during a resend", () => {
    const sent = sendReducer(IDLE_SEND_PHASE, { type: "send_succeeded", email: "a@b.co" });
    expect(sendReducer(sent, { type: "send_started" })).toEqual({ status: "resending", email: "a@b.co" });
  });

  it("ignores a duplicate send_started while one is in flight", () => {
    const submitting = sendReducer(IDLE_SEND_PHASE, { type: "send_started" });
    expect(sendReducer(submitting, { type: "send_started" })).toBe(submitting);
  });

  it("records send failures with the recipient for retry", () => {
    const failed = sendReducer(IDLE_SEND_PHASE, { type: "send_failed", email: "a@b.co" });
    expect(failed).toEqual({ status: "error", failedAction: "send", email: "a@b.co" });
  });

  it("returns to idle on edit_email and reset", () => {
    const sent = sendReducer(IDLE_SEND_PHASE, { type: "send_succeeded", email: "a@b.co" });
    expect(sendReducer(sent, { type: "edit_email" })).toEqual(IDLE_SEND_PHASE);
    expect(sendReducer(sent, { type: "reset" })).toEqual(IDLE_SEND_PHASE);
  });

  it("reports busy in submitting and resending only", () => {
    expect(isSendBusy(IDLE_SEND_PHASE)).toBe(false);
    expect(isSendBusy({ status: "submitting" })).toBe(true);
    expect(isSendBusy({ status: "resending", email: "a@b.co" })).toBe(true);
    expect(isSendBusy({ status: "sent", email: "a@b.co" })).toBe(false);
  });
});

describe("claimReducer", () => {
  it("moves none → claiming → claimed", () => {
    const claiming = claimReducer(NO_CLAIM_PHASE, { type: "claim_started" });
    expect(claiming).toEqual({ status: "claiming" });
    expect(claimReducer(claiming, { type: "claim_succeeded" })).toEqual({ status: "claimed" });
  });

  it("is idempotent: retry re-enters claiming from error, duplicate starts no-op", () => {
    const claiming = claimReducer(NO_CLAIM_PHASE, { type: "claim_started" });
    expect(claimReducer(claiming, { type: "claim_started" })).toBe(claiming);
    const errored = claimReducer(claiming, { type: "claim_failed" });
    expect(errored).toEqual({ status: "error" });
    expect(claimReducer(errored, { type: "claim_started" })).toEqual({ status: "claiming" });
  });

  it("settles to claimed even after a previous failure", () => {
    const errored = claimReducer(NO_CLAIM_PHASE, { type: "claim_failed" });
    expect(claimReducer(errored, { type: "claim_succeeded" })).toEqual({ status: "claimed" });
  });

  it("resets to none", () => {
    expect(claimReducer({ status: "claimed" }, { type: "reset" })).toEqual(NO_CLAIM_PHASE);
  });
});

describe("deferredAuthLabels", () => {
  it("merges partial overrides over the Japanese defaults", () => {
    const merged = deferredAuthLabels({ submitLabel: "Send" });
    expect(merged.submitLabel).toBe("Send");
    expect(merged.drawerTitle).toBe(DEFAULT_DEFERRED_AUTH_LABELS.drawerTitle);
  });
});
