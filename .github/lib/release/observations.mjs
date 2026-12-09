import assert from 'node:assert/strict';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

// The receipt runs the same checks for five Workers, so a refusal names the
// one it read: the unit the release calls it and the script name the platform
// knows it by (#2126).
export function workerLabel(unit, scriptName) {
  return `(unit ${unit}, script ${scriptName})`;
}

export function deploymentIdentity(deployment, version, source, unit, scriptName) {
  const worker = workerLabel(unit, scriptName);
  assert.match(deployment.id, UUID, `missing actual deployment ID ${worker}`);
  assert.match(version.id, UUID, `missing actual version ID ${worker}`);
  assert.deepEqual(deployment.versions, [{ version_id: version.id, percentage: 100 }], `release must serve all traffic ${worker}`);
  assert.equal(version.annotations?.['workers/tag'], `sha-${source}`, `live Worker is not the selected source ${worker}`);
  return { deployment_id: deployment.id, version_id: version.id };
}

// The receipt's schema view (#1634): the migrator's `/preflight` answer read after the apply.
// It names the contract hash the release packaged as both the target and the live marker,
// with nothing left to apply; `ReleaseReceipt.validate_schema` checks the same five values
// on the recorded receipt.
export function appliedSchema(schema, prismaRef) {
  assert.equal(schema.compatible, true);
  assert.match(prismaRef, /^[a-f0-9]{64}$/);
  assert.equal(schema.prisma.targetHash, prismaRef);
  assert.equal(schema.prisma.markerHash, prismaRef);
  assert.equal(schema.prisma.usedLiveMarker, true);
  assert.deepEqual(schema.prisma.migrations, []);
  return schema;
}

// What the production job's smoke established (production-smoke.sh): the surfaces answered,
// a Cloudflare challenge left the check incomplete, or the domain is not open yet. A smoke that
// failed stopped the job, so any other value is a result nobody observed.
export function productionSmoke(result) {
  assert.ok(['passed', 'challenged', 'domain-closed'].includes(result), `production smoke ended in no known result: ${result}`);
  return result;
}

export function containerIdentity(application, version, container, image, scriptName) {
  const binding = version.resources.bindings.find((item) => item.type === 'durable_object_namespace' && item.class_name === container.class_name && (!item.script_name || item.script_name === scriptName));
  assert.match(application.id, UUID, 'missing actual container application ID');
  assert.equal(application.name, container.name, 'container application name mismatch');
  assert.equal(application.configuration.image, image, 'live container image differs from the selected digest');
  assert.ok(binding?.namespace_id, 'container has no script-scoped Durable Object');
  assert.equal(application.durable_objects.namespace_id, binding.namespace_id, 'container belongs to another Worker');
  return { application_id: application.id, name: application.name, image, namespace_id: binding.namespace_id };
}

// #1683: `wrangler containers info` returns the application the scheduler is
// currently serving, and an image change creates an asynchronous rollout, so the
// reads right after a publish still report the previous `configuration.image`.
// No field of that payload states the intended image — `active_rollout_id` is an
// id, and the rollout it names (`target_configuration.image`) lives on an
// endpoint Wrangler 4.114.0 does not expose — so the receipt polls the
// application until it reports the digest it is about to record. `options.sleep`
// and `read` are injected so the wait is testable without wall time.
export function awaitContainerImage(read, image, options) {
  const { attempts, delayMs, sleep = pause } = options;
  assert.ok(Number.isInteger(attempts) && attempts > 0 && Number.isInteger(delayMs) && delayMs > 0, 'container wait needs positive integer attempts and delayMs');
  let observation = attemptRead(read);
  for (let count = 1; observation.application?.configuration?.image !== image; count += 1) {
    assert.ok(count < attempts, convergenceFailure(observation, image, attempts, delayMs));
    sleep(delayMs);
    observation = attemptRead(read, observation.application);
  }
  return observation.application;
}

// The first read is immediate, so `attempts` reads contain only `attempts - 1`
// waits; that product is the wait budget the failure message states. It is
// exported so the caller can hold its per-read timeout below it (#1683 review).
export function containerWaitBudgetMs(attempts, delayMs) {
  return (attempts - 1) * delayMs;
}

// A read the caller's timeout killed is one failed attempt, not the end of the
// receipt: the next attempt re-reads. The last application that did answer is
// carried forward, so `last observed` never describes a read that never
// happened (#1683 review).
function attemptRead(read, application) {
  try {
    return { application: read() };
  } catch (error) {
    return { application, error };
  }
}

function pause(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function convergenceFailure(observation, image, attempts, delayMs) {
  const observed = observation.application?.configuration?.image ?? 'none';
  const rollout = observation.application?.active_rollout_id ?? 'none';
  const failed = observation.error ? `, last read failed: ${observation.error.message}` : '';
  return `container image did not converge after ${attempts} attempts (${containerWaitBudgetMs(attempts, delayMs) / 1000}s wait budget): ` +
    `expected ${image}, last observed ${observed}, active rollout ${rollout}${failed}`;
}
