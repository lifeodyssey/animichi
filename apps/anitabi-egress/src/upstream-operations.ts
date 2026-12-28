/** Build destinations exclusively from the pinned API surface and validated path components. */
import capture from "../anitabi-api-surface.json";

/** One permitted operation, as the capture spells it. */
export interface OperationSpec {
  readonly name: string;
  /** The route this service serves, `{bangumiId}` standing for the id. */
  readonly egressPathTemplate: string;
  /** The upstream path that operation maps onto, same placeholder. */
  readonly upstreamPathTemplate: string;
  /** The operation's permitted query parameters, and nothing else. */
  readonly query: readonly { readonly name: string; readonly value: string }[];
}

/** The permitted surface of the upstream's API document, as data. */
export interface AnitabiApiSurface {
  readonly document: string;
  readonly capturedFrom: string;
  readonly apiOrigin: string;
  readonly imageOrigin: string;
  readonly forbiddenMainOrigin: string;
  readonly bangumiBasePath: string;
  readonly userAgent: string;
  readonly agreedUpstreamRequestsPerHour: number;
  readonly limits: { readonly dataPerHour: number; readonly thumbPerHour: number; readonly worksPerUtcDay: number };
  readonly imageOperation: { readonly name: string; readonly egressPathTemplate: string };
  readonly imagePlans: {
    readonly queryParameter: string;
    readonly values: readonly string[];
    readonly fullResolution: string;
  };
  readonly operations: readonly OperationSpec[];
}

const surface: AnitabiApiSurface = capture;

/** The permitted surface itself, for the tests and the operating docs. */
export const ANITABI_API_SURFACE = surface;

/** The data API origin. Never configurable, never derived from input. */
export const ANITABI_UPSTREAM_ORIGIN = surface.apiOrigin;

/** The anitabi bangumi-API base both operations sit under. */
export const ANITABI_UPSTREAM_BASE = `${surface.apiOrigin}${surface.bangumiBasePath}`;

/** The identity every upstream request carries, per #1791. */
export const UPSTREAM_USER_AGENT = surface.userAgent;

export type EgressOperation =
  | { readonly spec: OperationSpec; readonly charge: { readonly kind: "data"; readonly bangumiId: string } }
  | {
      readonly spec: AnitabiApiSurface["imageOperation"];
      readonly charge: { readonly kind: "thumb" };
      readonly asset: string;
      readonly plan: string;
    };

const imageRoute = literal(surface.imageOperation.egressPathTemplate)
  .replace(literal("{plan}"), "([^/]+)")
  .replace(literal("{asset}"), "([A-Za-z0-9_-]+)");
const IMAGE_PATTERN = new RegExp(`^${imageRoute}$`);
const SAFE_SEGMENT = /^[A-Za-z0-9._~-]+$/;

const ROUTES = surface.operations.map((spec) => ({
  spec,
  pattern: routePattern(spec.egressPathTemplate),
}));

/** Resolve a request path to one of the permitted operations, or null. Total: any other input resolves to null. */
export function resolveOperation(pathname: string): EgressOperation | null {
  for (const route of ROUTES) {
    const bangumiId = route.pattern.exec(pathname)?.[1];
    if (bangumiId !== undefined) return { spec: route.spec, charge: { kind: "data", bangumiId } };
  }
  return thumbnail(pathname);
}

function thumbnail(pathname: string): EgressOperation | null {
  const [, plan, token] = IMAGE_PATTERN.exec(pathname) ?? [];
  if (!token || !plan || !surface.imagePlans.values.includes(plan)) return null;
  const asset = Buffer.from(token, "base64url").toString("utf8");
  if (Buffer.from(asset).toString("base64url") !== token || !safeAsset(asset)) return null;
  return { spec: surface.imageOperation, charge: { kind: "thumb" }, asset, plan };
}

// Unreserved characters rule out nested escapes, authority, query and fragment
// syntax without assuming a screenshot suffix.
function safeAsset(asset: string): boolean {
  return asset.startsWith("/") && asset.slice(1).split("/").every(
    (part) => part !== "." && part !== ".." && SAFE_SEGMENT.test(part),
  );
}

/** Build the upstream URL for an operation. The only place a destination is ever written. */
export function upstreamUrlFor(operation: EgressOperation): string {
  if ("asset" in operation) {
    return `${surface.imageOrigin}${operation.asset}?${surface.imagePlans.queryParameter}=${operation.plan}`;
  }
  const path = operation.spec.upstreamPathTemplate.replace("{bangumiId}", operation.charge.bangumiId);
  return `${surface.apiOrigin}${path}${queryOf(operation.spec)}`;
}

/** `^/anitabi/points/([1-9]\d*)$` from `^/anitabi/points/{bangumiId}$`. */
function routePattern(template: string): RegExp {
  const [head = "", tail = ""] = template.split("{bangumiId}");
  return new RegExp(`^${literal(head)}([1-9]\\d*)${literal(tail)}$`);
}

/** The operation's permitted query parameters, in the capture's order; empty when it permits none. */
function queryOf(spec: OperationSpec): string {
  if (spec.query.length === 0) return "";
  return "?" + spec.query.map((pair) => `${pair.name}=${pair.value}`).join("&");
}

function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
