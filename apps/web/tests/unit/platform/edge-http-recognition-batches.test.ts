import { describe, expect, it } from "vitest";
import { MAX_RECOGNIZE_REQUEST_BYTES, createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { POINT_A, POINT_B } from "./fixtures";

const THREE_MIB = 3 * 1024 * 1024;

function bigBlob(fill: number): Blob {
  const bytes = new Uint8Array(THREE_MIB);
  bytes.fill(fill);
  return new Blob([bytes], { type: "image/png" });
}

interface BatchShot {
  readonly byteLength: number;
  readonly dataBase64: string;
}

interface RecordedBatch {
  readonly shots: readonly BatchShot[];
  readonly encodedBytes: number;
}

describe("edge-http screenshot recognition request batching", () => {
  it("splits two 3 MiB screenshots into two ordered batches under the edge byte budget", async () => {
    const batches: RecordedBatch[] = [];
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = new Request(input, init);
      expect(request.url).toContain("/v1/v2/screenshots/recognize");
      const body = await request.json() as { screenshots: readonly BatchShot[] };
      batches.push({
        shots: body.screenshots,
        encodedBytes: new TextEncoder().encode(JSON.stringify({ screenshots: body.screenshots })).byteLength,
      });
      const point = batches.length === 1 ? POINT_A : POINT_B;
      return Response.json({ candidates: [{ point, confidence: 0.9 }] });
    };
    const gateway = createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl, guestToken: "batch-token" });
    const result = await gateway.recognizeScreenshots([bigBlob(1), bigBlob(2)]);
    expect(batches).toHaveLength(2);
    expect(batches.map((batch) => batch.shots.length)).toEqual([1, 1]);
    expect(batches[0]?.shots[0]?.byteLength).toBe(THREE_MIB);
    expect(batches[1]?.shots[0]?.byteLength).toBe(THREE_MIB);
    expect(batches[0]?.shots[0]?.dataBase64.slice(0, 16)).not.toBe(batches[1]?.shots[0]?.dataBase64.slice(0, 16));
    expect(batches.every((batch) => batch.encodedBytes <= MAX_RECOGNIZE_REQUEST_BYTES)).toBe(true);
    expect(result.candidates.map((candidate) => candidate.point.id)).toEqual(["a", "b"]);
    expect(result.clarification).toBeUndefined();
  });
});
