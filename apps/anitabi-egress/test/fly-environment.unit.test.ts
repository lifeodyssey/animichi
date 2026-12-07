/**
 * The Node options fly.toml sets for the service: its requests prefer the egress
 * IPv4 address, the one the upstream allowlisted, over the IPv6 one allocated
 * beside it. Fly machines often prefer IPv6 where a destination has it.
 *
 * How it could fail: the option is misspelled or refused in NODE_OPTIONS, and
 * Node exits before the service starts; or a slow IPv4 connection falls back to
 * IPv6. A name with no IPv4 address is still reached over IPv6, which ADR 0011
 * accepts.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const FLY_CONFIG = readFileSync(new URL("../fly.toml", import.meta.url), "utf8");
const NODE_OPTIONS = /^\[env\]$(?:\n(?!\[).*)*?\n\s*NODE_OPTIONS\s*=\s*"([^"]+)"/m.exec(FLY_CONFIG)?.[1];
const SETTINGS = "dns.getDefaultResultOrder() + ' ' + net.getDefaultAutoSelectFamily()";

void it("the service prefers IPv4, and a slow connection does not fall back to IPv6", () => {
  const settings = execFileSync(process.execPath, ["-p", SETTINGS], { env: { NODE_OPTIONS }, encoding: "utf8" });
  assert.equal(settings.trim(), "ipv4first false");
});
