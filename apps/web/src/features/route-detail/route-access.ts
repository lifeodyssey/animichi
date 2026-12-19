import { GetSavedRouteInput, type SavedRoute } from "@animichi/contract";
import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { isUnauthorized, statusOf } from "../../api/unauthorized";
import { getAuthToken } from "../../lib/auth/auth-session";
import { getSavedRouteOptions, listSavedRoutesOptions, planItineraryOptions } from "./hooks";

/** A real `Error` carrying TanStack's not-found marker (`isNotFound: true`). */
function notFoundError(): Error {
  return Object.assign(new Error("unknown route id"), notFound());
}

function errorCodeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code: unknown = (error as Record<string, unknown>).code;
  return typeof code === "string" ? code : undefined;
}

function isMissingRoute(error: unknown): boolean {
  return statusOf(error) === 404 || errorCodeOf(error) === "SAVED_ROUTE_NOT_OWNED";
}

function cachedOwnedRoute(queryClient: QueryClient, routeId: string): SavedRoute | undefined {
  const cached = queryClient.getQueryData(listSavedRoutesOptions().queryKey);
  return cached?.saved_routes.find((route) => route.id === routeId);
}

function queryRoute(queryClient: QueryClient, routeId: string): Promise<SavedRoute> {
  return queryClient.query({ ...getSavedRouteOptions(routeId), staleTime: "static" });
}

function queryItinerary(queryClient: QueryClient, pointIds: readonly string[]) {
  return queryClient.query({ ...planItineraryOptions(pointIds), staleTime: "static" });
}

async function loadRouteAndItinerary(queryClient: QueryClient, routeId: string): Promise<void> {
  const cached = cachedOwnedRoute(queryClient, routeId);
  if (cached !== undefined) {
    await Promise.all([queryRoute(queryClient, routeId), queryItinerary(queryClient, cached.point_ids)]);
    return;
  }
  const route = await queryRoute(queryClient, routeId);
  await queryItinerary(queryClient, route.point_ids);
}

function handleAccessError(error: unknown): boolean {
  if (isMissingRoute(error)) throw notFoundError();
  if (isUnauthorized(error)) return false;
  throw error;
}

/**
 * Whether the visitor may read this route. A route is its owner's: the read is
 * refused for a visitor with no signed-in session, and that is the page's
 * sign-in state, not an error. An unknown or unowned id is the router's 404
 * and any other failure reaches the error page.
 */
export async function signedInAndOwns(queryClient: QueryClient, routeId: string): Promise<boolean> {
  if (__ANIMICHI_DEV_MOCK__ && !(await getAuthToken())) return false;
  if (!GetSavedRouteInput.safeParse({ id: routeId }).success) throw notFoundError();
  try {
    await loadRouteAndItinerary(queryClient, routeId);
    return true;
  } catch (error) {
    return handleAccessError(error);
  }
}
