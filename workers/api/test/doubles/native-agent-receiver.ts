import type { AgentTurnTier, TurnIdentity } from "../../src/gateway/agent-turn.ts";

export interface NativeAgentCall {
  request: Request;
  identity: TurnIdentity;
  handler: "chat" | "probe" | "transcript" | "stream" | "list";
  sessionId?: string;
}

/** Captures the authenticated gateway seam; it does not simulate a business admission writer. */
export function nativeAgentReceiver(calls: NativeAgentCall[] = [], response = () => new Response("agent")): AgentTurnTier {
  const receive = (handler: NativeAgentCall["handler"], request: Request, identity: TurnIdentity, sessionId?: string) => {
    calls.push({ request, identity, handler, ...(sessionId === undefined ? {} : { sessionId }) });
    return Promise.resolve(response());
  };
  return { chat: (_env, request, identity) => receive("chat", request, identity),
    probe: (request, identity) => receive("probe", request, identity),
    transcript: (_env, request, identity, sessionId) => receive("transcript", request, identity, sessionId),
    stream: (_env, request, identity, sessionId) => receive("stream", request, identity, sessionId),
    list: (_env, request, identity) => receive("list", request, identity) };
}
