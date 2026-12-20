/** Prod topology with the cutover flag ON.
 *
 * These assert the things `tsc` cannot: which script each hostname resolves
 * to, the exact route patterns, the redirect's direction, and that the www
 * placeholder is proxied. Every one of them is a mistake that type-checks
 * cleanly and only surfaces once DNS is live.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { buildStack, only, ofType, unseal, type Built } from "./testing/harness.ts";

const built: Built[] = await buildStack("prod", {
  cloudflareAccountId: "acct",
  cloudflareZoneId: "zone",
  webRoutesEnabled: "true",
  webDomain: "animichi.com",
  wwwDomain: "www.animichi.com",
});

const CUSTOM_DOMAIN = "cloudflare:index/workersCustomDomain:WorkersCustomDomain";
const ROUTE = "cloudflare:index/workersRoute:WorkersRoute";
const DNS = "cloudflare:index/dnsRecord:DnsRecord";
const RULESET = "cloudflare:index/ruleset:Ruleset";
const ZONE_DNSSEC = "cloudflare:index/zoneDnssec:ZoneDnssec";
const SERVICE_TOKEN = "cloudflare:index/zeroTrustAccessServiceToken:ZeroTrustAccessServiceToken";
const ACCESS_APPLICATION = "cloudflare:index/zeroTrustAccessApplication:ZeroTrustAccessApplication";
const ACCESS_POLICY = "cloudflare:index/zeroTrustAccessPolicy:ZeroTrustAccessPolicy";
const ACCESS_IDP =
  "cloudflare:index/zeroTrustAccessIdentityProvider:ZeroTrustAccessIdentityProvider";
const ZONE_SETTING = "cloudflare:index/zoneSetting:ZoneSetting";

test("the apex serves the web Worker, not the edge Worker", () => {
  const domain = only(built, CUSTOM_DOMAIN);
  assert.equal(domain.inputs.hostname, "animichi.com");
  assert.equal(domain.inputs.service, "animichi-web");
});

test("the API and map asset surfaces are routed to the edge Worker", () => {
  const patterns = ofType(built, ROUTE).map((r) => r.inputs.pattern).sort();
  assert.deepEqual(patterns, [
    "animichi.com/catalog/public/*",
    "animichi.com/healthz",
    "animichi.com/img/*",
    "animichi.com/tiles/*",
    "animichi.com/v1/*",
  ]);
  for (const route of ofType(built, ROUTE)) {
    assert.equal(route.inputs.zoneId, "zone", "a route on the wrong zone matches nothing");
    assert.equal(route.inputs.script, "animichi", `${String(route.inputs.pattern)} script`);
  }
});

test("the apex DNS records are exactly the four CAA issuers", () => {
  // The Custom Domain owns the apex hostname record itself (Cloudflare creates
  // it and marks it read-only); declaring any other apex record would fight it.
  // CAA is the deliberate exception: it is the one record class that must live
  // beside the hostname it constrains.
  const apex = ofType(built, DNS).filter((r) => r.inputs.name === "animichi.com");
  assert.equal(apex.length, 4);
  assert.equal(apex.every((r) => r.inputs.type === "CAA"), true);
  assert.equal(apex.every((r) => r.inputs.zoneId === "zone"), true);
  assert.equal(apex.every((r) => (r.inputs.data as { tag: string }).tag === "issue"), true);
  const issuers = apex
    .map((r) => (r.inputs.data as { value: string }).value)
    .sort();
  assert.deepEqual(issuers, [
    "digicert.com; cansignhttpexchanges=yes",
    "letsencrypt.org",
    "pki.goog; cansignhttpexchanges=yes",
    "ssl.com",
  ]);
});

test("the www placeholder is the reserved originless address AND proxied", () => {
  const record = ofType(built, DNS).find((r) => r.inputs.name === "www.animichi.com");
  assert.ok(record, "www placeholder record missing");
  assert.equal(record.inputs.content, "192.0.2.0");
  // Unproxied, the request goes to a reserved address that answers nothing and
  // the redirect rule never runs. This is the assertion that catches that.
  assert.equal(record.inputs.proxied, true);
});

test("the redirect points www AT the apex, not the other way round", () => {
  const redirect = ofType(built, RULESET).find((r) => r.name === "animichi-www-redirect");
  assert.ok(redirect, "www redirect ruleset missing");
  const rules = unseal(redirect.inputs.rules).value as Record<string, unknown>[];
  const rule = rules[0];
  assert.equal(
    String(rule.expression),
    'http.host eq "www.animichi.com"',
    "must match www — matching the apex would redirect the site to itself",
  );
  const params = rule.actionParameters as { fromValue: Record<string, unknown> };
  const target = params.fromValue.targetUrl as { expression: string };
  assert.match(target.expression, /"https:\/\/animichi\.com"/);
  assert.doesNotMatch(target.expression, /www/, "target must be the apex, not www");
  assert.equal(params.fromValue.statusCode, 301);
});

test("prod declares exactly two rulesets, and neither of them blocks", () => {
  // The `stack === "staging"` guards are what keep the staging-only rulesets off
  // this zone. A Block rule on the production zone is the worst thing this file
  // could emit — it used to be the WAF staging gate (deleted with #1369), and
  // the next one will be something else, so the assertion is on the SHAPE.
  const rulesets = ofType(built, RULESET).map((r) => r.name).sort();
  assert.deepEqual(rulesets, ["animichi-api-rate-limit", "animichi-www-redirect"]);
  for (const ruleset of ofType(built, RULESET)) {
    const rules = unseal(ruleset.inputs.rules).value as { action: string }[];
    assert.notEqual(rules[0].action, "block", `${ruleset.name} must not block`);
  }
});

test("DNSSEC is enabled on the zone", () => {
  assert.equal(only(built, ZONE_DNSSEC).inputs.zoneId, "zone");
});

test("the API rate limit dampens /v1 bursts across the zone", () => {
  const ruleset = ofType(built, RULESET).find((r) => r.name === "animichi-api-rate-limit");
  assert.ok(ruleset, "rate limit ruleset missing");
  assert.equal(ruleset.inputs.phase, "http_ratelimit");
  const rule = (unseal(ruleset.inputs.rules).value as Record<string, unknown>[])[0];
  assert.equal(rule.action, "managed_challenge");
  const ratelimit = rule.ratelimit as Record<string, unknown>;
  assert.deepEqual(ratelimit.characteristics, ["ip.src", "cf.colo.id"]);
  assert.equal(ratelimit.period, 10);
  assert.equal(ratelimit.requestsPerPeriod, 60);
  assert.equal(ratelimit.mitigationTimeout, 10);
  // Zone-scoped per PR #776: on this zone only the apex serves `/v1/*`
  // (www 301-redirects in http_request_dynamic_redirect, before
  // http_ratelimit), so a bare path match equals the apex match with no config
  // coupling. `/img/*` must stay OUTSIDE: the managed challenge is an HTML
  // page an <img> can never pass, so a thumbnail burst would break images and
  // lock the same address's API out with them (docs/ops/cloudflare-hardening.md).
  assert.doesNotMatch(String(rule.expression), /http\.host/, "must not match a host");
  assert.match(String(rule.expression), /starts_with\(http\.request\.uri\.path, "\/v1\/"\)/);
  assert.doesNotMatch(String(rule.expression), /"\/img\/"/, "static asset paths stay outside the API damper");
});

test("HSTS is on with a deliberate no-preload policy", () => {
  const setting = only(built, ZONE_SETTING);
  assert.equal(setting.inputs.settingId, "security_header");
  assert.equal(setting.inputs.zoneId, "zone");
  const sts = (setting.inputs.value as Record<string, unknown>)
    .strict_transport_security as Record<string, unknown>;
  assert.equal(sts.enabled, true);
  assert.equal(sts.max_age, 15552000);
  assert.equal(sts.include_subdomains, false);
  assert.equal(sts.preload, false);
});

test("production buckets are private and use the stable Wrangler names", () => {
  const buckets = ofType(built, "cloudflare:index/r2Bucket:R2Bucket");
  assert.equal(buckets.length, 4);
  assert.deepEqual(buckets.map((bucket) => bucket.inputs.name), [
    "catalog-media",
    "map-tiles",
    "docs-assets",
    "catalog-snapshots",
  ]);
  assert.equal(buckets.every((bucket) => bucket.inputs.accountId === "acct"), true);
});

test("production declares no R2 custom domain, so all buckets stay private", () => {
  // An R2 bucket is public only when an R2CustomDomain is attached. Asserting
  // none exist across the stack is the privacy invariant: catalog-media,
  // map-tiles, docs-assets and the new catalog-snapshots bucket are served
  // only through the edge/catalog Workers, never directly.
  const customDomains = ofType(built, "cloudflare:index/r2CustomDomain:R2CustomDomain");
  assert.deepEqual(customDomains, []);
});

test("production has no Cloudflare Access door and mints no token for one", async () => {
  // D3 #1369: only staging goes behind Cloudflare Access — production has a real
  // login. An application here would put every visitor behind an identity
  // provider, and a token minted for a door that does not exist is a live
  // credential sitting in production state with no consumer and nobody rotating
  // it. One assertion per resource kind, so a partial regrowth names itself.
  assert.deepEqual(ofType(built, SERVICE_TOKEN), []);
  assert.deepEqual(ofType(built, ACCESS_APPLICATION), []);
  assert.deepEqual(ofType(built, ACCESS_POLICY), []);
  // The identity provider is an ACCOUNT resource the staging stack happens to
  // own (it is the only Access consumer today). Two stacks declaring it would
  // fight over one account object on every apply, which is the same failure the
  // zone-hardening assertions above exist to prevent.
  assert.deepEqual(ofType(built, ACCESS_IDP), []);
  const program = await import("./index.ts");
  assert.equal(program.stagingAccessClientId, undefined);
  assert.equal(program.stagingAccessClientSecret, undefined);
  assert.equal(program.stagingServicePrincipalClientId, undefined);
  assert.equal(program.stagingServicePrincipalClientSecret, undefined);
});

test("a production state with the intake switch unset routes no mail", () => {
  const types = built.map((resource) => resource.type);
  assert.deepEqual(types.filter((type) => type.includes("emailRoutingRule") || type.includes("emailRoutingAddress")), []);
});

test("an unset Neon Auth base URL, production's state, derives no JWKS address or issuer", async () => {
  const program = await import("./index.ts");
  assert.equal(program.neonAuthJwksUrl, undefined);
  assert.equal(program.neonAuthIssuer, undefined);
});
