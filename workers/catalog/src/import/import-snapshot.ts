import { parseLaunchRunId } from "../ingest/launch-works";
import { isCalendarDate } from "./snapshot-fields";
import type { CatalogPrisma } from "../db/prisma";
import type { ExportKind } from "../publish/candidate-export";
import { publicManifest, type PublicManifest, type SnapshotSource } from "./snapshot-source";
import { sanitizeSnapshotCandidate } from "./snapshot-rows";
import { validSnapshotRows } from "./snapshot-validation";
import { neonImportActivation, type ImportActivation } from "./switch";

export type ImportKind = ExportKind;
/** One imported object: parsed rows plus the manifest metadata to verify. */
export interface ImportObject {
  kind: ImportKind;
  key: string;
  hash: string;
  sizeBytes: number;
  rows: readonly unknown[];
}

/** The validated candidate dataset built from a snapshot before activation. */
export interface ImportCandidate {
  snapshotId: string;
  sourceRunId: string;
  createdAt: string;
  objects: readonly ImportObject[];
}

/** The outcome of an import attempt. */
export type ImportResult =
  | { status: "imported"; snapshotId: string }
  | { status: "invalid"; reason: string };

type InvalidImport = Extract<ImportResult, { status: "invalid" }>;

function invalid(reason: string): InvalidImport {
  return { status: "invalid", reason };
}

/** Fully verify one immutable snapshot before opening the staging transaction. */
export async function importSnapshot(
  source: SnapshotSource,
  query: CatalogPrisma,
  activate: ImportActivation = neonImportActivation,
): Promise<ImportResult> {
  const manifest = publicManifest(await source.currentManifest());
  if (manifest === null) return invalid("missing or invalid snapshot manifest");
  if (!isSourceRunId(manifest.sourceRunId)) return invalid("snapshot missing a valid source run");
  const candidate = await loadCandidate(source, manifest);
  if ("status" in candidate) return candidate;
  if (!validSnapshotRows(candidate)) return invalid("invalid snapshot rows, references or provenance");
  if (publicManifest(await source.currentManifest())?.snapshotId !== candidate.snapshotId) return invalid("snapshot changed during import");
  const result = await activate.switchCatalog(query, sanitizeSnapshotCandidate(candidate));
  if (result === "stale") return invalid("stale snapshot");
  return { status: "imported", snapshotId: candidate.snapshotId };
}

async function loadCandidate(source: SnapshotSource, manifest: PublicManifest): Promise<ImportCandidate | InvalidImport> {
  const objects: ImportObject[] = [];
  for (const meta of manifest.objects) {
    const entry = await source.readObject(meta.key);
    if (!(entry?.body instanceof ArrayBuffer)) return invalid("snapshot objects unavailable");
    const object = await verifyObject(meta, entry.body, manifest.counts[meta.kind]);
    if ("status" in object) return object;
    objects.push(object);
  }
  const { snapshotId, sourceRunId, createdAt } = manifest;
  return { snapshotId, sourceRunId, createdAt, objects };
}

/** Verify the received bytes before decoding can normalize them. */
async function verifyObject(
  meta: PublicManifest["objects"][number], body: ArrayBuffer, count: number,
): Promise<ImportObject | InvalidImport> {
  if (body.byteLength !== meta.sizeBytes || await sha256Hex(body) !== meta.hash) {
    return invalid("snapshot hash mismatch: " + meta.key);
  }
  const rows = parseRows(body);
  if (rows === null || rows.length !== count) return invalid("invalid snapshot rows or count: " + meta.kind);
  return { ...meta, rows };
}

function parseRows(body: ArrayBuffer): readonly unknown[] | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body));
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** Only daily runs and the final launch batch can publish. */
export function isSourceRunId(value: string): boolean {
  const day = /^daily-(\d{4}-\d{2}-\d{2})$/.exec(value)?.[1];
  return day === undefined ? parseLaunchRunId(value)?.slot === "c" : isCalendarDate(day);
}

/** SHA-256 hex digest of the given bytes (must equal the manifest hash). */
async function sha256Hex(body: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", body);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
