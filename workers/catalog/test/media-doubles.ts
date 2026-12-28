import type { ImageFetchLike } from "../src/media/img";
import { catalogClient, type CatalogPrisma } from "../src/db/prisma";
import { unanswered } from "./fakes/unanswered-request";
import { photos, relay } from "./media-fixtures";

interface StoredObject {
  body: ArrayBuffer;
  contentType?: string;
  etag?: string;
  customMetadata?: Record<string, string>;
}

function accepts(condition: R2Conditional | undefined, present: string | undefined) {
  if (condition?.etagDoesNotMatch === "*") return present === undefined;
  return condition?.etagMatches === undefined || condition.etagMatches === present;
}

export function makeImageBucketStub() {
  const store = new Map<string, StoredObject>();
  const head = (key: string) => {
    const hit = store.get(key);
    return hit && { ...hit, key, etag: hit.etag ?? "seed", size: hit.body.byteLength,
      httpMetadata: { contentType: hit.contentType } };
  };
  const bucket = {
    head: (key: string) => Promise.resolve(head(key) ?? null),
    get: (key: string) => {
      const hit = head(key);
      return Promise.resolve(hit ? { ...hit, body: new Response(hit.body).body } : null);
    },
    put: (key: string, data: ArrayBuffer | string, options?: R2PutOptions) => {
      const current = head(key);
      const condition = options?.onlyIf as R2Conditional | undefined;
      if (!accepts(condition, current?.etag)) return Promise.resolve(null);
      const body = typeof data === "string" ? new TextEncoder().encode(data).slice().buffer : data;
      const contentType = (options?.httpMetadata as R2HTTPMetadata | undefined)?.contentType;
      store.set(key, { body, contentType, etag: crypto.randomUUID(), customMetadata: options?.customMetadata });
      return Promise.resolve(head(key));
    },
  };
  const images = () => [...store.keys()].filter((key) => key.startsWith("v2/"));
  return { bucket: bucket as unknown as R2Bucket, store, images };
}

/** What a counting fetch records about the requests it answered: URL, user agent and redirect mode. */
export interface CountingImageFetch {
  fetchImpl: ImageFetchLike;
  calls: () => number;
  urls: string[];
  agents: (string | undefined)[];
  redirects: (string | undefined)[];
}

/** A fetch that always answers `status` with `bytes`, counting every call. */
export function makeCountingImageFetch(status: number, bytes: Uint8Array): CountingImageFetch {
  let count = 0;
  const urls: string[] = [];
  const agents: (string | undefined)[] = [];
  const redirects: (string | undefined)[] = [];
  const fetchImpl: ImageFetchLike = (input, init) => {
    count += 1;
    urls.push(input);
    agents.push(init?.headers?.["User-Agent"]);
    redirects.push(init?.redirect);
    return Promise.resolve(imageFetchResponse(status, bytes));
  };
  return { fetchImpl, calls: () => count, urls, agents, redirects };
}

function imageFetchResponse(status: number, bytes: Uint8Array) {
  return new Response(new Uint8Array(bytes), { status, headers: relay });
}

/** An origin that cannot be reached: its fetch, and the URL of every pull that tried it. */
interface FailingImageFetch {
  fetchImpl: ImageFetchLike;
  urls: string[];
}

/** An origin that cannot be reached: every pull rejects with `failure`, as `fetch` does on a transport error. */
export function makeFailingImageFetch(failure: Error): FailingImageFetch {
  const urls: string[] = [];
  const fetchImpl: ImageFetchLike = (input) => {
    urls.push(input);
    return Promise.reject(failure);
  };
  return { fetchImpl, urls };
}

/** An origin a test holds open: its fetch, the signal of the pull that reached it, and every pull's URL. */
export interface HeldImageFetch {
  fetchImpl: ImageFetchLike;
  reached: Promise<AbortSignal>;
  urls: string[];
}

/** An origin that never answers: each pull hands over its signal and rejects only when that signal aborts. */
export function makeUnansweredImageFetch(): HeldImageFetch {
  return heldOrigin((signal) => unanswered(signal));
}

/** An origin that answers 200 and never finishes the body: the read rejects only when the pull's signal aborts. */
export function makeStalledBodyImageFetch(): HeldImageFetch {
  return heldOrigin(() => Promise.resolve(new Response(new ReadableStream(), { headers: relay })));
}

/** A fetch that hands each pull's signal over through `reached`, then answers the pull with `answer`. */
function heldOrigin(answer: (signal: AbortSignal) => ReturnType<ImageFetchLike>): HeldImageFetch {
  let arrived: (signal: AbortSignal) => void = () => undefined;
  const reached = new Promise<AbortSignal>((resolve) => { arrived = resolve; });
  const urls: string[] = [];
  const fetchImpl: ImageFetchLike = (input, init) => {
    urls.push(input);
    const signal = init?.signal ?? AbortSignal.abort(new Error("the origin pull carried no signal"));
    arrived(signal);
    return answer(signal);
  };
  return { fetchImpl, reached, urls };
}

const sql = catalogClient().sql;

export function makeMediaQuery(
  asset: { r2_key: string | null; tombstoned: boolean } | null,
  pointImage: string | null,
  work = "42",
): { query: CatalogPrisma; writes: number[] } {
  const writes: number[] = [];
  const executor = {
    query: (plan: { ast: { kind: string } }) => {
      if (plan.ast.kind !== "select") {
        writes.push(1);
        return Promise.resolve([]);
      }
      return Promise.resolve([{ ...asset, image: pointImage, bangumi_id: work }]);
    },
  };
  return { query: { builder: sql, executor } as unknown as CatalogPrisma, writes };
}

export function stubOrigin(
  status: number, contentType: string | null,
  body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer> = photos.png,
): ImageFetchLike {
  const headers = new Headers(relay);
  if (contentType === null) headers.delete("content-type");
  else headers.set("content-type", contentType);
  return () => Promise.resolve(new Response(body, { status, headers }));
}
