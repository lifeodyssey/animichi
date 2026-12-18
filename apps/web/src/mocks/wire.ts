import type { Itinerary, Point, TimedItinerary } from "@animichi/contract";

export interface SearchResultsWire {
  readonly kind: "bangumi";
  readonly bangumi_id: string;
  readonly title: string;
  readonly row_count: number;
  readonly status: string;
  readonly strategy: string;
  readonly rows: readonly Point[];
}

export interface ItineraryWire {
  readonly ordered_points: readonly Point[];
  readonly point_count: number;
  readonly timed_itinerary: TimedItinerary;
  readonly status: string;
  readonly total_walk_minutes: number;
  readonly anime_title?: string;
  readonly anime_title_cn?: string;
  readonly cover_url?: string;
}

export interface ChatDataWire {
  readonly results?: SearchResultsWire;
  readonly itinerary?: ItineraryWire;
}

export interface ChatEnvelopeWire {
  readonly intent: string;
  readonly success: boolean;
  readonly status: string;
  readonly message: string;
  readonly data: ChatDataWire;
  readonly session_id: string;
  readonly revision: number;
  readonly generated_title: string;
}

export interface TurnBody {
  readonly query: string;
  readonly history: readonly string[];
  readonly selected: readonly string[];
}

export type StreamIntent = "search_bangumi" | "plan_route" | "plan_selected";

export interface StreamRequest {
  readonly query: string;
  readonly history: readonly string[];
  readonly intent: StreamIntent;
  readonly pointIds: readonly string[];
  readonly sessionId: string;
  readonly operationId: string;
}

export type ItineraryShape = Itinerary;
