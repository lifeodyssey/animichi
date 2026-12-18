import { ChatResponseDataPart } from "@animichi/contract";
import { MOCK_ORIGIN } from "../../../src/mocks/data";

const CHAT_URL = `${MOCK_ORIGIN}/v1/chat`;

export interface TestResults {
  bangumi_id?: string;
  title?: string;
  row_count?: number;
  rows?: { id?: string; screenshot_url?: string }[];
}

export interface TestItinerary {
  anime_title?: string;
  point_count?: number;
  ordered_points?: { id?: string }[];
  total_walk_minutes?: number;
  timed_itinerary?: { stops?: unknown[]; total_minutes?: number };
}

export interface TestEnvelope {
  intent?: string;
  message?: string;
  generated_title?: string;
  data?: { results?: TestResults; itinerary?: TestItinerary };
}

export interface TestFrame {
  type?: string;
  toolCallId?: string;
  toolName?: string;
  output?: { bangumi_id?: string; row_count?: number; point_count?: number };
  data?: unknown;
}

export function frames(text: string): TestFrame[] {
  return text.split("\n").filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)) as TestFrame);
}

export function settled(text: string): TestEnvelope {
  const parts = frames(text).filter((frame) => frame.type === "data-response").map((frame) => frame.data);
  return ChatResponseDataPart.parse(parts.at(-1)) as unknown as TestEnvelope;
}

export function toolOutput(text: string, toolName: string): TestFrame | undefined {
  const all = frames(text);
  const callId = all.find((frame) => frame.toolName === toolName)?.toolCallId;
  return all.find((frame) => frame.toolCallId === callId && frame.output !== undefined);
}

export function post(body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(CHAT_URL, {
    method: "POST",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "content-type": "application/json", ...headers },
  });
}

export function query(text: string) {
  return { messages: [{ parts: [{ type: "text", text }] }] };
}

export function twoTurn(previous: string, followUp: string) {
  return {
    messages: [
      { role: "user", parts: [{ type: "text", text: previous }] },
      { role: "assistant", parts: [] },
      { role: "user", parts: [{ type: "text", text: followUp }] },
    ],
  };
}

export function resultsOf(envelope: TestEnvelope): TestResults | undefined {
  return envelope.data?.results;
}

export function itineraryOf(envelope: TestEnvelope): TestItinerary | undefined {
  return envelope.data?.itinerary;
}
