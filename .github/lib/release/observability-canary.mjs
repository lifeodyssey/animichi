/**
 * The staging observability leak canary: two probes that carry recognizable,
 * never-secret marker values through the deployed staging edge, and the
 * document an operator greps the Logfire export with afterwards
 * (`docs/ops/observability-export.md`).
 *
 * Why a canary: staging exports its Workers Observability traces and logs to
 * Logfire, and an export pipeline is a new way for request-bound values — the
 * email in a query string, a BYOK key, a caller's base URL, a Turnstile token —
 * to leave the site. Every exporting deploy therefore sends single-use markers
 * through the edge; the operator later greps the export for them. The control
 * marker (`animichi-canary-<id>`, also the probes' User-Agent) MUST arrive,
 * because its absence means the export is down. None of the four marker values
 * may arrive, because a hit means the export leaks request-bound values.
 *
 * The markers are canary values, not credentials, and still never appear in the
 * document: the artifact of a public repository is itself public. The document
 * carries only what the grep needs — the id, the control marker, and each
 * probe's route and answer — and `assertSafeCanaryDocument` refuses to return
 * one that carries anything else.
 */
import { randomBytes } from 'node:crypto';
import { credentialFindings, credentialValues } from './evidence.mjs';

/** One probe's whole budget. A canary that hangs must not hang the deploy. */
export const CANARY_TIMEOUT_MS = 15_000;

/** The host a request would reach, as `URL.hostname` renders it. */
function hostOf(url) {
  return new URL(url).hostname;
}

// MIRROR of `isLoopbackHostname` in packages/contract/src/access-service-token.ts,
// exactly as `record-evidence.mjs` mirrors it. The canary holds a real Access
// service token from the staging job's environment, and there is no switch that
// skips this check: a test that needs a fake origin injects `fetchImpl` and no
// request is ever sent, while the real entry refuses the loopback host itself.
function isLoopbackHostname(hostname) {
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) return true;
  if (hostname === '[::1]' || hostname === '::1' || hostname === '[::]' || hostname === '::' || hostname === '0.0.0.0') return true;
  return hostname.startsWith('127.') && /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
}

/** Both halves of the Access service token, or a refusal by name. The canary
 * probes staging, which sits behind Cloudflare Access, so — unlike the evidence
 * recorder, which merely records `unobserved` — a missing half is an error. */
function accessHeaders(origin, env) {
  const id = env.CF_ACCESS_CLIENT_ID ?? '';
  const secret = env.CF_ACCESS_CLIENT_SECRET ?? '';
  if (id === '' || secret === '') throw new Error('the canary probes staging, which sits behind Cloudflare Access: CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET must both be declared');
  if (isLoopbackHostname(hostOf(origin))) throw new Error(`CF_ACCESS_CLIENT_ID is declared while probing ${origin}: staging's Access service token is never sent to a loopback origin`);
  return { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret };
}

/** `<run>-<attempt>-<hex>`, or `manual-0-<hex>` outside a workflow run: the id
 * an operator greps the export with, unique per run and per retry. */
export function makeCanaryId(env, randomHex) {
  const run = env.GITHUB_RUN_ID ?? '';
  const attempt = env.GITHUB_RUN_ATTEMPT ?? '';
  if (run === '' || attempt === '') return `manual-0-${randomHex}`;
  return `${run}-${attempt}-${randomHex}`;
}

function defaultRandomHex() {
  return randomBytes(4).toString('hex');
}

/** The markers the probes carry. `agent` doubles as the control marker and is
 * the ONE value meant to reach the export; the other four must never. */
function markerValues(canaryId) {
  const host = `canary-${canaryId}.invalid`;
  return {
    canaryId,
    host,
    agent: `animichi-canary-${canaryId}`,
    email: `canary-${canaryId}@example.com`,
    turnstile: `turnstile-canary-${canaryId}`,
    byokKey: `sk-canary-${canaryId}`,
    byokUrl: `https://${host}/v1`,
  };
}

/** The four values a document may never carry, by inclusion. */
function sensitiveValues(markers) {
  return [markers.email, markers.turnstile, markers.byokKey, markers.host];
}

/** Probe 1: the query-string and Turnstile markers through `/healthz`, the one
 * public route that answers 200 with the markers attached. */
function healthzProbe(markers, access) {
  return {
    name: 'healthz-query-turnstile',
    method: 'GET',
    path: '/healthz',
    url: (origin) => `${origin}/healthz?email=${markers.email}`,
    headers: { 'User-Agent': markers.agent, 'cf-turnstile-response': markers.turnstile, ...access },
    expected_statuses: [200],
    marker_kinds: ['query:email', 'header:cf-turnstile-response'],
  };
}

/** Probe 2: the BYOK markers through a chat turn the fake key must refuse. No
 * `cf-turnstile-response` header: `workers/api/src/protect/turnstile.ts` would
 * spend it at `siteverify`, and the canary makes no external request. */
function chatProbe(markers, access) {
  return {
    name: 'chat-byok-refusal',
    method: 'POST',
    path: '/v1/chat',
    url: (origin) => `${origin}/v1/chat`,
    headers: { 'content-type': 'application/json', 'User-Agent': markers.agent, 'x-byok-key': markers.byokKey, 'x-byok-base-url': markers.byokUrl, ...access },
    body: '{"message":"canary"}',
    expected_statuses: [401, 403],
    marker_kinds: ['header:x-byok-key', 'header:x-byok-base-url'],
  };
}

export function canaryProbes(markers, access) {
  return [healthzProbe(markers, access), chatProbe(markers, access)];
}

/** The fetch options both probes share: a redirect is Access's login page, and
 * a hung origin gives up after `CANARY_TIMEOUT_MS`. */
function request(probe) {
  return { method: probe.method, headers: probe.headers, body: probe.body, redirect: 'manual', signal: AbortSignal.timeout(CANARY_TIMEOUT_MS) };
}

/** The canary is a deploy gate, not a transcript: a probe that answered off
 * its expected statuses fails the step, and nothing is written. */
function assertExpectedStatus(probe, status) {
  if (probe.expected_statuses.includes(status)) return;
  throw new Error(`probe ${probe.name} answered ${status}, expected one of [${probe.expected_statuses.join(', ')}]`);
}

/** One probe's answer, timed by the injected clock. `path` is the route only —
 * the query string carries the email marker and is never recorded. */
async function observe(probe, origin, fetchImpl, now) {
  const started = now();
  const response = await fetchImpl(probe.url(origin), request(probe));
  const recorded = { name: probe.name, method: probe.method, path: probe.path, expected_statuses: probe.expected_statuses, status: response.status, cf_ray: response.headers.get('cf-ray') ?? null, duration_ms: now() - started, marker_kinds: probe.marker_kinds };
  assertExpectedStatus(probe, response.status);
  return recorded;
}

/** The document: what the grep needs and nothing else. */
function canaryDocument(canaryId, probes, observedAt) {
  return {
    format: 1,
    environment: 'staging',
    canary_id: canaryId,
    control_marker: `animichi-canary-${canaryId}`,
    observed_at: new Date(observedAt).toISOString(),
    probes,
  };
}

/** The last door before any write: the credential rules (`evidence.mjs`), then
 * the probes' own marker values. A hit is reported by count and — for a
 * credential — by path and rule, never by value. */
export function assertSafeCanaryDocument(document, env, forbiddenValues) {
  const findings = credentialFindings(document, credentialValues(env), { root: 'observability-canary' });
  if (findings.length > 0) throw new Error(`the canary document carries ${findings.length} credential-shaped value(s): ${findings.map((finding) => `${finding.path} carries ${finding.rule}`).join('; ')}; nothing was written`);
  const leaked = forbiddenValues.filter((value) => JSON.stringify(document).includes(value));
  if (leaked.length > 0) throw new Error(`the canary document carries ${leaked.length} of the probes' own marker value(s); nothing was written`);
}

/** What the lane's log may say about a finished canary: the two identifiers to
 * grep the export with and each probe's answer — never a header, never a
 * marker. The summary is built from the guarded document, so it cannot carry
 * what the document was refused for. */
export function canarySummary(document) {
  const probes = document.probes.map((probe) => `${probe.name} ${probe.status} cf_ray ${probe.cf_ray ?? 'none'}`);
  return [`canary_id ${document.canary_id}`, `control_marker ${document.control_marker}`, ...probes];
}

/** One canary run: both probes against the staging edge, then one document
 * that has passed the guard. `fetchImpl`, `now` and `randomHex` are injectable
 * so a test can drive the whole run without a socket; no injection can skip
 * the loopback or credential refusals, which run before any fetch. */
export async function runObservabilityCanary({ origin, env, fetchImpl = fetch, now = Date.now, randomHex = defaultRandomHex }) {
  const access = accessHeaders(origin, env);
  const markers = markerValues(makeCanaryId(env, randomHex()));
  const probes = [];
  for (const probe of canaryProbes(markers, access)) probes.push(await observe(probe, origin, fetchImpl, now));
  const document = canaryDocument(markers.canaryId, probes, now());
  assertSafeCanaryDocument(document, env, sensitiveValues(markers));
  return document;
}
