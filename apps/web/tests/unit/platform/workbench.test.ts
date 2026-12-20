import { createMemoryWorkbenchGateway } from "../../../src/platform/workbench/memory";
import { createEdgeHttpWorkbenchGateway } from "../../../src/platform/workbench/edge-http";
import { createFakeEdgeFetch } from "./_fake-edge-fetch";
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
defineWorkbenchContract("edge-http workbench", () => {
  const memory = memoryWorkbench();
  return createEdgeHttpWorkbenchGateway({ baseUrl: "https://edge.test", fetchImpl: createFakeEdgeFetch(memory) });
});
