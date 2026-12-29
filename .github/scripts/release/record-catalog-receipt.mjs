import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { deploymentIdentity } from '../../lib/release/observations.mjs';

const BINDINGS = ['CATALOG_ADMIN_TOKEN', 'DATABASE_URL', 'ENVIRONMENT', 'INGEST_SIGNING_KEY', 'MEDIA_BUCKET', 'SNAPSHOT_BUCKET'];
const CATALOG = 'release/catalog';

function requirePrivate(config) {
  const empty = (key) => !(key in config) || (Array.isArray(config[key]) && config[key].length === 0);
  assert.ok(config.workers_dev === false && config.preview_urls === false &&
    !('route' in config) && empty('routes') && empty('services'), 'catalog must remain private');
}

function checkCatalog() {
  const config = JSON.parse(readFileSync(`${CATALOG}/wrangler.json`, 'utf8'));
  const production = config.env.production;
  requirePrivate(config);
  requirePrivate(production);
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

function record() {
  const { source_sha, artifact_id } = JSON.parse(readFileSync('selection.json', 'utf8'));
  assert.ok(/^[a-f0-9]{40}$/.test(source_sha) && source_sha === process.env.SOURCE_SHA, 'inconsistent selected source');
  const receipt = { environment: 'production', script_name: 'catalog', artifact_id, source_sha,
    ...observe(source_sha), observed_at: new Date().toISOString() };
  writeFileSync('catalog-receipt.json', JSON.stringify(receipt, null, 2));
}

checkCatalog();
if (process.argv[2] !== '--check') record();
