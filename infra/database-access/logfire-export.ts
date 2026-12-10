import * as pulumi from "@pulumi/pulumi";
import {
  upsertDestination,
  type AccountAccess,
  type DestinationDataset,
  type DestinationSpec,
} from "./observability-destinations.ts";

// ── Logfire export destinations (staging, prod) ─────────────────────────────
// The Workers Observability destinations that send each deployed ring's Worker
// traces and logs to Logfire over OTLP — two per stack, named after it
// (`animichi-<stack>-logfire-{traces,logs}`). They are declared in this
// program's `pulumi up` because it already reads LOGFIRE_TOKEN as secret
// config and nothing else in delivery can: ESC `pulumiConfig` never reaches a
// CD shell step, and `cd.yml` must not name a runtime secret at all
// (`.github/test/cd-credentials.test.rb`).
//
// Off unless the staging or prod stack sets `logfireExportEnabled: true`. Off,
// the program declares nothing, sends nothing and reads neither the region nor
// a token, so this module changes no apply until the switch is turned on. On,
// it also requires `logfireRegion`: `us` or `eu`, the Logfire project's region.
// Any other stack reads neither key: even with the switch set it declares
// nothing and sends nothing.
//
// Each destination is a component whose output is the upsert's result, so the
// engine waits for the requests and fails the update with their error. Nothing
// of either token reaches state: the components take no input and record only
// Cloudflare's slug. A preview declares them and sends nothing. Turning the
// switch off drops the components from state and leaves the destinations in
// Cloudflare; turning it on again finds them by name and updates them.
//
// Not a `pulumi.dynamic.Resource`: Pulumi serializes a dynamic provider through
// the `typescript` compiler API, which TypeScript 7 no longer ships, and this
// package's tests reach the workspace's TypeScript 7 unless `database-access`'s
// own install (TypeScript 5) is present, so whether they could construct one
// would depend on install order.

const config = new pulumi.Config();

/** The stacks that export to Logfire. */
const LOGFIRE_EXPORT_STACKS = new Set(["staging", "prod"]);
const LOGFIRE_REGIONS: readonly string[] = ["us", "eu"];
const DESTINATION_TYPE = "animichi:observability:LogfireDestination";

/** Per signal: Cloudflare's dataset and Logfire's OTLP path. The destination
 * name derives from the stack (`animichi-<stack>-logfire-<signal>`), inside
 * the API's `^[a-z0-9][a-z0-9-]*[a-z0-9]$`. */
const LOGFIRE_SIGNALS: readonly { signal: string; dataset: DestinationDataset; path: string }[] = [
  { signal: "traces", dataset: "opentelemetry-traces", path: "/v1/traces" },
  { signal: "logs", dataset: "opentelemetry-logs", path: "/v1/logs" },
];

/** One destination. On a real update its slug is the upsert's result. */
class LogfireDestination extends pulumi.ComponentResource {
  public readonly slug: pulumi.Output<string> | undefined;

  constructor(name: string, spec: pulumi.Output<DestinationSpec>, access: AccountAccess) {
    super(DESTINATION_TYPE, name, {}, {});
    this.slug = pulumi.runtime.isDryRun() ? undefined : spec.apply((declared) => upsertDestination(access, declared));
    this.registerOutputs({ slug: this.slug });
  }
}

function logfireRegion(): string {
  const region = config.get("logfireRegion");
  if (region === undefined) {
    throw new Error("logfireExportEnabled is on, so logfireRegion must name the Logfire project's region: us or eu");
  }
  if (!LOGFIRE_REGIONS.includes(region)) throw new Error(`logfireRegion must be us or eu, not ${region}`);
  return region;
}

/** The token this program's Cloudflare provider also reads from the environment. */
function cloudflareAccess(): AccountAccess {
  const apiToken = process.env.CLOUDFLARE_API_TOKEN ?? "";
  if (apiToken.trim().length === 0) throw new Error("the Logfire export needs CLOUDFLARE_API_TOKEN in the environment");
  return { accountId: config.require("cloudflareAccountId"), apiToken };
}

/** Logfire takes its write token as the raw `Authorization` value, no scheme. */
function declareDestinations(stack: string): LogfireDestination[] {
  const region = logfireRegion();
  const access = cloudflareAccess();
  const token = config.requireSecret("LOGFIRE_TOKEN");
  return LOGFIRE_SIGNALS.map((signal) => {
    const name = `animichi-${stack}-logfire-${signal.signal}`;
    const url = `https://logfire-${region}.pydantic.dev${signal.path}`;
    const spec = token.apply((value): DestinationSpec => ({
      name, dataset: signal.dataset, url, headers: { Authorization: value },
    }));
    return new LogfireDestination(name, spec, access);
  });
}

/** Off unless this is an export stack and its switch is on; no other stack reads the switch. */
const exportEnabled = LOGFIRE_EXPORT_STACKS.has(pulumi.getStack())
  && (config.getBoolean("logfireExportEnabled") ?? false);

export const logfireDestinations: LogfireDestination[] = exportEnabled ? declareDestinations(pulumi.getStack()) : [];
