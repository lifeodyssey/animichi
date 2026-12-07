/**
 * The Node options fly.toml sets for the service: its requests leave from the
 * egress IPv4 address, the one the upstream allowlisted, and never from the IPv6
 * one allocated beside it. Fly machines often prefer IPv6 where a destination
 * has it.
 *
 * How it could fail: the option is misspelled or refused in NODE_OPTIONS, and
 * Node exits before the service starts; or IPv4 is only tried first, and a slow
 * connection falls back to IPv6.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const FLY_CONFIG = readFileSync(new URL("../fly.toml", import.meta.url), "utf8");
const NODE_OPTIONS = /^\[env\]$(?:\n(?!\[).*)*?\n\s*NODE_OPTIONS\s*=\s*"([^"]+)"/m.exec(FLY_CONFIG)?.[1];
const SETTINGS = "dns.getDefaultResultOrder() + ' ' + net.getDefaultAutoSelectFamily()";

void it("the service resolves IPv4 first and never tries a second address family", () => {
  const settings = execFileSync(process.execPath, ["-p", SETTINGS], { env: { NODE_OPTIONS }, encoding: "utf8" });
  assert.equal(settings.trim(), "ipv4first false");
});
