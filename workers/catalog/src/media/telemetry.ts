/**
 * Structured media observability (`media_read` / `media_origin`).
 *
 * Every event is one single-line JSON object emitted through the injected
 * sink — the production sink is `console.log`, which Cloudflare's native OTLP
 * log export delivers to Logfire. The field names are the observability
 * contract the sentinel collector queries with `json_get_*` on the message;
 * renaming one is a cross-repository change, not a refactor.
 *
 * STRICT REDACTION: nothing here carries a point id, an image path, a URL, a
 * work title or any other identifier. The one caller-supplied dimension is the
 * size plan, a two-value enum.
 *
 * Logger isolation is structural: {@link emitLine} is the only emission path,
 * and it never lets a throwing or dropping sink reach the caller — a broken
 * observability transport can never corrupt a media response, a cache write or
 * a database commit.
 */
import type { AnitabiImagePlan } from "@animichi/contract/anitabi-display";
import type { RuntimeEnvironment } from "../operational-config";
import type { OriginOutcome, PullObserver } from "./fly";

/** The environments whose telemetry the sentinel reads; development emits nothing. */
export type TelemetryEnvironment = "production" | "staging";

/** One line of structured output. Receives the exact JSON string that ships. */
export type TelemetrySink = (line: string) => void;

/** The console transport a deployed Worker uses. */
export function consoleTelemetrySink(): TelemetrySink {
  return (line) => {
    console.log(line);
  };
}

/** Emit one event through the sink; a throwing sink is swallowed — observability never breaks serving. */
export function emitLine(sink: TelemetrySink, fields: Record<string, unknown>): void {
  try {
    sink(JSON.stringify(fields));
  } catch {
    // Observability is best-effort by contract: emission failure changes nothing.
  }
}

/** Development resolves to no telemetry environment; deployed environments keep their own name. */
export function telemetryEnvironment(environment: RuntimeEnvironment): TelemetryEnvironment | undefined {
  return environment === "production" || environment === "staging" ? environment : undefined;
}

/** Per-isolate cold-start state; in the Workers runtime module state IS isolate state. */
export interface IsolateColdStart {
  seen: boolean;
}

/** The live isolate's cold-start state. Tests inject a fresh one per scenario. */
export const ISOLATE_COLD_START: IsolateColdStart = { seen: false };

/** The telemetry context the media paths take: environment, sink and isolate state. */
export interface MediaTelemetry {
  readonly env: TelemetryEnvironment;
  readonly sink: TelemetrySink;
  readonly coldStart: IsolateColdStart;
}

/** Resolve the media telemetry context, or undefined where telemetry is off. */
export function mediaTelemetry(
  environment: TelemetryEnvironment | undefined,
  sink: TelemetrySink = consoleTelemetrySink(),
  coldStart: IsolateColdStart = ISOLATE_COLD_START,
): MediaTelemetry | undefined {
  return environment === undefined ? undefined : { env: environment, sink, coldStart };
}

/**
 * One valid logical read's evolving truth. `armed` flips only once the read is
 * a VALID logical read — a resolvable, enabled point with an origin URL — the
 * exact line the spec draws around emission; every flag mutates as the serve
 * walks its stages, and emission reads the final state.
 */
export interface ReadObservation {
  armed: boolean;
  hit: boolean;
  coalesced: boolean;
  pullStarted: boolean;
  refused: boolean;
  expected: boolean;
  badBody: boolean;
  placeholder: boolean;
}

/** A fresh observation: nothing happened yet, and the read is not yet a valid logical one. */
export function openReadObservation(): ReadObservation {
  return {
    armed: false,
    hit: false,
    coalesced: false,
    pullStarted: false,
    refused: false,
    expected: false,
    badBody: false,
    placeholder: false,
  };
}

/**
 * Emit the `media_read` line for one finished logical read. An unarmed
 * observation — an invalid point, a disabled asset, an unreadable image column
 * — emits nothing, as do edge hits and docs reads, which never reach this path.
 * `miss` is always `!hit`; a coalesced waiter therefore reports
 * `miss: true, hit: false` even when the winner's fill serves it.
 */
export function emitMediaRead(observation: ReadObservation, plan: AnitabiImagePlan, telemetry: MediaTelemetry): void {
  if (!observation.armed) return;
  const coldStart = !telemetry.coldStart.seen;
  telemetry.coldStart.seen = true;
  emitLine(telemetry.sink, {
    event: "media_read",
    env: telemetry.env,
    plan,
    hit: observation.hit,
    miss: !observation.hit,
    coalesced: observation.coalesced,
    pull_started: observation.pullStarted,
    refused: observation.refused,
    expected: observation.expected,
    placeholder: observation.placeholder,
    bad_body: observation.badBody,
    cold_start: coldStart,
  });
}

/** The refusal verdict one origin outcome carries, derived once from its kind. */
function refusalOf(outcome: OriginOutcome): { refused: boolean; expected: boolean } {
  switch (outcome.kind) {
    case "ceiling":
      return { refused: true, expected: true };
    case "gone":
      return { refused: true, expected: true };
    case "denied":
    case "egress-refused":
      return { refused: true, expected: false };
    default:
      return { refused: false, expected: false };
  }
}

/**
 * Emit the `media_origin` line for one Fly egress pull attempt. `relayed` is
 * true ONLY on the egress's own relayed-upstream marker: a local ceiling
 * refusal never counts as upstream traffic, and the 403/429 the sentinel reads
 * as upstream denial can only come from a relayed answer.
 */
export function emitMediaOrigin(outcome: OriginOutcome, plan: AnitabiImagePlan, telemetry: MediaTelemetry): void {
  const refusal = refusalOf(outcome);
  emitLine(telemetry.sink, {
    event: "media_origin",
    env: telemetry.env,
    plan,
    relayed: outcome.relayed,
    status: outcome.status,
    refused: refusal.refused,
    expected: refusal.expected,
  });
}

/**
 * The observer `pull` reports to when telemetry is on: emits the origin line
 * and folds the outcome into the read's own truth — a refusal (and whether it
 * is the expected ceiling or the gone-negative kind) plus a relayed body the
 * raster verification rejected.
 */
export function originObserver(
  telemetry: MediaTelemetry | undefined,
  plan: AnitabiImagePlan,
  track: ReadObservation,
): PullObserver | undefined {
  if (telemetry === undefined) return undefined;
  return (outcome) => {
    emitMediaOrigin(outcome, plan, telemetry);
    const refusal = refusalOf(outcome);
    if (refusal.refused) {
      track.refused = true;
      track.expected = track.expected || refusal.expected;
    }
    if (outcome.kind === "unaccepted") track.badBody = true;
  };
}
