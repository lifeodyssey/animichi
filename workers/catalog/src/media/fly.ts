import { ANITABI_USER_AGENT } from "@animichi/contract/anitabi-display";
import { REFUSAL_REASON, REFUSED, RELAYED, RESPONSE_MARKER, signedHeaders } from "../ingest/anitabi-egress";
import { deadline, type Target } from "./r2";
import { boundedBytes, cancelBody, receive, thumbnail } from "./thumbnail";
import type { Photo } from "./image-response";

type Answer = Pick<Response, "status" | "headers"> & { body: ReadableStream<Uint8Array> | null };
export type ImageFetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: "manual" },
) => Promise<Answer>;

const MAX_REFUSAL_BYTES = 1024;
type Pull = Photo | "gone" | "ceiling" | null;

export async function pull(
  fetchImpl: ImageFetchLike, key: string, target: Target & { url: string }, caller?: AbortSignal,
): Promise<Pull> {
  const signal = deadline(caller);
  const signature = await signedHeaders(key, new URL(target.url).pathname, Date.now());
  signal.throwIfAborted();
  const headers = { ...signature, "User-Agent": ANITABI_USER_AGENT };
  const response = await receive(fetchImpl(target.url, { headers, redirect: "manual", signal }), signal);
  const result = await classify(response, target, signal);
  signal.throwIfAborted();
  return result;
}

async function classify(res: Answer, target: Target, signal: AbortSignal): Promise<Pull> {
  const marker = res.headers.get(RESPONSE_MARKER);
  if (marker === REFUSED && res.status === 503 && res.headers.get(REFUSAL_REASON) === "ceiling") {
    return exhausted(res, signal);
  }
  if (marker === RELAYED && res.status === 200) return readRelay(res, target, signal);
  await cancelBody(res.body);
  if (marker === RELAYED && (res.status === 404 || res.status === 410)) return "gone";
  return null;
}

async function exhausted(res: Answer, signal: AbortSignal): Promise<Pull> {
  if (!res.body) return null;
  const body = await boundedBytes(res.body, MAX_REFUSAL_BYTES, signal);
  const refusal: unknown = JSON.parse(new TextDecoder().decode(body));
  return refusal && typeof refusal === "object" && "detail" in refusal && refusal.detail === "unavailable"
    ? "ceiling" : null;
}

async function readRelay(res: Answer, target: Target, signal: AbortSignal): Promise<Photo | null> {
  const type = res.headers.get("content-type");
  const raw = res.headers.get("content-length");
  const length = raw === null ? null : Number(raw);
  const photo = await thumbnail({ body: res.body, type, length }, target.plan, signal);
  if (!photo) console.warn(JSON.stringify({
    event: "media_origin_photo_refused", point_id: target.pointId, status: res.status, content_type: type,
  }));
  return photo;
}
