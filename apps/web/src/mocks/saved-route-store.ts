import { ListSavedRoutesResult, SavedRoute, type SavedRoute as SavedRouteType } from "@animichi/contract";
import { mockSavedRoutes } from "./data";
import { readMockSessionValue, writeMockSessionValue } from "../lib/dev-mock-session-storage";

export const MOCK_SAVED_ROUTES_KEY = "animichi.mock-saved-routes.v1";

interface IdempotentCreate {
  readonly fingerprint: string;
  readonly route: SavedRouteType;
}

interface SavedRouteIdempotency {
  readonly key?: string | undefined;
  readonly fingerprint: string;
}

export interface MockSavedRouteStore {
  routes: SavedRouteType[];
  readonly creates: Record<string, IdempotentCreate>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function copyRoute(route: SavedRouteType): SavedRouteType {
  return { ...route, point_ids: [...route.point_ids] };
}

function seedStore(): MockSavedRouteStore {
  return { routes: mockSavedRoutes.map(copyRoute), creates: {} };
}

function isCreate(value: unknown): value is IdempotentCreate {
  return isRecord(value) && typeof value.fingerprint === "string" && SavedRoute.safeParse(value.route).success;
}

function parseRoutes(value: unknown): SavedRouteType[] | undefined {
  if (!Array.isArray(value) || !ListSavedRoutesResult.safeParse({ saved_routes: value }).success) return undefined;
  return (value as SavedRouteType[]).map(copyRoute);
}

function parseCreates(value: unknown): Record<string, IdempotentCreate> | undefined {
  if (!isRecord(value) || !Object.values(value).every(isCreate)) return undefined;
  return value as Record<string, IdempotentCreate>;
}

function readStoreValue(value: unknown): MockSavedRouteStore | undefined {
  if (!isRecord(value)) return undefined;
  const routes = parseRoutes(value.routes), creates = parseCreates(value.creates);
  return routes === undefined || creates === undefined ? undefined : { routes, creates };
}

function parseStore(raw: string | null): MockSavedRouteStore | undefined {
  if (raw === null) return undefined;
  try {
    return readStoreValue(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function readStore(): MockSavedRouteStore {
  return parseStore(readMockSessionValue(MOCK_SAVED_ROUTES_KEY)) ?? seedStore();
}

function writeStore(store: MockSavedRouteStore): void {
  writeMockSessionValue(MOCK_SAVED_ROUTES_KEY, JSON.stringify(store));
}

export function listMockSavedRoutes(): SavedRouteType[] {
  const store = readStore();
  writeStore(store);
  return store.routes.map(copyRoute);
}

function replayCreate(existing: IdempotentCreate, fingerprint: string): SavedRouteType | "conflict" {
  return existing.fingerprint === fingerprint ? copyRoute(existing.route) : "conflict";
}

function addCreate(store: MockSavedRouteStore, route: SavedRouteType, idempotency: SavedRouteIdempotency): void {
  store.routes = [copyRoute(route), ...store.routes];
  if (idempotency.key !== undefined) store.creates[idempotency.key] = { fingerprint: idempotency.fingerprint, route: copyRoute(route) };
}

export function insertMockSavedRoute(route: SavedRouteType, idempotency: SavedRouteIdempotency): SavedRouteType | "conflict" {
  const store = readStore();
  const existing = idempotency.key === undefined ? undefined : store.creates[idempotency.key];
  if (existing !== undefined) return replayCreate(existing, idempotency.fingerprint);
  addCreate(store, route, idempotency);
  writeStore(store);
  return copyRoute(route);
}

export function updateMockSavedRoute(route: SavedRouteType): SavedRouteType | undefined {
  const store = readStore();
  if (!store.routes.some((existing) => existing.id === route.id)) return undefined;
  store.routes = [copyRoute(route), ...store.routes.filter((existing) => existing.id !== route.id)];
  writeStore(store);
  return copyRoute(route);
}

export function deleteMockSavedRoute(id: string): boolean {
  const store = readStore();
  if (!store.routes.some((route) => route.id === id)) return false;
  store.routes = store.routes.filter((route) => route.id !== id);
  writeStore(store);
  return true;
}
