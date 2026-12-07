import { requireOperationTools } from "./operation-tool-settings.ts";
import { nativeClient } from "../../native-client.ts";
import { NeonSessionRepo } from "@animichi/pi-session-neon";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { Session, SessionMetadata } from "@earendil-works/pi-agent-core/harness/session";
import { createCatalogClient } from "@animichi/agent/tools";
import type { Env } from "../../env.ts";
import { nativeHostModels } from "./native-models.ts";
import { requireToolAuthority } from "./native-authority.ts";
import { NATIVE_AGENT_OPTIONS } from "@animichi/agent";
import { KeyRedactingStorage } from "./key-redacting-storage.ts";
import { OperationCredentials } from "./operation-credentials.ts";

async function readSecret(value: { get(): Promise<string> } | string | undefined) {
  return typeof value === "string" ? value : await value?.get();
}

/** One payer's daily spend ceiling as a plain number: unset falls back to the class
 * default, anything non-finite or negative refuses to boot rather than metering
 * against a value nobody configured. */
function dailyBudget(value: string | undefined, fallback: number, name: string) {
  const budget = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(budget) || budget < 0) throw new Error(`${name} daily budget is invalid`);
  return budget;
}

export function anonymousDailyBudget(value: string | undefined) {
  return dailyBudget(value, 5, "Anonymous");
}

export function userDailyBudget(value: string | undefined) {
  return dailyBudget(value, 10, "User");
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
    const budgets = { anon: anonymousDailyBudget(env.ANON_DAILY_COST_BUDGET_USD), user: userDailyBudget(env.AUTH_DAILY_COST_BUDGET_USD) };
    const compose = (session: Session) => ({ models: server.models, model: server.model, ...NATIVE_AGENT_OPTIONS,
      toolContext: (toolsContext: Context) => ({ session, branch: "main", ...requireOperationTools(toolsContext),
        catalog: createCatalogClient((request) => env.CATALOG.fetch(request)),
        assertAuthorized: (operationId: string, toolsContext: Context) => requireToolAuthority(db, id, operationId, budgets, toolsContext),
        reserveToolUsage: (_invocationId: string, toolsContext: Context, operationId: string) => requireToolAuthority(db, id, operationId, budgets, toolsContext) }) });
    return { db, repo, metadata, compose, server, budgets, credentials };
  } catch (error) { await db.close(); throw error; }
}
export type NativeSessionResources = Awaited<ReturnType<typeof bootstrapNativeSession>>;
