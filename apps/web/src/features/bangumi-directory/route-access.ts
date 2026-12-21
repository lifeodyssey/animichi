/**
 * The access probe of `/routes/$routeId`: whether the visitor may read this
 * route. A route is its owner's — the saved-routes read is refused for a
 * visitor with no signed-in session, which is the page's sign-in wall, not
 * an error. An unknown id is the router's 404 and any other failure reaches
 * the error page. Dev-mock tabs answer locally so no offline request fails
 * in the browser console; the handler still returns the contract 401.
 */

import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { listSavedRoutesOptions } from "../../api/hooks/use-bangumi-directory";
import { isUnauthorized } from "../../api/unauthorized";
import { getAuthToken } from "../../lib/auth/auth-session";

function notFoundError(): Error {
  return Object.assign(new Error("unknown route id"), notFound());
}

async function assertRouteExists(queryClient: QueryClient, routeId: string): Promise<void> {
  const { saved_routes } = await queryClient.query({ ...listSavedRoutesOptions(), staleTime: "static" });
  if (!saved_routes.some((route) => route.id === routeId)) throw notFoundError();
}

/** Whether the visitor may read this route (see the module header). The
 * dev-mock flag is passed in rather than read off the compile-time constant
 * so both halves of the rule are executable test data. */
export async function isRouteSignedInAndOwned(queryClient: QueryClient, routeId: string, devMockActive = false): Promise<boolean> {
  if (devMockActive && !(await getAuthToken())) return false;
  try {
    await assertRouteExists(queryClient, routeId);
    return true;
  } catch (error) {
    if (isUnauthorized(error)) return false;
    throw error;
  }
}
