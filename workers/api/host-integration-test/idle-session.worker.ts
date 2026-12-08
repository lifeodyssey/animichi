import { BusinessHost as NativeBusinessHost } from "./business-host.worker.ts";
import { sessionAgentStub } from "../src/agent/host/session-agent-stub.ts";
import type { AdmissionDatabase, ModelAdmissionRequest } from "../src/agent/admission/types.ts";

const QUICK_SCAN_MS = 2_000;

/** Everything that can still wake the object by itself: its Agent schedules, and the one alarm they all run on. */
export interface ArmedWakes { schedules: { callback: string; type: string }[]; alarmArmed: boolean }

/** Read what is armed and announce each finished wake; the production host decides everything else. */
export class BusinessHost extends NativeBusinessHost {
  #db?: AdmissionDatabase;
  #cadenceMs?: number;

  protected override configureDatabase(db: AdmissionDatabase) {
    this.#db = db;
    return db;
  }

  protected override wakeIntervalMs() { return this.#cadenceMs ?? super.wakeIntervalMs(); }

  /** The scan armed from now on, in this incarnation, recurs this fast. */
  quickenScan(cadenceMs: number) { this.#cadenceMs = cadenceMs; return Promise.resolve(); }

  /** Never through `withSession`, which arms the scan this reports on. */
  async armedWakes(): Promise<ArmedWakes> {
    const schedules = await this.listSchedules();
    return { schedules: schedules.map(({ callback, type }) => ({ callback, type })), alarmArmed: await this.ctx.storage.getAlarm() !== null };
  }

  /** `TEST_NEVER_STOPS` is a version from before sessions stopped waking: its wakes leave every schedule armed. */
  override async wakeSession() {
    if (this.env.TEST_NEVER_STOPS === "true") return;
    await super.wakeSession();
    this.ctx.waitUntil(this.#announceWake(JSON.stringify(await this.armedWakes())));
  }

  async #announceWake(report: string) {
    if (!this.#db) throw new Error("The actual business database was not initialized");
    const plan = this.#db.raw.sql`SELECT pg_notify('host_test_woken', ${report})::text AS sent`.returnsRow({ sent: "pg/text@1" });
    await this.#db.runtime().query(plan.build());
  }

  /** A wake that will find nothing to do, and the message that queues behind it before it gets to look. */
  async submitBehindWake(request: ModelAdmissionRequest) {
    const wake = this.wakeSession();
    const submitted = this.submitModel(request, { anonymousAllowance: 2, userAllowance: 0, now: Date.now() });
    const [woken, submission] = await Promise.allSettled([wake, submitted]);
    return { wake: woken.status, submission: submission.status };
  }
}

export default {
  async fetch(request: Request, env: { SESSION: DurableObjectNamespace<BusinessHost> }) {
    const input = await request.json<ModelAdmissionRequest & { operationId: string }>();
    const host = await sessionAgentStub(env.SESSION, input.sessionId);
    const path = new URL(request.url).pathname;
    if (path === "/armed") return Response.json(await host.armedWakes());
    if (path === "/quicken") { await host.quickenScan(QUICK_SCAN_MS); return new Response("quickened"); }
    if (path === "/wake") { await host.wakeSession(); return new Response("woken"); }
    if (path === "/watch") return host.watchChat(input.identityId, input.operationId);
    if (path === "/submit-behind-wake") return Response.json(await host.submitBehindWake(input));
    return Response.json(await host.submitModel(input, { anonymousAllowance: 2, userAllowance: 0, now: Date.now() }));
  },
};
