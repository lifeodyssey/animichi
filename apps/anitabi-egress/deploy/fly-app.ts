/**
 * The Fly app as flyctl reports it: the addresses it holds and the machines it
 * runs. Nothing here quotes flyctl's answer in an error, because the egress
 * address is in it and the deploy workflow's log is public.
 */
import { execFileSync } from "node:child_process";

export const FLY_APP = "animichi-anitabi-egress";

export interface FlyAddress {
  readonly address: string;
  /** flyctl's own word for it: `egress_v4`, `egress_v6`, `shared_v4`, `v4`, `v6`, … */
  readonly type: string;
}

export interface FlyMachine {
  /** The image the machine runs, by digest. */
  readonly image: string;
}

export interface FlyApp {
  readonly addresses: readonly FlyAddress[];
  readonly machines: readonly FlyMachine[];
}

/** The app as it is now. The command is `flyctl`: the deploy workflow installs no `fly` alias. */
export function readFlyApp(): FlyApp {
  return flyAppFromJson(listAsJson("ips"), listAsJson("machine"));
}

/** The app in the output of `flyctl ips list --json` and `flyctl machine list --json`. */
export function flyAppFromJson(ips: string, machines: string): FlyApp {
  return { addresses: entriesOf("ips", ips).map(addressIn), machines: entriesOf("machine", machines).map(machineIn) };
}

/** Both of flyctl's streams are taken here, so what it prints when it fails goes no further. */
function listAsJson(noun: "ips" | "machine"): string {
  try {
    return execFileSync("flyctl", [noun, "list", "--app", FLY_APP, "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    throw new Error(`flyctl ${noun} list failed`);
  }
}

/** The list's entries. Go writes an empty list as `[]` or `null`. */
function entriesOf(noun: string, json: string): unknown[] {
  const list = parsed(noun, json) ?? [];
  if (!Array.isArray(list)) throw unreadable(noun);
  return list;
}

function parsed(noun: string, json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    throw unreadable(noun);
  }
}

/** flyctl's address type carries no JSON tags, so its keys are capitalised. */
function addressIn(entry: unknown): FlyAddress {
  const { Address: address, Type: type } = (entry ?? {}) as { Address?: unknown; Type?: unknown };
  if (typeof address !== "string" || typeof type !== "string") throw unreadable("ips");
  return { address, type };
}

function machineIn(entry: unknown): FlyMachine {
  const { image_ref: image } = (entry ?? {}) as { image_ref?: { registry?: unknown; repository?: unknown; digest?: unknown } };
  const { registry, repository, digest } = image ?? {};
  const named = typeof registry === "string" && typeof repository === "string" && typeof digest === "string";
  if (!named) throw unreadable("machine");
  return { image: `${registry}/${repository}@${digest}` };
}

function unreadable(noun: string): Error {
  return new Error(`flyctl ${noun} list answered something this check cannot read`);
}
