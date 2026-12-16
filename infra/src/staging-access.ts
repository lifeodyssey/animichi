import * as pulumi from "@pulumi/pulumi";
import * as cloudflare from "@pulumi/cloudflare";
import { accountId, config, stack } from "./config.ts"
import { oneTimePinIdentityProviderId } from "./access-identity-provider.ts"

// ── Staging: the Cloudflare Access front door (D3 #1369) ─────────────────────
// Staging runs the same app as production, *anonymous access included*
// (`ANON_ACCESS_ENABLED = "true"` in `workers/api/wrangler.toml`
// `[env.staging.vars]`), so nothing of its own keeps strangers out. Production
// is open to the public; staging is not, and Access is its login: humans sign in against
// the identity policy below, automation presents a service token, and both
// are decided by Cloudflare before a request is billed as a Worker invocation.
//
// It replaces the WAF custom rule this file's neighbour used to declare. That
// rule could only ever cover hostnames on the zone, which left the two
// `*.workers.dev` origins CD actually smoke-tests wide open (#539) — an Access
// application takes them as ordinary public destinations.
//
// Shipped in two PRs on purpose: an application enforces the moment its policy
// exists, so PR 1 minted the token and taught every caller the two headers, and
// this one puts the door in front of them. Access is eventually consistent
// (spec §六 第 2 条), so enforcement lags the apply by a minute or two.
//
// Staging only. Production has no Access application — it has a real login —
// and `topology-prod.test.ts` pins that nothing here is built there.

type ServiceToken = cloudflare.ZeroTrustAccessServiceToken;

/**
 * One year, the provider's own default, written out rather than inherited.
 * Rotation is explicit (bump `clientSecretVersion`), never time-triggered, so
 * the expiry is a date somebody has to act on and it should be readable here.
 */
const TOKEN_DURATION = "8760h";

/** The application's name in the Zero Trust dashboard and on the login page. */
const APPLICATION_NAME = "animichi staging";

/** How long a human's Access session lasts before Cloudflare asks again. */
const SESSION_DURATION = "24h";

/**
 * A whole address, which is all this needs to decide.
 *
 * Not an attempt at RFC 5322 — that grammar admits quoted local parts and
 * comments, and a validator that chases it is a source of false rejections for
 * no gain here. The failures worth catching are the ones that produce a
 * SELECTOR NOTHING CAN MATCH: an empty local part (`@example.com`), an empty or
 * dotless domain (`owner@`, `owner@example`), whitespace anywhere
 * (`owner @example.com`), and more than one `@`. Everything else is Cloudflare's
 * problem at sign-in time, where it is visible.
 */
const COMPLETE_ADDRESS = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

/**
 * The two origins that are NOT on the zone, and so were never behind the WAF
 * rule this replaces.
 *
 * These are the literal hostnames `cd.yml`'s smoke job probes (pinned there by
 * `.github/test/cd-stage-smoke.test.rb`), and CD probes them rather
 * than the zone hostname because GitHub-runner IPs get a managed challenge at
 * the zone front door. A staging surface CI can reach and Access cannot see is
 * the hole #539 opened; listing them here is what closes it.
 */
const WORKERS_DEV_HOSTS = [
  "animichi-staging.zhenjiazhou0127.workers.dev",
  "animichi-web-staging.zhenjiazhou0127.workers.dev",
];

function mintStagingToken(name: string): ServiceToken {
  return new cloudflare.ZeroTrustAccessServiceToken(name, {
    accountId,
    name: `animichi-${name}`,
    duration: TOKEN_DURATION,
  });
}

/** Every hostname the application secures, primary first. */
function securedHostnames(): string[] {
  return [config.require("stagingDomain"), ...WORKERS_DEV_HOSTS];
}

/**
 * The hostnames as `destinations`, which is the field that is not on its way
 * out.
 *
 * `selfHostedDomains` would take the same strings, and is what a search still
 * finds first, but the installed provider marks it `@deprecated` and states the
 * sunset outright: "This field is deprecated in favor of `destinations` and
 * will be supported until **November 21, 2025.** If `destinations` are
 * provided, then `selfHostedDomains` will be ignored"
 * (`@pulumi/cloudflare@6.19.0`, `zeroTrustAccessApplication.d.ts` — the
 * `selfHostedDomains?` member of `ZeroTrustAccessApplicationArgs`). That date is
 * behind us, and the failure mode of a field the API has stopped reading is the
 * silent one: the application would exist, cover its primary `domain` alone,
 * and leave the two workers.dev origins open with everything green.
 *
 * A public destination carries a `uri`, not a `hostname` — `hostname` is the
 * private-network form ("Matches a valid SNI served by an HTTPS origin"), while
 * `uri` is documented as "Public destinations' URIs can include a domain and
 * path" and is what the provider's own example uses
 * (`ZeroTrustAccessApplicationDestination`, `types/input.d.ts:16196-16226`).
 * A bare hostname is a whole-host URI, which is what this wants.
 *
 * `type: "public"` and not `"worker"`: the account-level Worker destination
 * types Cloudflare shipped in 2026-08 are not in this provider's schema at all —
 * its enum is "public", "private".
 *
 * Both facts below are measured, not inferred (N4b, 2026-09-08, throwaway app on
 * an idle workers.dev host, deleted afterwards):
 *
 *   - `destinations[].uri` DOES enforce on a workers.dev host. Once Access had
 *     propagated (~20 s) a path reached only through `destinations` answered 403
 *     bare and passed through to the Worker with the two headers, exactly as the
 *     `domain` spelling N4 probed did.
 *   - **The API requires `domain` to be one of the destinations.** Creating an
 *     application whose `domain` was absent from the list was refused outright:
 *     `12130 access.api.error.invalid_request: domain not included in
 *     destinations`. `securedHostnames()` puts `stagingDomain` first and
 *     `publishAccessApplication` passes the same value as `domain`, which is what
 *     satisfies that rule; `topology-staging-access.test.ts` pins the pairing,
 *     because getting it wrong is not a wrong door but a failed apply.
 *   - **A `uri` is path-scoped.** In the probe a third path, named in no
 *     destination, reached the Worker unauthenticated. These are bare hostnames
 *     on purpose: a bare host is the whole host. Appending a path to one here
 *     would quietly un-protect everything else on it.
 */
function publicDestinations(): { type: string; uri: string }[] {
  return securedHostnames().map((uri) => ({ type: "public", uri }));
}

/**
 * The humans Access lets in, read from stack config rather than written here.
 *
 * Config because the list changes for reasons that have nothing to do with the
 * code — somebody joins, somebody's address changes — and a stack value is the
 * one place an operator can edit it without a deploy of the program. Encrypted,
 * because the addresses are private and this repository, like the log CD applies
 * it in, is public. A refusal is printed in that log, so it names an entry by
 * position and never quotes one.
 *
 * Empty is refused rather than applied. An `allow` policy with no include rules
 * is an application no human can open, and the first person to find that out is
 * the owner locked out of staging. An entry that is not a whole address is
 * refused for the same reason, one step earlier: Cloudflare stores whatever
 * string it is handed as the `email` selector, and a selector no authenticated
 * identity can ever equal is an include rule that never fires. An allowlist made
 * only of those is the empty allowlist wearing a disguise, and it would apply
 * cleanly (CodeRabbit on PR #1520).
 */
export function validateAccessAllowedEmails(emails: string[]): string[] {
  if (emails.length === 0) {
    throw new Error("stagingAccessAllowedEmails is empty: no human could sign in to staging");
  }
  const invalid = emails.findIndex((email) => !COMPLETE_ADDRESS.test(email));
  if (invalid !== -1) {
    throw new Error(`stagingAccessAllowedEmails[${invalid}] is not an email address`);
  }
  return emails;
}

/**
 * The stored list, parsed here rather than by `requireSecretObject`: on a value
 * that is not JSON — one address set without `--path` — that reader throws a
 * `ConfigTypeError` quoting it. The parser's own error is dropped for the same
 * reason.
 */
function parseAccessAllowedEmails(stored: string): string[] {
  try {
    return JSON.parse(stored) as string[];
  } catch {
    throw new Error("stagingAccessAllowedEmails is not a list: set one entry at a time, with --path");
  }
}

function allowedEmails(): pulumi.Output<string[]> {
  return config
    .requireSecret("stagingAccessAllowedEmails")
    .apply((stored) => validateAccessAllowedEmails(parseAccessAllowedEmails(stored)));
}

/**
 * The identity provider the human half of this door signs in with — READ from
 * the account, never created here.
 *
 * `allowedIdps` has to name something: left to default it means "all IdPs
 * configured in your account" (`zeroTrustAccessApplication.d.ts`), which widens
 * who is offered a login box the day the account grows a provider, with no edit
 * here. Why the name is read rather than declared, and why ≠1 is refused, are
 * the whole subject of `access-identity-provider.ts`.
 */
function accountOneTimePinId(): pulumi.Output<string> {
  return cloudflare
    .getZeroTrustAccessIdentityProvidersOutput({ accountId })
    .apply((account) => oneTimePinIdentityProviderId(account.results));
}

/**
 * Service Auth admits either the CI token or the service principal token.
 *
 * `non_identity` is the API's spelling, NOT the `nonIdentity` the installed
 * `.d.ts` prints for this attribute. `decision` is a bare `string` there, and
 * that "Available values" line is a per-language doc span the SDK generator
 * renders: the provider schema carries `pulumi-lang-nodejs=""nonIdentity""` …
 * `pulumi-lang-hcl=""non_identity""` for this one value, so the TS docs show a
 * name nothing converts on the way out (`pulumi-resource-cloudflare` v6.19.0
 * embedded schema). Only the apply says so — the mocked topology tests never
 * reach a validator, and the preflight preview builds no staging resources:
 * `decision value must be one of: ["allow" "deny" "non_identity" "bypass"]`
 * (#1369 landing run). That is what the pinned literal below is guarding.
 */
function serviceAuthPolicy(tokens: ServiceToken[]): cloudflare.ZeroTrustAccessPolicy {
  return new cloudflare.ZeroTrustAccessPolicy("staging-ci-service-auth", {
    accountId,
    name: "staging CI service token",
    decision: "non_identity",
    includes: tokens.map((token) => ({ serviceToken: { tokenId: token.id } })),
  });
}

/** Identity: the named humans, after signing in with their identity provider. */
function ownerSignInPolicy(): cloudflare.ZeroTrustAccessPolicy {
  return new cloudflare.ZeroTrustAccessPolicy("staging-owner-sign-in", {
    accountId,
    name: "staging owners",
    decision: "allow",
    includes: allowedEmails().apply((emails) => emails.map((email) => ({ email: { email } }))),
  });
}

/**
 * Both policies, in evaluation order.
 *
 * Service Auth first so automation is decided without ever being offered an
 * identity provider: `decision: "non_identity"` is the only action that answers
 * a service token, and an `allow` policy reached first would redirect the CD
 * smoke probe to a login page it cannot read (issue #1369, "policy action 必须
 * 是 Service Auth，否则 Access 会要求 IdP 登录").
 */
function attachedPolicies(tokens: ServiceToken[]) {
  return [
    { id: serviceAuthPolicy(tokens).id, precedence: 1 },
    { id: ownerSignInPolicy().id, precedence: 2 },
  ];
}

function publishAccessApplication() {
  const ci = mintStagingToken("staging-ci");
  const servicePrincipal = mintStagingToken("staging-service-principal");
  new cloudflare.ZeroTrustAccessApplication("staging", {
    accountId,
    name: APPLICATION_NAME,
    type: "self_hosted",
    domain: config.require("stagingDomain"),
    destinations: publicDestinations(),
    // Named, not defaulted. `allowedIdps` is an APPLICATION input — the policy
    // resource has no such member (`ZeroTrustAccessPolicyArgs`) — and the
    // policy-level equivalent, an `includes[].loginMethod` rule, would be wrong
    // here anyway: include rules are OR'd, so adding one beside the email rules
    // would admit anyone who completed an OTP, whatever their address.
    allowedIdps: [accountOneTimePinId()],
    sessionDuration: SESSION_DURATION,
    // Nothing to advertise: every caller of staging knows the hostname it
    // wants, and an App Launcher tile only invites a click that ends in a deny.
    appLauncherVisible: false,
    policies: attachedPolicies([ci, servicePrincipal]),
  });
  return { ci, servicePrincipal };
}

const tokens = stack === "staging" ? publishAccessApplication() : undefined;

// The two outputs below are the ESC environment's import source. Pulumi ESC's
// `pulumi-stacks` provider reads a stack's OUTPUTS by name, so the names are the
// contract: `lifeodyssey/animichi/staging` maps `stagingAccessClientId` →
// `CF_ACCESS_CLIENT_ID` and `stagingAccessClientSecret` → `CF_ACCESS_CLIENT_SECRET`
// under `environmentVariables`. Renaming either output silently empties the ESC
// keys, so `topology-staging-access.test.ts` pins both names.

/** The value Access checks in the `CF-Access-Client-Id` request header. */
export const stagingAccessClientId = tokens?.ci.clientId;

/**
 * The value Access checks in the `CF-Access-Client-Secret` request header.
 *
 * Sealed explicitly. `AGENTS.md` states the cost of getting this wrong: an
 * unmarked value is written into Pulumi Cloud state in the clear and comes back
 * out in the clear in any operator `pulumi stack export`, and this repository is
 * public. The provider marks the attribute sensitive on its own; this asserts
 * the property rather than trusting one mechanism for it.
 */
export const stagingAccessClientSecret =
  tokens === undefined ? undefined : pulumi.secret(tokens.ci.clientSecret);

export const stagingServicePrincipalClientId = tokens?.servicePrincipal.clientId;
export const stagingServicePrincipalClientSecret =
  tokens === undefined ? undefined : pulumi.secret(tokens.servicePrincipal.clientSecret);
