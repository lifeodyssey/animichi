/**
 * The shared fixture of the `media_origin` telemetry suites: the serving
 * harness, the line readers and the refusal answer shapes. Not a test file —
 * the suites import it.
 */
import type { serveImage } from "../src/media/img";
import type { ImageFetchLike } from "../src/media/fly";
import { mediaTelemetry } from "../src/media/telemetry";
import { makeImageBucketStub, makeMediaQuery } from "./media-doubles";
import { signingKey } from "./media-fixtures";

export interface Harness {
  deps: Parameters<typeof serveImage>[0];
  lines: string[];
  images: () => string[];
}

export function harness(fetchImpl: ImageFetchLike): Harness {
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

/** The `media_origin` records of one serving's emitted lines. */
export function origins(lines: readonly string[]): MediaOrigin[] {
  return lines.map((line) => JSON.parse(line) as { event: string }).filter((r) => r.event === "media_origin") as MediaOrigin[];
}

/** The `media_read` records of one serving's emitted lines. */
export function reads(lines: readonly string[]): Record<string, unknown>[] {
  return lines.map((line) => JSON.parse(line) as { event: string })
    .filter((record) => record.event === "media_read");
}

/** The egress's own refusal marker header pair. */
export const REFUSED = { "x-egress-response": "refused-here" };

/** An egress refusal answer of the given shape; detail present means the JSON body the ceiling carries. */
export function refusal(status: number, reason: string, detail?: string): ImageFetchLike {
  return () => {
    const headers = new Headers({ ...REFUSED, "x-egress-refusal": reason });
    const body = detail === undefined ? "{}" : JSON.stringify({ refusedBy: "anitabi-egress", reason, detail });
    return Promise.resolve(new Response(body, { status, headers }));
  };
}
