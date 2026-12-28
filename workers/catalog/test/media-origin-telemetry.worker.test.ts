/**
 * The `media_origin` structured observability contract: one single-line JSON
 * record per Fly egress pull attempt. `relayed` is the egress's own
 * relayed-upstream marker and nothing else — a local ceiling refusal never
 * counts as upstream traffic — and `expected` distinguishes the thumb pool's
 * own exhaustion from every unexpected refusal.
 */
import { expect, it } from "vitest";
import { serveImage } from "../src/media/img";
import type { ImageFetchLike } from "../src/media/fly";
import { mediaTelemetry } from "../src/media/telemetry";
import { makeImageBucketStub, makeMediaQuery, stubOrigin } from "./media-doubles";
import { photos, relay, signingKey } from "./media-fixtures";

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
