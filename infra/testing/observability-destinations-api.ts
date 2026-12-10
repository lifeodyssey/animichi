/** A stand-in for Cloudflare's Workers Observability destinations endpoint.
 *
 * Installed as the global `fetch` before the code under test can send a
 * request, it answers only that endpoint and refuses every other URL, so a
 * missing stub fails the test instead of reaching the network. It records each
 * request so a test can assert what was sent, and in what order.
 */

export const ACCOUNT_FIXTURE = "account-fixture";
export const DESTINATIONS_URL =
  `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_FIXTURE}/workers/observability/destinations`;

/** A destination that already exists in the account. */
export interface ExistingDestination {
  name: string;
  slug: string;
  dataset: string;
}

/** An answer the endpoint refuses `method` with: `success: false` and these
 * messages, whatever the status — Cloudflare's envelope can refuse under a 200. */
export interface Refusal {
  method: string;
  status: number;
  messages: string[];
}

export interface RecordedRequest {
  method: string;
  url: URL;
  authorization: string | null;
  body: unknown;
}

function envelope(status: number, result: unknown, refusedWith?: string[]): Response {
  const errors = (refusedWith ?? []).map((message) => ({ message }));
  const body = { success: refusedWith === undefined, errors, messages: [], result };
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function listed(destination: ExistingDestination): Record<string, unknown> {
  return {
    name: destination.name,
    slug: destination.slug,
    enabled: true,
    scripts: [],
    configuration: { type: "logpush", logpushDataset: destination.dataset, url: "https://receiver.invalid", headers: {} },
  };
}

export class FakeDestinationsApi {
  readonly requests: RecordedRequest[] = [];
  readonly #existing: ExistingDestination[];
  readonly #refusal: Refusal | undefined;

  constructor(existing: ExistingDestination[] = [], refusal?: Refusal) {
    this.#existing = existing;
    this.#refusal = refusal;
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    if (!url.href.startsWith(DESTINATIONS_URL)) throw new Error(`unstubbed request to ${url.href}`);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    this.requests.push({ method, url, authorization: new Headers(init?.headers).get("authorization"), body });
    return this.#answer(method, url, body);
  };

  /** A create answers with the slug `<name>-slug`; an update echoes the slug in its path. */
  #answer(method: string, url: URL, body: unknown): Response {
    if (this.#refusal?.method === method) return envelope(this.#refusal.status, null, this.#refusal.messages);
    if (method === "GET") return envelope(200, this.#page(url).map(listed));
    const created = (body as { name?: string } | undefined)?.name;
    if (method === "POST") return envelope(200, { name: created, slug: `${created}-slug` });
    return envelope(200, { slug: url.pathname.split("/").pop() });
  }

  #page(url: URL): ExistingDestination[] {
    const page = Number(url.searchParams.get("page"));
    const perPage = Number(url.searchParams.get("perPage"));
    return this.#existing.slice((page - 1) * perPage, page * perPage);
  }
}
