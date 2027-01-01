import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'yaml';
import { deploymentIdentity } from '../../lib/release/observations.mjs';

const BINDINGS = ['CATALOG_ADMIN_TOKEN', 'DATABASE_URL', 'ENVIRONMENT', 'INGEST_SIGNING_KEY', 'MEDIA_BUCKET', 'SNAPSHOT_BUCKET'];
const CATALOG = 'release/catalog';

const ROUTE = 'animichi.com/catalog/admin/launch-slot';
const SNAPSHOT = [{ binding: 'PROD_SNAPSHOT', service: 'catalog', entrypoint: 'SnapshotReadEntrypoint' }];

function requireClosedDefaults(config) {
  assert.ok(config.workers_dev === false && config.preview_urls === false && !('route' in config),
    'catalog defaults must remain private');
}

function empty(config, key) {
  return !(key in config) || isDeepStrictEqual(config[key], []);
}

function requirePrivate(config, staging = false) {
  requireClosedDefaults(config);
  const snapshot = staging && isDeepStrictEqual(config.services, SNAPSHOT);
  assert.ok(empty(config, 'routes') && (empty(config, 'services') || snapshot), 'catalog must remain private');
}

function requireProduction(config) {
  requireClosedDefaults(config);
  assert.ok(empty(config, 'services') && isDeepStrictEqual(config.routes, [ROUTE]),
    'catalog must remain private outside the launch route');
}

function checkCatalog() {
  const config = JSON.parse(readFileSync(`${CATALOG}/wrangler.json`, 'utf8'));
  assert.deepEqual(Object.keys(config.env ?? {}).sort(), ['production', 'staging'], 'unexpected environments');
  const production = config.env.production;
  requirePrivate(config);
  requirePrivate(config.env.staging, true);
  requireProduction(production);
  assert.ok(production.name === 'catalog' && production.vars?.ENVIRONMENT === 'production', 'expected the private production catalog');
  assert.ok(config.main === 'bundle/index.js' && !('main' in production), 'unexpected catalog entrypoint');
  requireFirstFill(readFileSync(`${CATALOG}/${config.main}`, 'utf8'));
}

// Both modes contain comparisons with "launch-first-fill". Pin the single declaration
// emitted by build-worker.mjs and refuse a changed compiler output until reviewed.
function requireFirstFill(bundle) {
  const declarations = bundle.match(/^(?:var|let|const) LAUNCH_RELEASE_MODE\b.*$/gm) ?? [];
  assert.ok(declarations.length === 1 && declarations[0] === 'var LAUNCH_RELEASE_MODE = "launch-first-fill";',
    'expected a launch-first-fill catalog bundle');
}

function wrangler(...args) {
  try {
    const command = ['exec', 'wrangler', ...args, '--name', 'catalog', '--json'];
    return JSON.parse(execFileSync('pnpm', command, { encoding: 'utf8', stdio: 'pipe' }));
  } catch {
    // Neither Wrangler diagnostics nor a malformed JSON response belongs in public logs.
    throw new Error('could not read the live catalog deployment');
  }
}

function observe(source) {
  const deployments = wrangler('deployments', 'list');
  const [latest] = deployments.sort((a, b) => b.created_on.localeCompare(a.created_on));
  assert.ok(latest?.versions?.length === 1, 'expected a single catalog version');
  const version = wrangler('versions', 'view', latest.versions[0].version_id);
  const identity = deploymentIdentity(latest, version, source, 'catalog', 'catalog');
  const bindings = version.resources.bindings.map(({ name }) => name).sort();
  assert.ok(isDeepStrictEqual(bindings, BINDINGS), 'unexpected catalog bindings');
  return { ...identity, bindings };
}

export async function verifyCatalogRoutes(zoneId, token, get = fetch) {
  if (zoneId === undefined) {
    console.log('::notice::Catalog route readback deferred (pre-cutover, no zone configured)');
    return;
  }
  assert.ok(typeof zoneId === 'string' && /^[a-f0-9]{32}$/.test(zoneId) && token, 'invalid route verification configuration');
  const url = `https://api.cloudflare.com/client/v4/zones/${zoneId}/workers/routes`;
  const response = await get(url, { headers: { Authorization: `Bearer ${token}` }, redirect: 'error' });
  assert.ok(response.ok, 'could not read live catalog routes');
  const { success, result } = await response.json();
  assert.ok(success === true && Array.isArray(result), 'invalid live catalog routes');
  const patterns = result.filter(({ script }) => script === 'catalog').map(({ pattern }) => pattern);
  assert.ok(isDeepStrictEqual(patterns, [ROUTE]), 'unexpected live catalog routes');
}

async function record() {
  const { source_sha, artifact_id } = JSON.parse(readFileSync('selection.json', 'utf8'));
  assert.ok(/^[a-f0-9]{40}$/.test(source_sha) && source_sha === process.env.SOURCE_SHA, 'inconsistent selected source');
  const receipt = { environment: 'production', script_name: 'catalog', artifact_id, source_sha,
    ...observe(source_sha), observed_at: new Date().toISOString() };
  const { config } = parse(readFileSync('release/foundation/infra/Pulumi.prod.yaml', 'utf8'));
  await verifyCatalogRoutes(config['seichijunrei-infra:cloudflareZoneId'], process.env.CLOUDFLARE_API_TOKEN);
  writeFileSync('catalog-receipt.json', JSON.stringify(receipt, null, 2));
}

if (import.meta.main) {
  checkCatalog();
  if (process.argv[2] !== '--check') await record();
}
