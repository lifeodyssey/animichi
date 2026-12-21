import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { Miniflare } from "miniflare";
import { bundleLikeWrangler, deployedRuntime } from "../bundle-smoke/wrangler-bundle.ts";
import { placeholderRequestCf } from "../bundle-smoke/placeholder-request-cf.ts";
import { TEST_ANON_SECRET } from "../test/doubles/signed-anonymous-cookie.ts";
import { dsn } from "./postgres.ts";

/** One v2 contract-valid curated draft the scripted catalog plans: the shape
 *  `planViaCatalog` must answer `POST /catalog/v2/itinerary` with — the draft
 *  carries no `type` field because that endpoint returns the draft BODY the
 *  edge wraps into the stream part. */
const PLAN_POINT_A = { id: "native-uji-bridge", name: "宇治橋", bangumi_id: "2800", screenshot_url: "", latitude: 34.8899, longitude: 135.8083 };
const PLAN_POINT_B = { id: "native-uji-shrine", name: "宇治上神社", bangumi_id: "2800", screenshot_url: "", latitude: 34.8921, longitude: 135.8105 };
const PLAN_DURATION = { transitMinutes: 4, walkMinutes: 7, dwellMinutes: 25 };
export const NATIVE_CATALOG_DRAFT = {
  type: "itinerary_draft",
  draftId: "native-plan-draft",
  stops: [{ group: { groupId: "g1", anchorPointId: PLAN_POINT_A.id, points: [PLAN_POINT_A, PLAN_POINT_B], swapCandidates: [PLAN_POINT_B] }, duration: PLAN_DURATION }],
  duration: PLAN_DURATION,
  totalPointCount: 2,
};

/** The deployed entry point itself (`wrangler.toml` `main`): the gateway that
 *  verifies identity, guards the route and adopts the sessions. The doubled
 *  `default-host.worker.ts` next door injects an already-verified identity for
 *  the chat lanes; this harness doubles nothing, so the browser meets the real
 *  `POST /v1/sessions/adopt` — cookie resolution, JWT verification, rate
 *  guard, ownership `UPDATE` and marker insert included. */
const ENTRY = new URL("../src/entry.ts", import.meta.url).pathname;

/** Neon Auth is an external identity provider, scripted like the model and
 *  catalog boundaries around it. The JWKS it publishes is a real EdDSA
 *  document and the JWT it hands the app is signed by the same key, so the
 *  edge's verification is exercised rather than bypassed. */
const NEON_AUTH_ORIGIN = "https://neon-auth.host-integration";
const JWKS_URL = `${NEON_AUTH_ORIGIN}/neondb/auth/.well-known/jwks.json`;

export interface GatewayHarness {
  readonly worker: Miniflare;
  /** The origin the app's Neon Auth SDK talks to (scripted IdP). */
  readonly neonAuthOrigin: string;
  /** The verified subject the minted JWT carries. */
  readonly accountId: string;
  /** Every outbound fetch the gateway made, in order. */
  readonly egress: Request[];
  /** Every request the scripted CATALOG binding received, in order. */
  readonly catalogRequests: Request[];
  /** Every request the scripted USERS binding received, in order. */
  readonly usersRequests: Request[];
  /** Switch the scripted catalog's v2 planning between the valid draft and an outage. */
  readonly setCatalogHealthy: (healthy: boolean) => void;
}

export interface GatewayNetwork {
  /** Override the catalog answer; default plans the contract-valid draft. */
  readonly catalog?: (request: Request) => Response | Promise<Response>;
  /** Override the users answer; default persists saved routes in-memory. */
  readonly users?: (request: Request) => Response | Promise<Response>;
}

async function accountToken(accountId: string): Promise<{ jwk: JWK; token: string }> {
  const pair = await generateKeyPair("EdDSA", { extractable: true });
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "host-integration-account" };
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "EdDSA", kid: jwk.kid })
    .setIssuer(NEON_AUTH_ORIGIN).setAudience(NEON_AUTH_ORIGIN).setSubject(accountId)
    .setIssuedAt().setExpirationTime("15m").sign(pair.privateKey);
  return { jwk, token };
}

function sessionBody(accountId: string): string {
  return JSON.stringify({
    session: { id: "host-integration-session", userId: accountId, token: "" },
    user: { id: accountId, email: "fan@example.com" },
  });
}

/* The real Neon Auth deployment answers the browser preflight for the
 * SDK's own headers (`x-neon-client-info` rides every SDK call); without the
 * allow-headers echo the browser kills the request before it ever leaves, and
 * the bearer never reaches the edge — the cross-origin SDK flow would be
 * testing nothing. */
function corsHeaders(origin: string | undefined, token: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "set-auth-jwt": token,
    "access-control-allow-origin": origin ?? "*",
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "content-type, x-neon-client-info",
    "access-control-expose-headers": "set-auth-jwt",
    vary: "origin",
  };
}

/** The one Neon Auth endpoint the SDK needs: `GET /api/auth/get-session`,
 *  answering with the `set-auth-jwt` header the SDK turns into `session.token`. */
async function neonAuthProvider(accountId: string, token: string) {
  const server = createServer((request, response) => {
    response.writeHead(200, corsHeaders(request.headers.origin, token));
    if (request.method === "OPTIONS") { response.end(); return; }
    response.end(sessionBody(accountId));
  });
  await new Promise<void>((listening) => { server.listen(0, "127.0.0.1", listening); });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("the Neon Auth double bound no port");
  return { origin: `http://127.0.0.1:${String(address.port)}`, close: () => new Promise<void>((closed) => { server.close(() => { closed(); }); }) };
}

/** The external boundaries the production gateway reaches: the auth JWKS and
 *  Cloudflare's Turnstile siteverify. Anything else is an unscripted egress
 *  and answers 500 so the case names it instead of hanging. */
function externalBoundary(request: Request, jwk: JWK, egress: Request[]): Promise<Response> {
  egress.push(request.clone());
  if (request.url === JWKS_URL) return Promise.resolve(Response.json({ keys: [jwk] }));
  if (request.url.startsWith("https://challenges.cloudflare.com/")) return Promise.resolve(Response.json({ success: true }));
  return Promise.resolve(new Response("unscripted egress", { status: 500 }));
}

function bindings(): Record<string, string> {
  return {
    AGENT_SVC_DATABASE_URL: dsn,
    ANON_ACCESS_ENABLED: "true",
    ANON_ID_SECRET: TEST_ANON_SECRET,
    TURNSTILE_SECRET: "host-integration-turnstile",
    ANON_DAILY_MESSAGE_QUOTA: "2",
    MIMO_API_KEY: "host-integration-model",
    NEON_AUTH_JWKS_URL: JWKS_URL,
  };
}

function defaultCatalogAnswer(healthy: { current: boolean }): (request: Request) => Promise<Response> {
  return (request) => {
    if (new URL(request.url).pathname === "/catalog/v2/itinerary") {
      return Promise.resolve(healthy.current ? Response.json(NATIVE_CATALOG_DRAFT) : new Response("catalog offline", { status: 503 }));
    }
    return Promise.resolve(new Response("unscripted catalog path", { status: 500 }));
  };
}

/** The users service the edge forwards to: contract-shaped saved-route rows,
 *  in memory, keyed by nothing — the edge's identity forwarding is what the
 *  case reads, so the store itself stays flat. */
function defaultUsersAnswer(usersRequests: Request[]): (request: Request) => Promise<Response> {
  return async (request) => {
    usersRequests.push(request.clone());
    if (request.method === "POST" && new URL(request.url).pathname === "/v1/users/saved-routes") {
      const body = await request.clone().json<{ title?: string; point_ids?: string[] }>();
      return Response.json({
        id: "11111111-1111-4111-8111-111111111111",
        title: body.title ?? "untitled",
        point_ids: body.point_ids ?? [],
        status: "saved",
        saved_at: "2026-12-21T00:00:00.000Z",
        updated_at: "2026-12-21T00:00:00.000Z",
      });
    }
    if (request.method === "GET" && new URL(request.url).pathname === "/v1/users/saved-routes") {
      return Response.json({ saved_routes: [] });
    }
    return new Response("unscripted users call", { status: 500 });
  };
}

/** Boot the real entry on this arm's disposable database. */
export async function gatewayWorker(context: TestContext, accountId: string, network: GatewayNetwork = {}): Promise<GatewayHarness> {
  const directory = await mkdtemp(join(tmpdir(), "gateway-host-"));
  const outfile = join(directory, "entry.js");
  await bundleLikeWrangler(ENTRY, outfile);
  const { jwk, token } = await accountToken(accountId);
  const provider = await neonAuthProvider(accountId, token);
  const egress: Request[] = [];
  const catalogRequests: Request[] = [];
  const usersRequests: Request[] = [];
  const healthy = { current: true };
  const catalog = network.catalog ?? defaultCatalogAnswer(healthy);
  const users = network.users ?? defaultUsersAnswer(usersRequests);
  const worker = new Miniflare({
    modulesRoot: directory, modules: [{ type: "ESModule", path: outfile }], ...deployedRuntime(), ...placeholderRequestCf,
    bindings: bindings(), durableObjectsPersist: join(directory, "state"),
    durableObjects: { EDGE_GUARD: { className: "EdgeGuard", useSQLite: true }, AGENT_SESSION: { className: "AgentSession", useSQLite: true } },
    serviceBindings: {
      CATALOG: (request: Request) => { catalogRequests.push(request.clone()); return catalog(request); },
      USERS: users,
    },
    outboundService: (request: Request) => externalBoundary(request, jwk, egress),
  });
  context.after(async () => {
    await worker.dispose();
    await provider.close();
    await rm(directory, { recursive: true, force: true });
  });
  await worker.ready;
  return { worker, neonAuthOrigin: provider.origin, accountId, egress, catalogRequests, usersRequests, setCatalogHealthy: (next: boolean) => { healthy.current = next; } };
}
