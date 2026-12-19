import type { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { isUnauthorized } from "../../api/unauthorized";
import { getAuthToken } from "../../lib/auth/auth-session";
import { listSavedRoutesOptions } from "./hooks";

/** A real `Error` carrying TanStack's not-found marker (`isNotFound: true`). */
function notFoundError(): Error {
  return Object.assign(new Error("unknown route id"), notFound());
}

export type RouteAccess =
  | { readonly signedIn: true; readonly routeTitle: string }
  | { readonly signedIn: false; readonly routeTitle?: undefined };

async function findOwnedRouteTitle(queryClient: QueryClient, routeId: string): Promise<string> {
  const { saved_routes } = await queryClient.query({ ...listSavedRoutesOptions(), staleTime: "static" });
  const match = saved_routes.find((route) => route.id === routeId);
  if (!match) throw notFoundError();
  return match.title;
}

/**
 * Whether the visitor may read this route, plus its title when owned. A route
 * is its owner's: the saved-routes read is refused for a visitor with no
 * signed-in session, and that is the page's sign-in state, not an error. An
 * unknown id is the router's 404 and any other failure reaches the error page.
 */
export async function signedInAndOwns(queryClient: QueryClient, routeId: string): Promise<RouteAccess> {
  // Dev mock only: signed-out tabs answer locally so no offline request fails
  // in the browser console; the handler still returns the contract 401.
  if (__ANIMICHI_DEV_MOCK__ && !(await getAuthToken())) return { signedIn: false };
  try {
    return { signedIn: true, routeTitle: await findOwnedRouteTitle(queryClient, routeId) };
  } catch (error) {
    if (isUnauthorized(error)) return { signedIn: false };
    throw error;
  }
}
