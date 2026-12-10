/**
 * The staging deploy's observability leak canary: one run, one document, one
 * summary the lane's log can carry. The probes, the refusals (a loopback
 * origin, a missing Access half) and the document guard live in
 * `.github/lib/release/observability-canary.mjs`; this entry is the thin lane
 * seam. The origin is cd.yml's `STAGING_EDGE_URL`, the output joins the
 * staging receipt artifact, and nothing here can print a header or a marker
 * value: the summary is built from the guarded document alone.
 */
import { writeFileSync } from 'node:fs';
import { canarySummary, runObservabilityCanary } from '../../lib/release/observability-canary.mjs';

const [origin, outputPath = 'observability-canary.json'] = process.argv.slice(2);
if (origin === undefined || origin === '') {
  console.error('usage: run-observability-canary.mjs <origin> [output-path] — cd.yml passes "$STAGING_EDGE_URL"');
  process.exit(1);
}
const document = await runObservabilityCanary({ origin, env: process.env });
writeFileSync(outputPath, `${JSON.stringify(document, null, 2)}\n`);
for (const line of canarySummary(document)) console.log(line);
