import * as cloudflare from "@pulumi/cloudflare";
import { config, stack } from "./config.ts"

// ── Support mail: the published support address, received and sent ──────────
// The terms and privacy pages give visitors one address. Cloudflare Email
// Routing hands its mail to an intake Worker, and Cloudflare Email Sending lets
// the owner answer as that address. Production only: both are zone-wide, and
// prod owns zone metadata (`hardening.ts`). A stack without `cloudflareZoneId`
// declares nothing. Decided by the owner on 2026-12-09: mail in and out both go
// through Cloudflare, declared in Pulumi.
//
// The destination mailbox is not here. It is account-wide and private, and one
// other stack owns it: this repository neither registers nor stores it, and the
// intake Worker, deployed elsewhere, is what reaches it.
//
// The apex MX, SPF and DKIM records are Cloudflare's: enabling Email Routing
// writes and locks them, and enabling Email Sending adds its own `cf-bounce`
// records the same way. Declare none of them. Anything else that later sends
// mail as the apex joins that SPF record, because a second one fails both.

/** The address the legal pages publish
 * (`apps/web/src/components/legal/LegalProse.tsx`). */
const SUPPORT_ADDRESS = "support@animichi.com";

/** The sending domain: the apex, which is the zone's own name. */
const SENDING_DOMAIN = "animichi.com";

/** Turns Email Routing on. `EmailRoutingSettings` would do the same through an
 * endpoint Cloudflare has deprecated, so only this one is declared. No `name`:
 * Cloudflare refuses the apex there (cloudflare/terraform-provider-cloudflare#5890). */
function enableEmailRouting(zoneId: string): cloudflare.EmailRoutingDns {
  return new cloudflare.EmailRoutingDns("support-mail", { zoneId });
}

/** Cloudflare keeps a sent message's full text for a week when the preview is on,
 * readable by any token that may read Email Sending, so it is off. */
function enableEmailSending(zoneId: string): cloudflare.EmailSendingSubdomain {
  return new cloudflare.EmailSendingSubdomain("support-mail-sending", {
    zoneId,
    name: SENDING_DOMAIN,
    previewEnabled: false,
  });
}

/** The only action the rule has: the Worker named in config, never a forward. */
function handToIntakeWorker(zoneId: string, script: string, dependsOn: cloudflare.EmailRoutingDns): void {
  const matchers = [{ type: "literal", field: "to", value: SUPPORT_ADDRESS }];
  const actions = [{ type: "worker", values: [script] }];
  new cloudflare.EmailRoutingRule(
    "support-mail",
    { zoneId, name: "support mail", enabled: true, matchers, actions },
    { dependsOn },
  );
}

/**
 * The rule is behind `supportMailRoutingEnabled`, which the owner turns on once
 * the intake Worker is deployed and its destination mailbox verified. Cloudflare
 * refuses a rule that names a Worker it cannot find, and mail routed before the
 * mailbox is verified is bounced or lost. The Worker's name comes from config and
 * is never renamed after deploy: a rename silently unbinds the rule.
 */
function provisionSupportMail(zoneId: string): void {
  const routing = enableEmailRouting(zoneId);
  enableEmailSending(zoneId);
  if (config.getBoolean("supportMailRoutingEnabled") ?? false) {
    handToIntakeWorker(zoneId, config.require("supportMailWorker"), routing);
  }
}

const mailZoneId = stack === "prod" ? config.get("cloudflareZoneId") : undefined;
if (mailZoneId) provisionSupportMail(mailZoneId);
