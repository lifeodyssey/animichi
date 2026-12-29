/**
 * The aborted-pull classification contract: a pull interrupted mid-flight —
 * before the headers, mid-body, or during the stream teardown — is the one
 * network outcome (`relayed: false, status: 0, refused: false, expected:
 * false`), never the half-read answer it was shaping up to be. The positive
 * controls pin the unchanged truth of every COMPLETED answer.
 */
import { afterEach, expect, it, vi } from "vitest";
import { serveImage } from "../src/media/img";
import { abortTimeoutsOnFakeClock } from "./fakes/abort-timeout";
import { stubOrigin } from "./media-doubles";
import { relay } from "./media-fixtures";
import { harness, origins, reads, refusal, REFUSED } from "./media-origin-fixture";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
/** A 503 ceiling refusal whose body the pool never finishes writing. */
function hangingCeilingResponse(): Promise<Response> {
  const headers = new Headers({ ...REFUSED, "x-egress-refusal": "ceiling" });
  const body = new ReadableStream<Uint8Array>({ start: () => undefined });
  return Promise.resolve(new Response(body, { status: 503, headers }));
}

it("a ceiling stream aborted mid-body is the network outcome, never a refusal", async () => {
  const caller = new AbortController();
  // The stream aborts the caller the moment the refusal body is actually
  // being read — the one deterministic mid-body point, no clock involved.
  // The pull hook aborts the caller and closes the stream empty in one
  // step: the body read unsticks deterministically, with the signal already
  // aborted at the first check after it — the mid-body interruption point.
  const body = new ReadableStream<Uint8Array>({
    pull: (ctrl) => { caller.abort(); ctrl.close(); },
  }, { highWaterMark: 0 });
  const headers = new Headers({ ...REFUSED, "x-egress-refusal": "ceiling" });
  const h = harness(() => Promise.resolve(new Response(body, { status: 503, headers })));
  await expect(serveImage({ ...h.deps, signal: caller.signal }, "p", "h160"))
    .rejects.toMatchObject({ name: "AbortError" });
  expect(origins(h.lines)).toEqual([expect.objectContaining({
    relayed: false, status: 0, refused: false, expected: false,
  })]);
  expect(reads(h.lines)).toEqual([expect.objectContaining({ refused: false })]);
});

it("a ceiling stream left hanging is the network outcome once the deadline passes", async () => {
  vi.useFakeTimers();
  abortTimeoutsOnFakeClock();
  const h = harness(hangingCeilingResponse);
  const serving = serveImage(h.deps, "p", "h160");
  await vi.advanceTimersByTimeAsync(12_000);
  await serving;
  expect(origins(h.lines)).toEqual([expect.objectContaining({
    relayed: false, status: 0, refused: false, expected: false,
  })]);
  expect(reads(h.lines)).toEqual([expect.objectContaining({ refused: false })]);
});

it("a relayed 429 aborted during its stream teardown is the network outcome, never upstream traffic", async () => {
  const caller = new AbortController();
  // The cancel the classification performs on a non-200 relayed body is the
  // deterministic teardown point (workerd's stream cancel is a no-op for the
  // underlying source hooks, so the hook is the method itself); aborting
  // there must not let the 429 count.
  const body = new ReadableStream<Uint8Array>();
  body.cancel = () => { caller.abort(); return Promise.resolve(); };
  const headers = new Headers(relay);
  const h = harness(() => Promise.resolve(new Response(body, { status: 429, headers })));
  // The serve still rethrows the caller's own abort after reporting, exactly
  // as every caller-interrupted attempt always has.
  await expect(serveImage({ ...h.deps, signal: caller.signal }, "p", "h160"))
    .rejects.toMatchObject({ name: "AbortError" });
  expect(origins(h.lines)).toEqual([expect.objectContaining({
    relayed: false, status: 0, refused: false, expected: false,
  })]);
  expect(reads(h.lines)).toEqual([expect.objectContaining({ refused: false })]);
});

it("a completed ceiling refusal still classifies exactly as before — the positive control", async () => {
  const h = harness(refusal(503, "ceiling", "unavailable"));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({
    relayed: false, status: 503, refused: true, expected: true,
  })]);
});

it("a completed relayed 429 still counts as upstream denial — the positive control", async () => {
  const h = harness(stubOrigin(429, "text/html", new TextEncoder().encode("denied").slice()));
  await serveImage(h.deps, "p", "h160");
  expect(origins(h.lines)).toEqual([expect.objectContaining({
    relayed: true, status: 429, refused: true, expected: false,
  })]);
});
