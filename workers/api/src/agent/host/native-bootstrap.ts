import { requireOperationTools } from "./operation-tool-settings.ts";
import { nativeClient } from "../../native-client.ts";
import { NeonSessionRepo } from "@animichi/pi-session-neon";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { Session, SessionMetadata } from "@earendil-works/pi-agent-core/harness/session";
import { createCatalogClient } from "@animichi/agent/tools";
import type { Env } from "../../env.ts";
import type { UserSpend } from "../admission/user-spend.ts";
import { nativeHostModels } from "./native-models.ts";
import { requireToolAuthority } from "./native-authority.ts";
import { NATIVE_AGENT_OPTIONS } from "@animichi/agent";
import { KeyRedactingStorage } from "./key-redacting-storage.ts";
import { OperationCredentials } from "./operation-credentials.ts";

async function readSecret(value: { get(): Promise<string> } | string | undefined) {
  return typeof value === "string" ? value : await value?.get();
}

/** An amount of US dollars from the environment: unset falls back to its default, and a negative
 * or a non-number refuses to boot rather than metering against a value nobody configured. */
function dollars(value: string | undefined, fallback: number, name: string) {
  const amount = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(amount) || amount < 0) throw new Error(`${name} is invalid`);
  return amount;
}

function userSpend(env: Env): UserSpend {
  return { dailyBudget: dollars(env.AUTH_DAILY_COST_BUDGET_USD, 10, "User daily budget"), turnReserve: dollars(env.AUTH_TURN_COST_RESERVE_USD, 0.1, "User turn reserve") };
}

/** One DO incarnation owns these direct native resources; no module-global socket or alternate store. Every session it
 * opens commits through a store that redacts the BYOK keys its credentials still hold. */
export async function bootstrapNativeSession(env: Env, id: string, context: Context) {
  const url = await readSecret(env.AGENT_SVC_DATABASE_URL);
  if (!url) throw new Error("The native agent database is not configured");
  const db = await nativeClient(url);
  try {
    const server = await nativeHostModels(await readSecret(env.MIMO_API_KEY));
    const credentials = new OperationCredentials();
    const repo = new NeonSessionRepo(db, { decorateStorage: (storage) => new KeyRedactingStorage(storage, () => credentials.literals()) });
    const row = await db.orm.public.PiSession.where({ id }).first();
    const created = row ? undefined : await repo.create({ id }, context);
    const metadata = created?.metadata ?? row?.metadata as unknown as SessionMetadata;
    await created?.close(context);
    const budget = dollars(env.ANON_DAILY_COST_BUDGET_USD, 5, "Anonymous daily budget");
    const compose = (session: Session) => ({ models: server.models, model: server.model, ...NATIVE_AGENT_OPTIONS,
      toolContext: (toolsContext: Context) => ({ session, branch: "main", ...requireOperationTools(toolsContext),
        catalog: createCatalogClient((request) => env.CATALOG.fetch(request)),
        assertAuthorized: (operationId: string, toolsContext: Context) => requireToolAuthority(db, id, operationId, budget, toolsContext),
        reserveToolUsage: (_invocationId: string, toolsContext: Context, operationId: string) => requireToolAuthority(db, id, operationId, budget, toolsContext) }) });
    return { db, repo, metadata, compose, server, budget, userSpend: userSpend(env), credentials };
  } catch (error) { await db.close(); throw error; }
}
export type NativeSessionResources = Awaited<ReturnType<typeof bootstrapNativeSession>>;
