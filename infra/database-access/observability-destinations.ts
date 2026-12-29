// Workers Observability destinations, upserted through Cloudflare's REST API.
//
// Hand-written because the platform lacks it (ADR 0008, bucket C): no
// @pulumi/cloudflare release models these destinations (6.24.0 installed,
// 6.25.0 the latest on 2026-12-09), because the Terraform provider it bridges
// announced `cloudflare_workers_observability_destination` in 5.19.0 without
// implementing it (cloudflare/terraform-provider-cloudflare#7127, open).
// Replace this module with the provider's resource once @pulumi/cloudflare
// ships one.
//
// Endpoint reference:
// https://developers.cloudflare.com/api/resources/workers/subresources/observability/subresources/destinations/

const API_ROOT = "https://api.cloudflare.com/client/v4/accounts";
/** The largest page the list endpoint serves; it reports no total. */
const LIST_PAGE_SIZE = 50;
/** Far beyond this account's destinations: a list still full after this many
 * pages is not going to end. */
const LIST_MAX_PAGES = 20;
/** A create waits for Cloudflare's preflight export to the receiver. */
const REQUEST_TIMEOUT_MS = 60_000;

const PERMISSION_HINT =
  "CLOUDFLARE_API_TOKEN needs the Workers Observability Write permission (or Observability Write)";
const PREFLIGHT_HINT =
  "Cloudflare runs a preflight export to the receiver with the destination's headers before it saves one, "
  + "so a receiver that refuses the token or the URL fails here";

export type DestinationDataset = "opentelemetry-traces" | "opentelemetry-logs";

/** A destination as this program declares it. */
export interface DestinationSpec {
  name: string;
  dataset: DestinationDataset;
  url: string;
  headers: Record<string, string>;
}

export interface AccountAccess {
  accountId: string;
  apiToken: string;
}

/** The fields this module reads from a destination Cloudflare lists. */
interface Destination {
  name: string;
  slug: string;
  dataset: string;
}

interface ApiCall {
  method: "GET" | "POST" | "PATCH";
  path: string;
  action: string;
  body?: unknown;
  hint?: string;
}

/** `value[key]` when `value` is an object: response fields arrive untyped. */
function property(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function text(value: unknown, key: string): string {
  const field = property(value, key);
  if (typeof field !== "string") throw new Error(`Cloudflare answered without a destination ${key}`);
  return field;
}

function parseListed(result: unknown): Destination[] {
  if (!Array.isArray(result)) throw new Error("Cloudflare listed destinations without a result list");
  return result.map((entry) => ({
    name: text(entry, "name"),
    slug: text(entry, "slug"),
    dataset: text(property(entry, "configuration"), "logpushDataset"),
  }));
}

function errorMessages(body: unknown): string {
  const errors = property(body, "errors");
  const messages = (Array.isArray(errors) ? errors : []).map((error) => {
    const rawMessage = property(error, "message");
    const rawDetail = property(error, "detail");
    const message = typeof rawMessage === "string" ? rawMessage.trim() : "";
    const detail = typeof rawDetail === "string" ? rawDetail.trim() : "";
    return message && detail && message !== detail ? `${message}: ${detail}` : message || detail;
  });
  return messages.filter(Boolean).join("; ") || "no error message";
}

function createBody(spec: DestinationSpec): unknown {
  const configuration = { type: "logpush", logpushDataset: spec.dataset, url: spec.url, headers: spec.headers };
  return { name: spec.name, enabled: true, configuration };
}

/** The update endpoint takes no dataset. `replaceHeaders` makes the declared
 * headers the whole set, so a rotated token replaces the old one. */
function updateBody(spec: DestinationSpec): unknown {
  return { enabled: true, configuration: { type: "logpush", url: spec.url, headers: spec.headers, replaceHeaders: true } };
}

function datasetConflict(existing: Destination, spec: DestinationSpec): string {
  return `Destination ${spec.name} already exists with dataset ${existing.dataset}, and an update cannot `
    + `change a destination's dataset; it must be ${spec.dataset}. Delete or rename the existing one in Cloudflare.`;
}

/** One account's destinations endpoint. Response bodies are never printed:
 * they carry `configuration.headers`. Only error messages and details are
 * surfaced, with every credential replaced by `[redacted]`. */
class DestinationsEndpoint {
  readonly #url: string;
  readonly #apiToken: string;
  readonly #credentials: string[];

  constructor(access: AccountAccess, headerValues: string[]) {
    this.#url = `${API_ROOT}/${access.accountId}/workers/observability/destinations`;
    this.#apiToken = access.apiToken;
    this.#credentials = [access.apiToken, ...headerValues].filter((value) => value.length > 0);
  }

  async find(name: string): Promise<Destination | undefined> {
    for (let page = 1; page <= LIST_MAX_PAGES; page += 1) {
      const path = `?page=${page}&perPage=${LIST_PAGE_SIZE}`;
      const listed = parseListed(await this.#send({ method: "GET", path, action: "list destinations" }));
      const found = listed.find((destination) => destination.name === name);
      if (found !== undefined || listed.length < LIST_PAGE_SIZE) return found;
    }
    throw new Error(`Cloudflare listed more than ${LIST_MAX_PAGES} pages of destinations without ending`);
  }

  async create(spec: DestinationSpec): Promise<string> {
    const call: ApiCall = { method: "POST", path: "", action: `create destination ${spec.name}`, hint: PREFLIGHT_HINT };
    return text(await this.#send({ ...call, body: createBody(spec) }), "slug");
  }

  async update(slug: string, spec: DestinationSpec): Promise<string> {
    const call: ApiCall = { method: "PATCH", path: `/${slug}`, action: `update destination ${spec.name}` };
    return text(await this.#send({ ...call, body: updateBody(spec) }), "slug");
  }

  async #send(call: ApiCall): Promise<unknown> {
    const response = await fetch(`${this.#url}${call.path}`, {
      method: call.method,
      headers: { authorization: `Bearer ${this.#apiToken}`, "content-type": "application/json" },
      body: call.body === undefined ? undefined : JSON.stringify(call.body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body: unknown = await response.json().catch(() => undefined);
    if (response.ok && property(body, "success") === true) return property(body, "result");
    throw new Error(this.#refusal(call, response.status, body));
  }

  #refusal(call: ApiCall, status: number, body: unknown): string {
    const hint = status === 401 || status === 403 ? PERMISSION_HINT : call.hint;
    const reason = this.#credentials.reduce((said, credential) => said.split(credential).join("[redacted]"), errorMessages(body));
    return [`Cloudflare refused to ${call.action} (HTTP ${status})`, hint, `Cloudflare said: ${reason}`]
      .filter((part) => part !== undefined).join(". ");
  }
}

/** Create `spec`, or bring the destination already holding its name up to it;
 * resolves to the destination's slug. Listing first is what makes a second run
 * an update instead of a duplicate or a name conflict. */
export async function upsertDestination(access: AccountAccess, spec: DestinationSpec): Promise<string> {
  const endpoint = new DestinationsEndpoint(access, Object.values(spec.headers));
  const existing = await endpoint.find(spec.name);
  if (existing === undefined) return endpoint.create(spec);
  if (existing.dataset !== spec.dataset) throw new Error(datasetConflict(existing, spec));
  return endpoint.update(existing.slug, spec);
}
