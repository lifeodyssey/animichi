import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { isUnauthorized } from "../../api/unauthorized";
import { listSavedRoutesOptions } from "./hooks";

/** A real `Error` carrying TanStack's not-found marker (`isNotFound: true`). */
function notFoundError(): Error {
  return Object.assign(new Error("unknown route id"), notFound());
}

async function assertRouteExists(queryClient: QueryClient, routeId: string): Promise<void> {
  const { saved_routes } = await queryClient.query({ ...listSavedRoutesOptions(), staleTime: "static" });
  if (!saved_routes.some((route) => route.id === routeId)) throw notFoundError();
}

/**
 * Whether the visitor may read this route. A route is its owner's: the saved-routes
 * read is refused for a visitor with no signed-in session, and that is the page's
 * sign-in state, not an error. An unknown id is the router's 404 and any other
 * failure reaches the error page.
 */
export async function signedInAndOwns(queryClient: QueryClient, routeId: string): Promise<boolean> {
  try {
    await assertRouteExists(queryClient, routeId);
    return true;
  } catch (error) {
    if (isUnauthorized(error)) return false;
    throw error;
  }
}
