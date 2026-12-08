import { SELECTION_ENTRY, selectionEntryProjector } from "./selection-entry.ts";
import { AgentHarness, type AgentHarnessOptions } from "@earendil-works/pi-agent-core";
import type { Context } from "@earendil-works/pi-agent-core/harness/context";
import type { PilgrimageToolContext } from "./tools.ts";
import { NATIVE_TOOLS } from "./native-tools.ts";
import { installContextHooks } from "./native-context-hooks.ts";

export {
  assertPrefixPinned, assertPrefixStable, pinnedPrefixDrift, prefixDrift, requestPrefixOf, serializePrefix,
  type RequestPrefix,
} from "./native-request-prefix.ts";
export { renderWebResults } from "./rendered-web-results.ts";

/** Shared production/eval composition. The caller retains the SDK's native lifecycle and hooks. */
export async function createPilgrimageHarness(options: Omit<AgentHarnessOptions<PilgrimageToolContext>, "tools">, context: Context) {
  const created = await AgentHarness.create({ ...options, entryProjectors: { ...options.entryProjectors, [SELECTION_ENTRY]: selectionEntryProjector }, tools: [...NATIVE_TOOLS] }, context);
  installContextHooks(created.harness, options.session, options.toolContext);
  return created;
}
