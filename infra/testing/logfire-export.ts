/** Loads `database-access/logfire-export.ts` under Pulumi mocks with the
 * destinations endpoint stubbed, and returns what the program declared and sent.
 *
 * The stub and the Cloudflare token fixture are installed before the import,
 * because the program sends its requests while the import is still resolving.
 * The run then waits on every declared destination's upsert, so a test that
 * asserts "no request was sent" reads the record after the program has had
 * every chance to send one, not before.
 */
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import * as pulumi from "@pulumi/pulumi";
import { drainRegistration, type Built } from "./harness.ts";
import {
  ACCOUNT_FIXTURE,
  FakeDestinationsApi,
  type RecordedRequest,
  type Refusal,
} from "./observability-destinations-api.ts";

/** `database-access/Pulumi.yaml`'s project name, the prefix its config keys carry. */
const PROJECT = "animichi-neon-secrets";

export const DESTINATION_TYPE = "animichi:observability:LogfireDestination";
export const CLOUDFLARE_TOKEN_FIXTURE = "cloudflare-token-fixture";
export const LOGFIRE_TOKEN_FIXTURE = "logfire-token-fixture";

export interface LogfireExportRun {
  resources: Built[];
  requests: RecordedRequest[];
  slugs: (string | undefined)[];
}

/** `dryRun` is a preview; `refusal` makes the endpoint refuse one method;
 * `cloudflareToken` replaces the environment's token fixture. */
export interface LogfireExportOptions {
  dryRun?: boolean;
  refusal?: Refusal;
  cloudflareToken?: string;
}

/** The keys the program can read, plus the given stack settings. */
function stackConfig(settings: Record<string, string>): Record<string, string> {
  const keys = { cloudflareAccountId: ACCOUNT_FIXTURE, LOGFIRE_TOKEN: LOGFIRE_TOKEN_FIXTURE, ...settings };
  return Object.fromEntries(Object.entries(keys).map(([key, value]) => [`${PROJECT}:${key}`, value]));
}

function settled<T>(output: pulumi.Output<T> | undefined): Promise<T | undefined> {
  return new Promise((resolve) => (output === undefined ? resolve(undefined) : output.apply(resolve)));
}

/** The program's only ways out: the destinations endpoint and the token the
 * Cloudflare provider would read from the environment. */
function stubNetwork(api: FakeDestinationsApi, cloudflareToken: string): void {
  globalThis.fetch = api.fetch;
  process.env.CLOUDFLARE_API_TOKEN = cloudflareToken;
}

function installMocks(stack: string, dryRun: boolean, resources: Built[]): void {
  pulumi.runtime.setMocks({
    newResource: (args: pulumi.runtime.MockResourceArgs) => {
      resources.push({ type: args.type, name: args.name, inputs: args.inputs });
      return { id: `${args.name}-id`, state: args.inputs };
    },
    call: (args: pulumi.runtime.MockCallArgs) => args.inputs,
  }, PROJECT, stack, dryRun);
}

/** Build the program for `stack`. A process loads it once, so a test file
 * builds one configuration — see `harness.ts`. */
export async function buildLogfireExport(
  stack: string,
  settings: Record<string, string>,
  options: LogfireExportOptions = {},
): Promise<LogfireExportRun> {
  const api = new FakeDestinationsApi([], options.refusal);
  const resources: Built[] = [];
  stubNetwork(api, options.cloudflareToken ?? CLOUDFLARE_TOKEN_FIXTURE);
  installMocks(stack, options.dryRun ?? false, resources);
  pulumi.runtime.setAllConfig(stackConfig(settings));
  const program = await import("../database-access/logfire-export.ts");
  const slugs = await Promise.all(program.logfireDestinations.map((destination) => settled(destination.slug)));
  await drainRegistration(resources);
  return { resources, requests: api.requests, slugs };
}

/** Builds one configuration and prints a one-line report: methods sent,
 * destinations declared. */
const REPORTING_PROGRAM = `import { buildLogfireExport, DESTINATION_TYPE } from "./testing/logfire-export.ts";
  const [stack, settings, options] = process.argv.slice(1);
  const run = await buildLogfireExport(stack, JSON.parse(settings), JSON.parse(options));
  console.log(JSON.stringify({
    requests: run.requests.map((request) => request.method),
    destinations: run.resources.filter((r) => r.type === DESTINATION_TYPE).map((r) => r.name).sort(),
  }));`;

/** Build one configuration in a child process of its own, as Pulumi runs the
 * program: the program reads its config at import time, and a failure the SDK
 * raises fails that process, which is what fails a real `pulumi up`. */
export function runLogfireExportProcess(
  stack: string,
  settings: Record<string, string>,
  options: LogfireExportOptions = {},
): SpawnSyncReturns<string> {
  const args = ["--input-type=module", "--eval", REPORTING_PROGRAM, stack, JSON.stringify(settings), JSON.stringify(options)];
  return spawnSync(process.execPath, args, { cwd: new URL("..", import.meta.url), encoding: "utf8" });
}
