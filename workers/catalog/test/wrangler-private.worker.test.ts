import { describe, expect, it } from "vitest";
import { runtimeEnvironment } from "../src/operational-config";
// `?raw` inlines the file at transform time, so by the time this runs inside
// workerd the config is just a string constant — no filesystem is touched.
//
// AGENTS.md routes "filesystem parity checks" to the *.integration.test.ts Node pool.
// That rule exists because the worker pool's filesystem is sandboxed, which
// does not apply to a transform-time inline; and following it here would be
// actively harmful — the Docker-backed integration lane runs only on
// pull_request and merge_group, never on a push to main (#1655), so after the
// merge that needs it this guard would not run at all. A guard that does not run
// is not a guard.
import toml from "../wrangler.toml?raw";

// catalog must have no public host. Two independent defaults would give it
// one, and both were live:
//
//   workers_dev  — catalog declares no `routes`, and wrangler resolves
//                  `defaultWorkersDev = routes.length === 0`, so leaving the
//                  key out publishes the Worker.
//   preview_urls — leaving the key out sends no `previews_enabled` at all, so
//                  the server keeps Cloudflare's enabled-by-default state: a
//                  public URL per deployed version, with real bindings.
//
// Not hypothetical. `catalog-staging.<account>.workers.dev` was answering
// unauthenticated requests with real data.
//
// Do NOT cite workers/api/app.ts's "no /catalog/* route — catalog is private"
// comment as the authority here: seventeen lines below it the same file
// registers `/catalog/public/anime-overview/:bangumiId`. The reachability
// story is what this file asserts, not what any comment claims.
//
// Parsing here is deliberately line-based rather than via a TOML library: the
// point is to assert on the file a human edits, and adding a parser dependency
// to guard three lines is a worse trade than a strict reader that fails loudly
// on anything it does not understand.

interface Section {
  name: string;
  lines: string[];
}

// A sub-table ([env.staging.vars], [[env.staging.r2_buckets]]) ends the
// environment's own key list; keys after it belong to the sub-table, which is
// named by its header line, so `environments` never takes it for one.
const nameOf = (line: string): string | null => {
  const header = /^\[(env\.[A-Za-z0-9_-]+)\]$/.exec(line);
  if (header?.[1]) return header[1];
  return line.startsWith("[") ? line : null;
};

const sections = (toml: string): Section[] => {
  let current: Section = { name: "top-level", lines: [] };
  const out: Section[] = [current];
  for (const line of contentLines(toml)) {
    const opened = nameOf(line);
    if (opened === null) current.lines.push(line);
    else out.push((current = { name: opened, lines: [] }));
  }
  return out;
};

const contentLines = (toml: string): string[] =>
  toml.split("\n").map((raw) => raw.trim()).filter((line) => !line.startsWith("#"));

const environments = (toml: string): Section[] =>
  sections(toml).filter((s) => s.name === "top-level" || /^env\.[A-Za-z0-9_-]+$/.test(s.name));

/** Every `crons = ...` line declared under one named table, in file order. */
const cronDeclarations = (toml: string, table: string): string[] =>
  sections(toml)
    .filter((section) => section.name === table)
    .flatMap((section) => section.lines.filter((line) => line.startsWith("crons =")));

/** The `ENVIRONMENT` an environment's own vars table declares, or undefined when it declares none. */
const declaredEnvironment = (toml: string, environment: string): string | undefined =>
  sections(toml)
    .find((s) => s.name === `[env.${environment}.vars]`)
    ?.lines.map((line) => /^ENVIRONMENT = "([^"]*)"$/.exec(line)?.[1])
    .find((value) => value !== undefined);

// Both keys are `inheritable` in wrangler (4.112 cli.js:35080 / :35088), so the
// top-level value alone would suffice. Asserting per environment anyway is the
// policy: a reader deciding whether an environment is private should not have
// to know wrangler's inheritance rules to answer it.
//
// There is no exception: every declared deployment environment is private.
const PRIVACY: Record<string, string[]> = {
  "top-level": ["workers_dev = false", "preview_urls = false"],
  "env.staging": ["workers_dev = false", "preview_urls = false"],
  "env.production": ["workers_dev = false", "preview_urls = false"],
};

describe("catalog has no public host", () => {
  it("declares no routes, so workers_dev cannot be left to its default", () => {
    expect(toml).not.toMatch(/^\s*routes\s*=/m);
  });

  // Per-environment schedules (issues #1016/#1229): production keeps its
  // three ingest crons; staging declares import plus pending drain;
  // development (top-level) declares none. Keep in sync with cron-config.ts.
  // Asserted per named triggers table rather than by whole-file split counts:
  // swapping staging's and production's crons keeps every count unchanged.
  it("declares the three ingest schedules under production's triggers table", () => {
    expect(cronDeclarations(toml, "[env.production.triggers]"))
      .toEqual(['crons = ["0 4 * * *", "0 6 * * *", "17 * * * *"]']);
  });

  it("declares import and pending drain crons under staging's triggers table", () => {
    expect(cronDeclarations(toml, "[env.staging.triggers]"))
      .toEqual(['crons = ["0 3 * * *", "37 * * * *"]']);
  });

  it("declares no crons under the development triggers table", () => {
    expect(cronDeclarations(toml, "[triggers]")).toEqual(["crons = []"]);
  });

  it("declares crons only in the three environment triggers tables", () => {
    const tables = sections(toml)
      .filter((section) => section.lines.some((line) => line.startsWith("crons =")))
      .map((section) => section.name);
    expect(tables.sort()).toEqual(["[env.production.triggers]", "[env.staging.triggers]", "[triggers]"]);
  });

  it("does not bind PROD_SNAPSHOT while production catalog is undeployed", () => {
    // wrangler 10143: service bindings require the target Worker to exist.
    // Production `catalog` has never been deployed (apply frozen). Live
    // [[env.staging.services]] therefore blocks staging deploy (#1148).
    // snapshotSourceFor already falls back to SNAPSHOT_BUCKET.
    const live = contentLines(toml).join("\n");
    expect(live).not.toContain("[[env.staging.services]]");
    expect(live).not.toContain('binding = "PROD_SNAPSHOT"');
  });

  it.each(Object.entries(PRIVACY))("%s declares %s", (name, expected) => {
    const section = environments(toml).find((s) => s.name === name);
    expect(section?.lines).toEqual(expect.arrayContaining(expected));
  });

  // AC2: without `entrypoint`, PROD_SNAPSHOT binds to the worker default
  // export (a plain fetch/scheduled Fetcher) which has no
  // currentManifest()/readObject() - the staging import would throw at runtime.
  it("keeps the PROD_SNAPSHOT restore lines commented until Worker catalog exists", () => {
    expect(toml).toContain("# [[env.staging.services]]");
    expect(toml).toContain('# binding = "PROD_SNAPSHOT"');
    expect(toml).toContain('# service = "catalog"');
    expect(toml).toContain('# entrypoint = "SnapshotReadEntrypoint"');
  });

  it("finds exactly the environments the file declares", () => {
    // Guards the parser and the table together: a new [env.X] that nobody adds
    // to PRIVACY fails here rather than being silently skipped by it.each.
    expect(environments(toml).map((s) => s.name)).toEqual(Object.keys(PRIVACY));
  });
});

// The Server-Timing gate (`src/server-timing.ts`) and the cron guards read
// ENVIRONMENT through `runtimeEnvironment`, which fails closed: a value it does
// not read as the environment's own name turns that environment's guarded work
// off without an error. On staging that is the gate and the import, and the CD
// probe would log the header as `none` and pass; on production it is the
// ingest crons and the pending drain. CD deploys each as a named environment
// (`wrangler deploy --env <name>`, `.github/scripts/release/publish-services.sh`),
// and wrangler does not inherit `vars` into one (its config-schema.json), so
// each value is the one the environment's own table declares, or none.
describe("catalog's deployed environments", () => {
  it.each(["staging", "production"] as const)(
    "env.%s declares an ENVIRONMENT that runtimeEnvironment reads as its own name",
    (environment) => {
      const declared = declaredEnvironment(toml, environment);
      expect(runtimeEnvironment(declared), `[env.${environment}.vars] declares ENVIRONMENT ${String(declared)}`)
        .toBe(environment);
    },
  );
});
