/**
 * What is wrong with the Fly app before or after a deploy, one sentence each and
 * none when nothing is. Every sentence is read in a public log, so none names an
 * address.
 */
import { FLY_APP, type FlyApp } from "./fly-app.ts";

/** Where the expected egress address comes from: the environment, never this public tree. */
export const EXPECTED_ADDRESS_VAR = "ANITABI_EGRESS_EXPECTED_IPV4";

/** The public address types a runner without IPv6 can reach. */
const PUBLIC_IPV4_TYPES: readonly string[] = ["shared_v4", "v4"];

/** The minutes of the UTC day around the 06:00 daily catalog run: from the first, up to the second. */
const BUSY_FROM_UTC_MINUTE = 5 * 60 + 50;
const BUSY_UNTIL_UTC_MINUTE = 6 * 60 + 30;

/** What must be put right before a deploy starts. */
export function findingsBeforeDeploy(
  app: FlyApp,
  expectedIpv4: string | undefined,
  now: Date,
  { allowBusyWindow = false }: { allowBusyWindow?: boolean } = {},
): string[] {
  const machines = app.machines.length > 1 ? machineCountFinding(app) : null;
  const busy = allowBusyWindow ? null : busyHoursFinding(now);
  return found(egressAddressFinding(app, expectedIpv4), publicAddressFinding(app), machines, busy);
}

/** What a finished deploy left wrong. */
export function findingsAfterDeploy(app: FlyApp, expectedIpv4: string | undefined): string[] {
  const machines = app.machines.length === 1 ? null : machineCountFinding(app);
  return found(egressAddressFinding(app, expectedIpv4), machines);
}

function found(...findings: (string | null)[]): string[] {
  return findings.filter((finding) => finding !== null);
}

/** The app must hold the expected address and no other: Fly picks at random among several. */
function egressAddressFinding(app: FlyApp, expectedIpv4: string | undefined): string | null {
  if (expectedIpv4 === undefined || expectedIpv4 === "") return `${EXPECTED_ADDRESS_VAR} is not set, so the egress address cannot be checked`;
  const held = app.addresses.filter(({ type }) => type === "egress_v4").map(({ address }) => address);
  if (held.length === 1 && held[0] === expectedIpv4) return null;
  return `the app's egress IPv4 address is not the one the upstream allowlisted: read it with fly ips list --app ${FLY_APP}`;
}

/** flyctl allocates a public address only to an app that holds no address at all, and this one holds its egress pair. */
function publicAddressFinding(app: FlyApp): string | null {
  if (app.addresses.some(({ type }) => PUBLIC_IPV4_TYPES.includes(type))) return null;
  return "the app has no public IPv4 address, so nothing could reach the service: "
    + `run fly ips allocate-v4 --shared --app ${FLY_APP} (free), then re-run this job`;
}

function machineCountFinding(app: FlyApp): string {
  return `the app has ${String(app.machines.length)} machines and the service runs on one: run fly scale count 1 --app ${FLY_APP}`;
}

function busyHoursFinding(now: Date): string | null {
  const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (minute < BUSY_FROM_UTC_MINUTE || minute >= BUSY_UNTIL_UTC_MINUTE) return null;
  return "the daily catalog run uses the service between 05:50 and 06:30 UTC: "
    + "re-run this job after that, or dispatch it with allow_during_daily_window";
}
