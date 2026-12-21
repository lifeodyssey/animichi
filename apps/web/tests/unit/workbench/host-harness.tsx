/**
 * Shared harness for the `/chat` workbench host tests: one renderHost over
 * the in-memory gateway, the flush helpers, the bridge capture, and the
 * streaming-gateway override whose `send` actually streams response parts
 * back into the SAME transport — the honest simulation of the edge's SSE
 * turn, which the plain memory gateway does not model.
 */

import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import type { SessionStreamPartV2 } from "@animichi/contract";
import { AgentBridgeHost, type AgentBridgeHostProps, type WorkbenchAgentBridge } from "../../../src/components/workbench/AgentBridgeHost";
import { workbenchCopyFor } from "../../../src/components/workbench/workbench-copy";
import type { ItinerarySession } from "../../../src/features/itinerary-session/contract";
import { createItinerarySession } from "../../../src/features/itinerary-session/session";
import type { SessionStreamTransport, V4RuntimePorts } from "../../../src/platform/ports";
import { createMemoryWorkbenchGateway, type MemoryWorkbenchGateway, type MemoryWorkbenchOptions } from "../../../src/platform/workbench/memory";
import { DRAFT, SEED, makeRuntime } from "../itinerary-session/fixtures";

export interface HostHarness {
  readonly session: ItinerarySession;
  readonly workbench: MemoryWorkbenchGateway;
  readonly ports: V4RuntimePorts;
  readonly bridge: { current: WorkbenchAgentBridge | undefined };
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

export function renderHost(options?: MemoryWorkbenchOptions & { magicLink?: (email: string) => Promise<void>; onBridgeReady?: (bridge: WorkbenchAgentBridge) => void; unseeded?: boolean }): HostHarness {
  const { magicLink, onBridgeReady, unseeded, ...gatewayOptions } = options ?? {};
  const workbench = createMemoryWorkbenchGateway({ draft: DRAFT, authStatus: { status: "signed_in", accountId: "u1" }, ...gatewayOptions });
  const runtime = makeRuntime();
  const ports = { ...runtime.ports, workbench };
  const seed = unseeded === true ? undefined : SEED;
  const session = createItinerarySession({ sessionId: "s-1", ports, seed, deviceId: "dev-1" });
  const capture = captureBridge();
  render(<AgentBridgeHost {...hostProps({ session, ports }, { magicLink, onBridgeReady: onBridgeReady ?? capture.ready })} />);
  return { session, workbench, ports, bridge: capture };
}

export async function runBridge(bridge: { current: WorkbenchAgentBridge | undefined }, action: string, args: readonly unknown[]): Promise<Awaited<ReturnType<WorkbenchAgentBridge["act"]>>> {
  let verdict: Awaited<ReturnType<WorkbenchAgentBridge["act"]>> | undefined;
  await act(async () => {
    verdict = await bridge.current?.act({ steps: [{ ref: "Agent bridge", action, args: [...args] }] });
  });
  if (verdict === undefined) throw new Error("bridge never settled");
  return verdict;
}

/* A pull queue for stream parts: consumers await the next part, producers
 * (`send`) push response parts in, `close` ends the iteration. */
function partQueue() {
  const buffered: SessionStreamPartV2[] = [];
  const waiting: ((part: SessionStreamPartV2 | undefined) => void)[] = [];
  let closed = false;
  const next = (): Promise<SessionStreamPartV2 | undefined> => new Promise((resolve) => {
    const part = buffered.shift();
    if (part !== undefined) { resolve(part); return; }
    if (closed) { resolve(undefined); return; }
    waiting.push(resolve);
  });
  const push = (part: SessionStreamPartV2): void => {
    const waiter = waiting.shift();
    if (waiter !== undefined) waiter(part);
    else buffered.push(part);
  };
  const close = (): void => {
    closed = true;
    for (const waiter of waiting.splice(0)) waiter(undefined);
  };
  return { next, push, close };
}

async function* iterateParts(queue: ReturnType<typeof partQueue>): AsyncGenerator<SessionStreamPartV2> {
  for (;;) {
    const part = await queue.next();
    if (part === undefined) return;
    yield part;
  }
}

/* A streaming transport whose `send` publishes the configured parts back
 * into the SAME parts iterable the Session consumes — the edge's real SSE
 * shape: one transport, both directions. */
export function responsiveTransport(parts: readonly SessionStreamPartV2[], sent: string[]): SessionStreamTransport {
  const queue = partQueue();
  return {
    parts: iterateParts(queue),
    send: (text) => { sent.push(text); for (const part of parts) queue.push(part); return Promise.resolve(); },
    close: () => { queue.close(); },
  };
}

export function streamingGatewayOf(base: MemoryWorkbenchGateway, parts: readonly SessionStreamPartV2[]): MemoryWorkbenchGateway {
  const sent = base.sentMessages;
  return Object.create(base, {
    openSessionStream: { value: () => Promise.resolve(responsiveTransport(parts, sent)) },
  }) as MemoryWorkbenchGateway;
}

export function renderElement(element: ReactElement): void {
  render(element);
}
