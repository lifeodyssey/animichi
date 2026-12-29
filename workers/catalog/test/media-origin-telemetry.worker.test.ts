/**
 * The `media_origin` structured observability contract: one single-line JSON
 * record per Fly egress pull attempt. `relayed` is the egress's own
 * relayed-upstream marker and nothing else — a local ceiling refusal never
 * counts as upstream traffic — and `expected` distinguishes the thumb pool's
 * own exhaustion from every unexpected refusal.
 */
import { afterEach, expect, it, vi } from "vitest";
import { serveImage } from "../src/media/img";
import { pull, type ImageFetchLike, type OriginOutcome } from "../src/media/fly";
import { abortTimeoutsOnFakeClock } from "./fakes/abort-timeout";
import { mediaTelemetry } from "../src/media/telemetry";
import { makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";
import { photos, relay, signingKey } from "./media-fixtures";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

interface Harness {
  deps: Parameters<typeof serveImage>[0];
  lines: string[];
  images: () => string[];
}

function harness(fetchImpl: ImageFetchLike): Harness {
  const lines: string[] = [];
  const telemetry = mediaTelemetry("production", (line) => { lines.push(line); }, { seen: false });
  const media = { ...makeMediaQuery(null, "/ok.jpg"), ...makeImageBucketStub() };
  return {
    lines,
    images: media.images,
    deps: { query: media.query, bucket: media.bucket, fetchImpl, signingKey, telemetry },
  };
}

interface MediaOrigin {
  event: string;
  env: string;
  plan: string;
  relayed: boolean;
  status: number;
  refused: boolean;
  expected: boolean;
}

function origins(lines: readonly string[]): MediaOrigin[] {
  return lines.map((line) => JSON.parse(line) as { event: string }).filter((r) => r.event === "media_origin") as MediaOrigin[];
}

const REFUSED = { "x-egress-response": "refused-here" };

function refusal(status: number, reason: string, detail?: string): ImageFetchLike {
  return () => {
    const headers = new Headers({ ...REFUSED, "x-egress-refusal": reason });
    const body = detail === undefined ? "{}" : JSON.stringify({ refusedBy: "anitabi-egress", reason, detail });
    return Promise.resolve(new Response(body, { status, headers }));
  };
}

it("a relayed photo pull reports relayed without refusal", async () => {
  const h = harness(stubOrigin(200, "image/png"));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([{
    event: "media_origin", env: "production", plan: "h160",
    relayed: true, status: 200, refused: false, expected: false,
  }]);
});

it("the thumb pool's ceiling refusal is expected and never relayed", async () => {
  const h = harness(refusal(503, "ceiling", "unavailable"));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({
    relayed: false, status: 503, refused: true, expected: true,
  })]);
  expect(h.images()).toEqual([]);
});

it.each([
  ["a ceiling refusal without the pool detail", refusal(429, "ceiling")],
  ["a ceiling refusal with a malformed body", () => {
    const headers = new Headers({ ...REFUSED, "x-egress-refusal": "ceiling" });
    return Promise.resolve(new Response("not json", { status: 503, headers }));
  }],
  ["an auth refusal", refusal(401, "auth")],
  ["an upstream-timeout refusal", refusal(504, "upstream-timeout")],
] as const)("%s is an unexpected refusal", async (_name, fetchImpl) => {
  const h = harness(fetchImpl);
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({ relayed: false, refused: true, expected: false })]);
});

it.each([403, 429])("a relayed %i is an unexpected refusal upstream", async (status) => {
  const h = harness(stubOrigin(status, "text/html", new TextEncoder().encode("denied").slice()));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({
    relayed: true, status, refused: true, expected: false,
  })]);
});

it.each([404, 410])("a relayed %i is the expected gone answer, not an unexpected refusal", async (status) => {
  const h = harness(stubOrigin(status, "text/html", new TextEncoder().encode("gone").slice()));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({
    relayed: true, status, refused: true, expected: true,
  })]);
});

it("an unmarked answer is never relayed and never a refusal", async () => {
  const h = harness(() => Promise.resolve(new Response(photos.png, { status: 200, headers: { "content-type": "image/png" } })));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({ relayed: false, status: 200, refused: false, expected: false })]);
  expect(h.images()).toEqual([]);
});

it("a network failure reports status 0 without relay or refusal", async () => {
  const h = harness(() => Promise.reject(new TypeError("connection reset")));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({ relayed: false, status: 0, refused: false, expected: false })]);
});

it("relayed bytes the verification rejects are relayed without refusal", async () => {
  const headers = new Headers(relay);
  headers.set("content-length", String(photos.png.length + 1));
  const h = harness(() => Promise.resolve(new Response(photos.png.slice(), { status: 200, headers })));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({ relayed: true, status: 200, refused: false, expected: false })]);
});

it("a relayed redirect is relayed without refusal", async () => {
  const h = harness(stubOrigin(302, null));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({ relayed: true, status: 302, refused: false })]);
});


/** A pull target at the pull level; the url is the only field the signing and the request read. */
const PULL_TARGET = { pointId: "p", plan: "h160" as const, key: "v2/p/h160/abc", negativeKey: "gone/v2/p/abc" };

/** An origin that never answers: the attempt ends only when a signal stops it. */
function silentOrigin(): ImageFetchLike {
  return () => new Promise<never>(() => undefined);
}

it("a caller-aborted pull attempt is reported once, with status 0 and no relay", async () => {
  const observed: OriginOutcome[] = [];
  const caller = new AbortController();
  // The origin aborts the caller the moment the pull actually starts it — the
  // one deterministic point where the request is in flight — then never
  // answers: the attempt ends only through the abort.
  const hanging = (): ReturnType<ImageFetchLike> => {
    // A microtask, not synchronously: the pull's `receive` attaches its abort
    // listener in the same synchronous turn that starts the fetch, so the
    // abort must fire one turn later to land on the listening attempt.
    queueMicrotask(() => { caller.abort(); });
    return new Promise<never>(() => undefined);
  };
  const attempt = pull(hanging, "signing-key-material",
    { ...PULL_TARGET, url: "https://animichi-anitabi-egress.fly.dev/x" }, caller.signal,
    (outcome) => { observed.push(outcome); });
  await expect(attempt).rejects.toThrow();
  expect(observed).toEqual([expect.objectContaining({ kind: "network", relayed: false, status: 0 })]);
});

it("a timed-out pull attempt is reported once, with status 0 and no relay", async () => {
  vi.useFakeTimers();
  abortTimeoutsOnFakeClock();
  const observed: OriginOutcome[] = [];
  const attempt = pull(silentOrigin(), "signing-key-material",
    { ...PULL_TARGET, url: "https://animichi-anitabi-egress.fly.dev/x" }, undefined,
    (outcome) => { observed.push(outcome); });
  const rejected = expect(attempt).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(12_000);
  await rejected;
  expect(observed).toEqual([expect.objectContaining({ kind: "network", relayed: false, status: 0 })]);
});
