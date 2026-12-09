import type * as pulumi from "@pulumi/pulumi";
import * as cloudflare from "@pulumi/cloudflare";
import { accountId, config, stack } from "./config.ts"

// ── Support mail: the published support address, forwarded ──────────────────
// The terms and privacy pages give visitors one address, and Cloudflare Email
// Routing forwards it to a private mailbox. Production only: Email Routing is
// zone-wide, and prod owns zone metadata (`hardening.ts`). A stack without both
// `cloudflareZoneId` and `supportMailbox` declares nothing.
//
// `supportMailbox` is private and this repository is public: it is encrypted
// stack config, and every input it reaches is sealed whole, because Pulumi's
// engine seals an output only where the input of the same name is a secret.
//
// The apex MX, SPF and DKIM records are Cloudflare's: enabling Email Routing
// writes and locks them. Anything that later sends mail as the apex joins that
// SPF record, because a second one fails both.

/** The address the legal pages publish
 * (`apps/web/src/components/legal/LegalProse.tsx`). */
const SUPPORT_ADDRESS = "support@animichi.com";

type RuleAction = cloudflare.types.input.EmailRoutingRuleAction;

/** Turns Email Routing on. `EmailRoutingSettings` would do the same through an
 * endpoint Cloudflare has deprecated, so only this one is declared. No `name`:
 * Cloudflare refuses the apex there (cloudflare/terraform-provider-cloudflare#5890). */
function enableEmailRouting(zoneId: string): cloudflare.EmailRoutingDns {
  return new cloudflare.EmailRoutingDns("support-mail", { zoneId });
}

/** Registering the mailbox is what makes Cloudflare mail it a verification link. */
function registerMailbox(email: pulumi.Output<string>): cloudflare.EmailRoutingAddress {
  return new cloudflare.EmailRoutingAddress("support-mailbox", { accountId, email });
}

/** Sealed whole: the list is the rule's input, and the mailbox only inside it. */
export function forwardTo(mailbox: pulumi.Output<string>): pulumi.Output<RuleAction[]> {
  return mailbox.apply((address) => [{ type: "forward", values: [address] }]);
}

function forwardSupportMail(zoneId: string, mailbox: pulumi.Output<string>, dependsOn: pulumi.Resource[]): void {
  const matchers = [{ type: "literal", field: "to", value: SUPPORT_ADDRESS }];
  const actions = forwardTo(mailbox);
  new cloudflare.EmailRoutingRule(
    "support-mail",
    { zoneId, name: "support mail", enabled: true, matchers, actions },
    { dependsOn },
  );
}

/**
 * Two applies, with the mailbox owner's click between them: the first registers
 * the mailbox, and `supportMailboxVerified` adds the rule to the second. A
 * forward to an unverified mailbox does not work, and a rule refused half-way
 * would fail the domain steps that share its apply (`Pulumi.prod.yaml`).
 * Changing the mailbox repeats both: unset the flag with the new address.
 */
function provisionSupportMail(zoneId: string, mailbox: pulumi.Output<string>): void {
  const prerequisites = [enableEmailRouting(zoneId), registerMailbox(mailbox)];
  if (config.getBoolean("supportMailboxVerified") ?? false) {
    forwardSupportMail(zoneId, mailbox, prerequisites);
  }
}

const mailZoneId = stack === "prod" ? config.get("cloudflareZoneId") : undefined;
const supportMailbox = config.getSecret("supportMailbox");
if (mailZoneId && supportMailbox) provisionSupportMail(mailZoneId, supportMailbox);
