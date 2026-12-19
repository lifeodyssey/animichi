import { usersContract } from "@animichi/contract";
import { implement } from "@orpc/server";
import { getSavedRoute as getSavedRouteAction } from "./application/get-saved-route";
import type { SingleSavedRouteReader } from "./application/get-saved-route";
import { listSavedRoutes as listSavedRoutesAction } from "./application/list-saved-routes";
import { deleteSavedRoute as deleteSavedRouteAction } from "./application/delete-saved-route";
import type { DeleteSavedRouteStore } from "./application/delete-saved-route";
import type { ListSavedRoutesObserverPort, SavedRouteReader } from "./application/list-saved-routes";
import { saveSavedRouteIdempotent } from "./application/save-saved-route-idempotent";
import type { AtomicCommitStore, IdempotencyStore } from "./application/save-saved-route-idempotent";
import { saveSavedRoute as saveSavedRouteAction } from "./application/save-saved-route";
import type { SavedRouteStore } from "./application/save-saved-route";
import { NeonAtomicCommitStore } from "./adapters/neon-atomic-commit";
import { NeonIdempotencyStore } from "./adapters/neon-idempotency-store";
import { NeonSavedRouteRepo, NeonSavedRouteStore } from "./adapters/neon-saved-route-repo";
import type { UsersPrisma } from "./db/prisma";

/** Per-request dependencies: the admission `index.ts` establishes, and the request's Prisma access,
 * which `request-connection.ts` opens once the input has passed validation. */
export interface UsersContext { prisma: UsersPrisma; userId: string; idempotencyKey?: string; requestId?: string }

/** Input validation runs before every middleware, including one a router-level `.use()` adds later,
 * as oRPC's "Middlewares Order" configuration documents: the boundary's connection
 * (`request-connection.ts`) opens only for input that passed. */
const os = implement(usersContract)
  .$config({ initialInputValidationIndex: Number.NEGATIVE_INFINITY })
  .$context<UsersContext>();

/** Stateless Neon adapters bound to the per-request Prisma access. */
const reader = (context: UsersContext): SavedRouteReader & SingleSavedRouteReader => new NeonSavedRouteRepo(context.prisma);
const store = (context: UsersContext): SavedRouteStore => new NeonSavedRouteStore(context.prisma);
const idemStore = (context: UsersContext): IdempotencyStore => new NeonIdempotencyStore(context.prisma);
const atomicStore = (context: UsersContext): AtomicCommitStore => new NeonAtomicCommitStore(context.prisma);
const deleteStore = (context: UsersContext): DeleteSavedRouteStore => new NeonSavedRouteStore(context.prisma);

/** Redacted load observability: outcome, count, duration and the gateway's
 * request ID (`-` when none came with the request). Never route/actor ids. */
function listSavedRoutesObserver(requestId: string | undefined): ListSavedRoutesObserverPort {
  return {
    record: (o) => {
      console.info(
        `list-saved-routes outcome=${o.outcome} count=${String(o.count)} duration_ms=${String(o.duration_ms)}`
        + ` request_id=${requestId ?? "-"}`,
      );
    },
  };
}

const listSavedRoutes = os.listSavedRoutes.handler(async ({ context }) =>
  listSavedRoutesAction(reader(context), context.userId, { observer: listSavedRoutesObserver(context.requestId) }),
);

const getSavedRoute = os.getSavedRoute.handler(async ({ input, context }) =>
  getSavedRouteAction(reader(context), context.userId, input),
);

/** A create (no id) under an Idempotency-Key is retry-safe; an update or a
 * key-less create uses the plain create-or-update action. */
const saveSavedRoute = os.saveSavedRoute.handler(async ({ input, context }) => {
  if (input.id === undefined && context.idempotencyKey !== undefined) {
    return saveSavedRouteIdempotent(atomicStore(context), idemStore(context), context.userId, input, context.idempotencyKey);
  }
  return saveSavedRouteAction(store(context), context.userId, input);
});

const deleteSavedRoute = os.deleteSavedRoute.handler(async ({ input, context }) =>
  deleteSavedRouteAction(deleteStore(context), context.userId, input),
);

/** Users service oRPC implementation. */
export const usersRouter = {
  listSavedRoutes, getSavedRoute, saveSavedRoute, deleteSavedRoute,
};
/** Users router type. */
export type UsersRouter = typeof usersRouter;
