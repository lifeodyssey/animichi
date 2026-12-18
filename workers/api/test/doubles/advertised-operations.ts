/** The committed OpenAPI documents as the edge reachability tests read them. */
import { readFileSync } from "node:fs";
import { URL, fileURLToPath } from "node:url";

const PACKAGE_DIR = fileURLToPath(new URL("../../../../packages/contract", import.meta.url));
const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

export interface AdvertisedOperation {
  readonly method: string;
  readonly path: string;
  /** The committed `x-runtime` marker, when the document declares one. */
  readonly runtime: string | undefined;
}

interface AdvertisedDocument {
  readonly paths: Record<string, Record<string, Record<string, unknown>>>;
}

export function readAdvertisedDocument(filename: string): AdvertisedDocument {
  return JSON.parse(readFileSync(`${PACKAGE_DIR}/${filename}`, "utf8")) as AdvertisedDocument;
}

function runtimeMarker(operation: Record<string, unknown>): string | undefined {
  const marker = operation["x-runtime"];
  return typeof marker === "string" ? marker : undefined;
}

export function advertisedOperations(document: AdvertisedDocument): AdvertisedOperation[] {
  const result: AdvertisedOperation[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of Object.keys(item).filter((key) => HTTP_METHODS.has(key))) {
      result.push({ method: method.toUpperCase(), path, runtime: runtimeMarker(item[method] ?? {}) });
    }
  }
  return result;
}

/** Concrete values for the route parameters the Documents advertise. */
const CONCRETE_PARAMS: Readonly<Record<string, string>> = {
  id: "00000000-0000-4000-8000-00000000000a",
};

/** Substitute every `{param}` segment with a concrete value its contract accepts. */
export function concretePath(path: string): string {
  return path.replace(/\{([^}]+)\}/g, (_match, name: string) => CONCRETE_PARAMS[name] ?? "test");
}

export function authed(): Promise<{ ok: true; userId: string; userType: "human" }> {
  return Promise.resolve({ ok: true, userId: "u1", userType: "human" } as const);
}
