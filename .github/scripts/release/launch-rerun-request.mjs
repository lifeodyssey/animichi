import { request } from 'node:https';

const TARGET = 'https://animichi.com/catalog/admin/launch-slot';
const TIMEOUT_MS = 1_080_000;

function validDay(day) {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function payload(env) {
  const { UTC_DAY: utcDay, SLOT: slot, EXPECTED_ATTEMPT: value, REASON: reason } = env;
  if (!validDay(utcDay) || !/^[abc]$/.test(slot) || !reason || reason.length > 280 || /[\u0000-\u001f\u007f]/.test(reason)) {
    throw new Error('Invalid launch input');
  }
  const expectedAttempt = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(expectedAttempt)) throw new Error('Invalid attempt');
  const suffix = expectedAttempt === 1 ? '' : `-r${expectedAttempt}`;
  return JSON.stringify({
    schemaVersion: 1, utcDay, slot, expectedAttempt, reason,
    requestedBy: env.REQUESTED_BY, workflowRunId: env.WORKFLOW_RUN_ID, requestedAt: new Date().toISOString(),
    idempotencyKey: `launch-${utcDay}-${slot}${suffix}`,
  });
}

function post(send, body, token) {
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
  const options = { method: 'POST', headers, signal: AbortSignal.timeout(TIMEOUT_MS) };
  return new Promise((resolve, reject) => {
    const req = send(TARGET, options, (response) => {
      response.on('error', reject);
      response.on('end', () => resolve(response.statusCode));
      response.resume();
    });
    req.on('error', reject);
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('Request timed out')));
    req.end(body);
  });
}

export async function sendRerun(env, send = request) {
  if (env.LAUNCH_URL !== TARGET || !env.CATALOG_ADMIN_TOKEN) throw new Error('Invalid launch configuration');
  const status = await post(send, payload(env), env.CATALOG_ADMIN_TOKEN);
  if (status !== 200) throw new Error(`Launch request failed (HTTP ${status})`);
  console.log('Launch request completed (HTTP 200)');
}

if (import.meta.main) {
  try {
    await sendRerun(process.env);
  } catch (error) {
    // Transport diagnostics may include headers. Only expose a numeric response status.
    const status = /^Launch request failed \(HTTP \d{3}\)$/.test(error.message);
    console.error(status ? error.message : 'Launch request failed');
    process.exitCode = 1;
  }
}
