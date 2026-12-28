import { type ParseError, parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { RUNTIME_CONFIG_SCHEMA_VERSION, parseRuntimeConfig } from "../../src/lib/runtime-config/runtime-config";
// `?raw` inlines wrangler.jsonc at transform time, so this guard asserts on the
// file a human edits and always runs in the unit pool — a skipped guard is not
// a guard (pattern from workers/catalog/test/wrangler-private.worker.test.ts).
import wranglerRaw from "../../wrangler.jsonc?raw";

// The noindex plugin reads APP_ENV from the Worker env at runtime. `vars` is a
// non-inheritable wrangler key: every env block must declare it itself, or that
// deployment ships without APP_ENV and (fail-safe) serves noindex — which would
// silently deindex production. This is the same class of mistake as issue #498's
// hardcoded environment name, just in the other direction.
const observabilitySchema = z.object({
  enabled: z.literal(true),
  head_sampling_rate: z.literal(1),
  logs: z.object({
    enabled: z.literal(true),
    head_sampling_rate: z.literal(1),
    persist: z.literal(true),
    invocation_logs: z.literal(true),
  }),
  traces: z.object({ enabled: z.literal(true), head_sampling_rate: z.literal(1), persist: z.literal(true) }),
});

// `observability` is inherited whole, so a ring that declares an export block
// replaces the plain one above entirely: every field the plain block carries
// is restated here beside the ring's Logfire destinations. Staging and
// production export the same shape; only the destination names carry the ring
// (docs/ops/observability-export.md).
function exportedObservabilitySchema(ring: "staging" | "prod") {
  return z.object({
    enabled: z.literal(true),
    head_sampling_rate: z.literal(1),
    redact_query_string: z.literal(true),
    logs: z.object({
      enabled: z.literal(true),
      head_sampling_rate: z.literal(1),
      persist: z.literal(true),
      invocation_logs: z.literal(false),
      destinations: z.tuple([z.literal(`animichi-${ring}-logfire-logs`)]),
    }),
    traces: z.object({
      enabled: z.literal(true),
      head_sampling_rate: z.literal(1),
      persist: z.literal(true),
      destinations: z.tuple([z.literal(`animichi-${ring}-logfire-traces`)]),
    }),
  });
}

const envSchema = z.looseObject({
  name: z.string().optional(),
  vars: z.looseObject({ APP_ENV: z.string() }).optional(),
  observability: z.union([exportedObservabilitySchema("staging"), exportedObservabilitySchema("prod")]).optional(),
});

const configSchema = envSchema.extend({
  env: z.record(z.string(), envSchema),
  observability: observabilitySchema,
});

function parseWranglerConfig(): z.infer<typeof configSchema> {
  const errors: ParseError[] = [];
  const raw: unknown = parse(wranglerRaw, errors);
  expect(errors).toEqual([]);
  return configSchema.parse(raw);
}

// The raw JSONC as parsed, before any schema strips a key: the export pins
// below (exact destinations per ring, none at the top level) must see the
// file as written, not the schema's projection of it.
interface RawEnvBlock {
  vars?: { APP_ENV?: string; RUNTIME_CONFIG?: string };
  observability?: unknown;
}
interface RawWranglerFile {
  observability?: unknown;
  env: Record<string, RawEnvBlock>;
}

function rawWranglerConfig(): RawWranglerFile {
  const errors: ParseError[] = [];
  const raw: unknown = parse(wranglerRaw, errors);
  expect(errors).toEqual([]);
  return raw as RawWranglerFile;
}

const declaredEnvironments = ["staging", "production"];

// The two export blocks and the plain top-level block, as the file must write
// them. Production's export is staging's with the destination names alone
// changed — one shared decision on every other field.
const stagingExport = {
  enabled: true,
  head_sampling_rate: 1,
  redact_query_string: true,
  logs: {
    enabled: true, head_sampling_rate: 1, persist: true,
    invocation_logs: false, destinations: ["animichi-staging-logfire-logs"],
  },
  traces: {
    enabled: true, head_sampling_rate: 1, persist: true,
    destinations: ["animichi-staging-logfire-traces"],
  },
};
const productionExport = {
  ...stagingExport,
  logs: { ...stagingExport.logs, destinations: ["animichi-prod-logfire-logs"] },
  traces: { ...stagingExport.traces, destinations: ["animichi-prod-logfire-traces"] },
};
const plainObservability = {
  enabled: true,
  head_sampling_rate: 1,
  logs: { enabled: true, head_sampling_rate: 1, persist: true, invocation_logs: true },
  traces: { enabled: true, head_sampling_rate: 1, persist: true },
};

describe("wrangler.jsonc APP_ENV declarations (AC5)", () => {
  it("binds each web environment to its own public edge", () => {
    const config = parseWranglerConfig();
    const production = [{ binding: "PUBLIC_EDGE", service: "animichi" }];
    expect(config.services).toEqual(production);
    expect(config.env.production?.services).toEqual(production);
    expect(config.env.staging?.services).toEqual([{ binding: "PUBLIC_EDGE", service: "animichi-staging" }]);
  });

  it("persists Web Worker logs and traces", () => {
    expect(parseWranglerConfig().observability).toEqual(plainObservability);
  });

  it("finds every environment the file actually declares", () => {
    // Guards the iterator below: a new env block added without updating this
    // list fails here instead of silently escaping the per-env assertion.
    expect(Object.keys(parseWranglerConfig().env)).toEqual(declaredEnvironments);
  });

  it.each(declaredEnvironments)("env.%s declares APP_ENV matching its env name", (name) => {
    expect(parseWranglerConfig().env[name]?.vars?.APP_ENV).toBe(name);
  });

  it.each(declaredEnvironments)("env.%s RUNTIME_CONFIG carries its sign-in and its Turnstile key, so neither ships unconfigured", (name) => {
    const raw = parseWranglerConfig().env[name]?.vars?.RUNTIME_CONFIG;
    expect(typeof raw).toBe("string");
    const config = parseRuntimeConfig(JSON.parse(String(raw)));
    expect(config.neonAuthBaseUrl).toMatch(/^https:\/\/.+\.neon\.tech\//);
    expect(config.turnstileSiteKey).toBeDefined();
  });

  // A `wrangler deploy` with no `--env` uses the top-level block. Its `name` is
  // the same Worker as one of the env blocks, so its APP_ENV must agree with
  // that block's — otherwise a bare deploy publishes to a real environment
  // under the wrong identity, and for production that means the fail-safe
  // silently deindexes the live site.
  //
  // Asserted as a relation rather than the literal "production" so a rename
  // cannot leave this passing while meaning something else.
  it("top-level APP_ENV agrees with the env block that shares its Worker name", () => {
    const config = parseWranglerConfig();
    const twin = Object.entries(config.env).find(([, e]) => e.name === config.name);
    expect(twin, `no env block declares name=${String(config.name)}`).toBeDefined();
    expect(config.vars?.APP_ENV).toBe(twin?.[1].vars?.APP_ENV);
  });
});

// The export blocks are asserted on the RAW file rather than the schema's
// projection: zod strips what it does not model, so only the raw parse can
// pin both the exact values and the absence of any extra key.
describe("wrangler.jsonc observability export declarations", () => {
  it("declares the complete staging export block in env.staging", () => {
    expect(rawWranglerConfig().env.staging?.observability).toEqual(stagingExport);
  });

  it("declares the complete production export block in env.production", () => {
    expect(rawWranglerConfig().env.production?.observability).toEqual(productionExport);
  });

  it("keeps the top-level observability plain, with no destinations", () => {
    expect(rawWranglerConfig().observability).toEqual(plainObservability);
  });
});

describe("wrangler.jsonc RUNTIME_CONFIG declarations", () => {
  // The loader is the contract: every ring's declared payload must parse
  // through the real schema, or that deployment boots on the default config.
  // After the demo switch's retirement (#1975) this also pins the removal —
  // a schema that demanded the field back, or a payload that reintroduced it,
  // fails right here.
  it.each(declaredEnvironments)("env.%s RUNTIME_CONFIG parses through the real loader", (name) => {
    const raw = parseWranglerConfig().env[name]?.vars?.RUNTIME_CONFIG;
    expect(typeof raw).toBe("string");
    const parsed = parseRuntimeConfig(JSON.parse(String(raw)));
    expect(parsed.schemaVersion).toBe(RUNTIME_CONFIG_SCHEMA_VERSION);
  });
});
