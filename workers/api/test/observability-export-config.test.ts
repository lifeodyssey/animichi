import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { URL, fileURLToPath, pathToFileURL } from "node:url";
import { process } from "../test-support/node-globals.ts";

/**
 * SUT: the observability export configuration of all five Workers — `api`,
 * `catalog`, `users`, `migrator` and `web`. Wrangler inherits `observability`
 * WHOLE: a block written in `env.staging` or `env.production` replaces the
 * top-level one instead of merging into it, so each export block must restate
 * every plain field it still wants beside its ring's Logfire destinations —
 * while `default` keeps the plain block, with no destinations at all.
 *
 * Both facts are asserted through the REAL parser (`unstable_readConfig`) for
 * every ring of every unit, and through `sealedConfig`, so a sealed release
 * cannot ship a staging or production export its source does not declare — or
 * a top-level export it must not carry (see docs/ops/observability-export.md).
 *
 * test-type: unit (parses checked-in configs through wrangler; no network, no
 * clock, no mocks).
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const UNIT_CONFIGS = {
  api: "workers/api/wrangler.toml",
  catalog: "workers/catalog/wrangler.toml",
  users: "workers/users/wrangler.toml",
  migrator: "workers/migrator/wrangler.toml",
  web: "apps/web/wrangler.jsonc",
} as const;
type UnitName = keyof typeof UNIT_CONFIGS;
const UNITS = Object.keys(UNIT_CONFIGS) as UnitName[];

/** One `node --eval` per suite, so the imported wrangler module graph never
 * leaks into this test's own resolver (the deployment-contract pattern); the
 * child runs at the repository root, where `sealedConfig` reads its sources. */
const READ_EXPORTS = `
process.env.WRANGLER_WRITE_LOGS = "false";
const { unstable_readConfig } = await import("wrangler");
const { sealedConfig } = await import(process.argv[1]);
const units = JSON.parse(process.argv[2]);
const ring = (config, name) => {
  const resolved = unstable_readConfig({ config, ...(name === "default" ? {} : { env: name }) });
  return resolved.observability ?? null;
};
const rings = Object.fromEntries(Object.entries(units).map(([unit, config]) =>
  [unit, Object.fromEntries(["default", "staging", "production"].map((name) => [name, ring(config, name)]))]));
const sealed = Object.fromEntries(Object.keys(units).map((unit) => {
  const config = sealedConfig(unit, "");
  const ringExport = (name) => config.env[name]?.observability ?? null;
  return [unit, { top: config.observability ?? null, staging: ringExport("staging"), production: ringExport("production") }];
}));
process.stdout.write(JSON.stringify({ rings, sealed }));
`;

interface SignalExport {
  enabled: boolean;
  head_sampling_rate: number;
  persist: boolean;
  destinations?: string[];
}
interface ObservabilityExport {
  enabled: boolean;
  head_sampling_rate: number;
  redact_query_string?: boolean;
  logs: SignalExport & { invocation_logs?: boolean };
  traces: SignalExport;
}
interface ParsedExports {
  rings: Record<UnitName, Record<string, ObservabilityExport | null>>;
  sealed: Record<UnitName, { top: ObservabilityExport | null; staging: ObservabilityExport | null; production: ObservabilityExport | null }>;
}

function readExports(): ParsedExports {
  const sealedModule = pathToFileURL(`${ROOT}.github/lib/release/config.mjs`).href;
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "--eval", READ_EXPORTS, sealedModule, JSON.stringify(UNIT_CONFIGS)],
    { cwd: ROOT, encoding: "utf8", env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_WRITE_LOGS: "false" } },
  );
  return JSON.parse(output) as ParsedExports;
}

const EXPORTS = readExports();

const STAGING_EXPORT: ObservabilityExport = {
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

// Production's export is staging's with the names alone changed: every other
// field — full sampling, query-string redaction, no per-invocation entries —
// is one shared decision pinned once here.
const PRODUCTION_EXPORT: ObservabilityExport = {
  ...STAGING_EXPORT,
  logs: { ...STAGING_EXPORT.logs, destinations: ["animichi-prod-logfire-logs"] },
  traces: { ...STAGING_EXPORT.traces, destinations: ["animichi-prod-logfire-traces"] },
};

const PLAIN_OBSERVABILITY: ObservabilityExport = {
  enabled: true,
  head_sampling_rate: 1,
  logs: { enabled: true, head_sampling_rate: 1, persist: true, invocation_logs: true },
  traces: { enabled: true, head_sampling_rate: 1, persist: true },
};

void test("every staging ring resolves the complete staging export block", () => {
  for (const unit of UNITS) {
    assert.deepStrictEqual(EXPORTS.rings[unit].staging, STAGING_EXPORT, `${unit}: env.staging.observability`);
  }
});

void test("every production ring resolves the complete production export block", () => {
  for (const unit of UNITS) {
    assert.deepStrictEqual(EXPORTS.rings[unit].production, PRODUCTION_EXPORT, `${unit}: env.production.observability`);
  }
});

void test("the default ring keeps the plain block with no destinations", () => {
  for (const unit of UNITS) {
    assert.deepStrictEqual(EXPORTS.rings[unit].default, PLAIN_OBSERVABILITY, `${unit}: default observability`);
  }
});

void test("the sealed release ships both rings' exports and a plain top-level block", () => {
  for (const unit of UNITS) {
    assert.deepStrictEqual(EXPORTS.sealed[unit].staging, STAGING_EXPORT, `${unit}: sealed env.staging.observability`);
    assert.deepStrictEqual(EXPORTS.sealed[unit].production, PRODUCTION_EXPORT, `${unit}: sealed env.production.observability`);
    assert.deepStrictEqual(EXPORTS.sealed[unit].top, PLAIN_OBSERVABILITY, `${unit}: sealed top-level observability`);
  }
});
