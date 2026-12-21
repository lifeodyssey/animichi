import test from "node:test";
import assert from "node:assert/strict";
import { createWorkerApp } from "../src/app.ts";
import { gatewayEnv } from "./doubles/entry-env.ts";
import { buildScreenshotRecognitionPart } from "../src/v2/screenshot.ts";

const POINT = { id: "a", name: "Point A", bangumi_id: "b-1", screenshot_url: "a.jpg", latitude: 35, longitude: 135 };
const CTX = { waitUntil: (promise: Promise<unknown>) => { void promise; }, passThroughOnException: () => undefined } as unknown as ExecutionContext;
const IMAGES = [{ mediaType: "image/png", byteLength: 4, dataBase64: "c2hvdA==" }];

function jsonInit(body: unknown): RequestInit {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

void test("screenshot recognition route invokes an injected recognizer with the image payload", async () => {
  const seen: unknown[] = [];
  const app = createWorkerApp({
    v2Screenshots: {
      recognize: (images) => {
        seen.push(images);
        return [{ point: POINT, confidence: 0.9 }];
      },
    },
  });
  const response = await app.request(
    "https://api.test/v1/v2/screenshots/recognize",
    jsonInit({ screenshots: IMAGES }),
    gatewayEnv(),
    CTX,
  );
  assert.equal(response.status, 200);
  const body = await response.json<{ candidates: { point: { id: string } }[]; clarification?: string }>();
  assert.equal(body.candidates[0]?.point.id, "a");
  assert.equal(body.clarification, undefined);
  assert.deepEqual(seen[0], IMAGES);
});

void test("screenshot recognition route answers honest zero-candidate clarification when no recognizer is bound", async () => {
  const app = createWorkerApp({});
  const response = await app.request(
    "https://api.test/v1/v2/screenshots/recognize",
    jsonInit({ screenshots: IMAGES }),
    gatewayEnv(),
    CTX,
  );
  assert.equal(response.status, 200);
  const body = await response.json<{ candidates: unknown[]; clarification?: string }>();
  assert.deepEqual(body.candidates, []);
  assert.equal(body.clarification, buildScreenshotRecognitionPart(1, []).clarification);
});
