/**
 * Shared harness for the `/chat` workbench host tests: one renderHost over
 * the in-memory gateway, the flush helpers, the bridge capture, and the
 * streaming-gateway override whose `send` actually streams response parts
 * back into the SAME transport — the honest simulation of the edge's SSE
 * turn, which the plain memory gateway does not model.
 */

import { act, render, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { AgentBridgeHost, type AgentBridgeHostProps, type WorkbenchAgentBridge } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import type { ItinerarySession } from "../../../src/features/itinerary-session/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { V4RuntimePorts } from "../../../src/platform/ports";
import { createMemoryWorkbenchGateway, type MemoryWorkbenchGateway, type MemoryWorkbenchOptions } from "../../../src/platform/workbench/memory";
import { DRAFT, SEED, makeRuntime, streamingGatewayOf } from "../itinerary-session/fixtures";

export { streamingGatewayOf };

export interface HostHarness {
  readonly session: ItinerarySession;
  readonly workbench: MemoryWorkbenchGateway;
  readonly ports: V4RuntimePorts;
  readonly bridge: { current: WorkbenchAgentBridge | undefined };
  readonly unmount: () => void;
}

export async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); });
}

export function firstOf(nodes: readonly HTMLElement[]): HTMLElement {
  const first = nodes[0];
  if (first === undefined) throw new Error("expected at least one element");
  return first;
}

export function captureBridge(): { current: WorkbenchAgentBridge | undefined; ready: (bridge: WorkbenchAgentBridge) => void } {
  const capture: { current: WorkbenchAgentBridge | undefined; ready: (bridge: WorkbenchAgentBridge) => void } = {
    current: undefined,
    ready: (bridge) => { capture.current = bridge; },
  };
  return capture;
}

export function hostProps(harness: { session: ItinerarySession; ports: V4RuntimePorts }, overrides?: Partial<AgentBridgeHostProps>): AgentBridgeHostProps {
  return {
    copy: workbenchCopyFor("en"),
    session: harness.session,
    ports: harness.ports,
    magicLink: () => Promise.resolve(),
    ...overrides,
  };
}

export function renderHost(options?: MemoryWorkbenchOptions & { magicLink?: (email: string) => Promise<void>; onBridgeReady?: (bridge: WorkbenchAgentBridge) => void; unseeded?: boolean; initialUserMessage?: string; gatewayExtra?: Partial<MemoryWorkbenchGateway>; gatewayWrap?: (base: MemoryWorkbenchGateway, answers: readonly (readonly import("@animichi/contract").SessionStreamPartV2[])[]) => MemoryWorkbenchGateway; answers?: readonly (readonly import("@animichi/contract").SessionStreamPartV2[])[] }): HostHarness {
  const { magicLink, onBridgeReady, unseeded, gatewayWrap, answers, initialUserMessage, gatewayExtra, ...gatewayOptions } = options ?? {};
  let workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_in", accountId: "u1" }, ...gatewayOptions });
  if (gatewayExtra !== undefined) workbench = Object.assign(Object.create(Object.getPrototypeOf(workbench) as object) as MemoryWorkbenchGateway, workbench, gatewayExtra);
  if (gatewayWrap !== undefined) workbench = gatewayWrap(workbench, answers ?? []);
  const runtime = makeRuntime();
  const ports = { ...runtime.ports, workbench };
  const seed = unseeded === true ? undefined : SEED;
  const session = createItinerarySession({ sessionId: "s-1", ports, seed, deviceId: "dev-1" });
  const capture = captureBridge();
  const rendered = render(<AgentBridgeHost {...hostProps({ session, ports }, { magicLink, onBridgeReady: onBridgeReady ?? capture.ready, ...(initialUserMessage === undefined ? {} : { initialUserMessage }) })} />);
  return { session, workbench, ports, bridge: capture, unmount: () => { rendered.unmount(); } };
}

export async function runBridge(bridge: { current: WorkbenchAgentBridge | undefined }, action: string, args: readonly unknown[]): Promise<Awaited<ReturnType<WorkbenchAgentBridge["act"]>>> {
  /* The bridge module loads on demand in production, so the first act of a
   * mount must wait for the agent instance to be handed over. */
  await waitFor(() => { if (bridge.current === undefined) throw new Error("bridge not ready yet"); });
  let verdict: Awaited<ReturnType<WorkbenchAgentBridge["act"]>> | undefined;
  await act(async () => {
    verdict = await bridge.current?.act({ steps: [{ ref: "Agent bridge", action, args: [...args] }] });
  });
  if (verdict === undefined) throw new Error("bridge never settled");
  return verdict;
}

export function renderElement(element: ReactElement): void {
  render(element);
}
