import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { createRealWorkerEdge } from "./_real-worker-edge";
import { TEST_DRAFT, TEST_STREAM_PARTS } from "./fixtures";
import { defineWorkbenchContract } from "./workbench-contract";

const NOW = 1_800_000_000_000;

function memoryWorkbench() {
  return createMemoryWorkbenchGateway({
    draft: TEST_DRAFT,
    streamParts: TEST_STREAM_PARTS,
    authStatus: { status: "signed_in", accountId: "u1" },
    now: () => NOW,
  });
}

defineWorkbenchContract("memory workbench", () => memoryWorkbench());
defineWorkbenchContract("edge-http workbench over the real workers/api v2 handler", () => {
  const edge = createRealWorkerEdge({ draft: TEST_DRAFT });
  return createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: edge.fetchImpl });
});
