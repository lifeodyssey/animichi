/** `upsertDestination` in `database-access/observability-destinations.ts`
 * against Cloudflare's Workers Observability destinations endpoint: find by
 * name, then create or update in place, and fail in sentences an operator can
 * act on without the response ever carrying a token into the CD log.
 *
 * The repository is public, so its Actions logs are too, and `LOGFIRE_TOKEN`
 * reaches Pulumi through stack config rather than as a masked Actions value:
 * an error that echoed it would publish it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { upsertDestination, type DestinationSpec } from "./database-access/observability-destinations.ts";
import {
  ACCOUNT_FIXTURE,
  DESTINATIONS_URL,
  FakeDestinationsApi,
  type ExistingDestination,
  type Refusal,
} from "./testing/observability-destinations-api.ts";

const CLOUDFLARE_TOKEN = "cloudflare-token-fixture";
const LOGFIRE_TOKEN = "logfire-token-fixture";
const ACCESS = { accountId: ACCOUNT_FIXTURE, apiToken: CLOUDFLARE_TOKEN };
const SPEC: DestinationSpec = {
  name: "animichi-staging-logfire-traces",
  dataset: "opentelemetry-traces",
  url: "https://logfire-us.pydantic.dev/v1/traces",
  headers: { Authorization: LOGFIRE_TOKEN },
};

/** Stub the endpoint before the code under test can send anything. */
function serve(existing: ExistingDestination[] = [], refusal?: Refusal): FakeDestinationsApi {
  const api = new FakeDestinationsApi(existing, refusal);
  globalThis.fetch = api.fetch;
  return api;
}

function otherDestinations(count: number): ExistingDestination[] {
  return Array.from({ length: count }, (_, index) => ({
    name: `other-${index}`, slug: `other-${index}-slug`, dataset: "opentelemetry-logs",
  }));
}

function sent(api: FakeDestinationsApi): string[] {
  return api.requests.map((request) => `${request.method} ${request.url.href.slice(DESTINATIONS_URL.length)}`);
}

test("an empty account is listed once, then the destination is created", async () => {
  const api = serve();
  assert.equal(await upsertDestination(ACCESS, SPEC), `${SPEC.name}-slug`);
  assert.deepEqual(sent(api), ["GET ?page=1&perPage=50", "POST "]);
});

test("a destination found on the second page is updated in place, never created again", async () => {
  const api = serve([...otherDestinations(50), { name: SPEC.name, slug: "existing-slug", dataset: SPEC.dataset }]);
  assert.equal(await upsertDestination(ACCESS, SPEC), "existing-slug");
  assert.deepEqual(sent(api), ["GET ?page=1&perPage=50", "GET ?page=2&perPage=50", "PATCH /existing-slug"]);
});

test("an update replaces the URL and headers and sends no dataset, which the endpoint cannot change", async () => {
  const api = serve([{ name: SPEC.name, slug: "existing-slug", dataset: SPEC.dataset }]);
  await upsertDestination(ACCESS, SPEC);
  assert.deepEqual(api.requests.at(-1)?.body, {
    enabled: true,
    configuration: { type: "logpush", url: SPEC.url, headers: { Authorization: LOGFIRE_TOKEN }, replaceHeaders: true },
  });
});

test("a name already taken by another dataset is refused, because an update cannot repair it", async () => {
  const api = serve([{ name: SPEC.name, slug: "existing-slug", dataset: "opentelemetry-logs" }]);
  await assert.rejects(upsertDestination(ACCESS, SPEC), /already exists with dataset opentelemetry-logs/);
  assert.deepEqual(sent(api), ["GET ?page=1&perPage=50"]);
});

test("a token without the write permission is told so, with Cloudflare's reason and no token", async () => {
  serve([], { method: "GET", status: 403, messages: [`Authentication error for ${CLOUDFLARE_TOKEN}`] });
  await assert.rejects(upsertDestination(ACCESS, SPEC), (error: Error) => {
    assert.match(error.message, /needs the Workers Observability Write permission/);
    assert.match(error.message, /Authentication error for \[redacted\]/);
    return true;
  });
});

test("a refused create names the preflight export and Cloudflare's reason, never the Logfire token", async () => {
  const echo = `preflight export failed: the receiver answered 401 to Authorization ${LOGFIRE_TOKEN}`;
  serve([], { method: "POST", status: 400, messages: [echo] });
  await assert.rejects(upsertDestination(ACCESS, SPEC), (error: Error) => {
    assert.match(error.message, /preflight export to the receiver/);
    assert.match(error.message, /the receiver answered 401 to Authorization \[redacted\]/);
    assert.doesNotMatch(error.message, new RegExp(LOGFIRE_TOKEN));
    return true;
  });
});

function assertListRefusal(errors: unknown[], reason: string): Promise<void> {
  globalThis.fetch = async () => Response.json({ success: false, errors }, { status: 400 });
  return assert.rejects(upsertDestination(ACCESS, SPEC), {
    message: `Cloudflare refused to list destinations (HTTP 400). Cloudflare said: ${reason}`,
  });
}

test("a 400 includes the reason behind Cloudflare's generic message", async () => {
  await assertListRefusal(
    [{ message: "Bad Request", detail: "destination limit exceeded" }],
    "Bad Request: destination limit exceeded",
  );
});

test("every occurrence of the API token and destination header is redacted from detail", async () => {
  const detail = `rejected ${CLOUDFLARE_TOKEN} and Authorization ${LOGFIRE_TOKEN} for ${CLOUDFLARE_TOKEN}`;
  await assertListRefusal(
    [{ message: "Bad Request", detail }],
    "Bad Request: rejected [redacted] and Authorization [redacted] for [redacted]",
  );
});

test("missing, blank, non-string and duplicate details leave only the trimmed messages", async () => {
  await assertListRefusal([
    { message: "one" },
    { message: " two ", detail: "  " },
    { message: "three", detail: 42 },
    { message: "four", detail: " four " },
  ], "one; two; three; four");
});

test("a readable detail stands alone when the message is absent or unreadable", async () => {
  await assertListRefusal([
    { detail: " invalid URL " },
    { message: "  ", detail: "unknown dataset" },
    { message: false, detail: "invalid header" },
  ], "invalid URL; unknown dataset; invalid header");
});

test("a refusal without any readable message or detail keeps the fallback", async () => {
  await assertListRefusal([null, {}, { message: "  ", detail: 42 }], "no error message");
});

test("a 200 whose envelope says success: false is a refusal, not a created destination", async () => {
  serve([], { method: "POST", status: 200, messages: ["destination limit reached"] });
  await assert.rejects(
    upsertDestination(ACCESS, SPEC),
    /Cloudflare refused to create destination animichi-staging-logfire-traces \(HTTP 200\).*destination limit reached/,
  );
});

test("a list that keeps serving full pages stops at the page cap instead of looping", async () => {
  const api = serve(otherDestinations(1050));
  await assert.rejects(upsertDestination(ACCESS, SPEC), /more than 20 pages/);
  assert.equal(api.requests.length, 20);
});
