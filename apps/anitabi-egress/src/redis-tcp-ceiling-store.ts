/**
 * The ceiling's window, in the Redis `fly redis create` provisions (#1810,
 * #1824) — RESP over a persistent TCP connection whose URL is the whole config.
 *
 * ONE PERSISTENT CONNECTION, SERIALIZED ADMISSIONS. Each admission is one EVAL
 * of `rolling-window-script.ts`. A newly dialed connection pipelines `AUTH`
 * ahead of its first `EVAL` in the same write; subsequent admissions reuse the
 * authenticated socket with `EVAL` alone, serialized so replies never interleave.
 * Any failure (transport error, hang-up, timeout, oversized header, or refused
 * reply set) destroys the socket and rejects, so the next admission dials fresh
 * and re-authenticates.
 *
 * The connection is injected (`StoreConnect`), keeping the outbound surface at
 * the composition root. Every failure is a rejection carrying a failure code
 * (#1833) — never an admission.
 */
import { randomUUID } from "node:crypto";
import { AdmissionDeadline, raceWithDeadline, timeoutError } from "./admission-deadline.ts";
import { ReplyBuffer, type Reply } from "./resp-replies.ts";
import { STORE_CLOCK, windowCommand, type ScriptClock } from "./rolling-window-script.ts";
import {
  CeilingStoreError,
  type Admission,
  type AdmissionRequest,
  type CeilingStore,
  type CeilingStoreFailureCode,
} from "./upstream-ceiling.ts";

/** How long the store has to answer, and how long its connection has to open (#1824). */
export const STORE_TIMEOUT_MS = 5_000;

/** RESP2's terminator: every header and every bulk string ends with these two bytes. */
const CRLF = "\r\n";

const OVERSIZED_REPLY_HEADER = "the ceiling store sent a reply header longer than any answer it owes";

/** One command, as its argument vector. */
type Command = readonly string[];

/** A connected socket, reduced to the operations this adapter uses. */
export interface StoreSocket {
  /** Put bytes on the wire. */
  write(data: string): void;
  /** Tear down the socket when closing or recovering from failure. */
  destroy(): void;
  onData(listener: (chunk: Uint8Array) => void): void;
  onError(listener: (cause: unknown) => void): void;
  onClose(listener: () => void): void;
}

/** The network dial function the composition root injects. */
export type StoreConnect = (url: string) => Promise<StoreSocket>;

export interface RedisTcpCeilingStoreOptions {
  /** The store's Private URL, as `readCeilingStoreConfig` accepted it. */
  readonly url: string;
  readonly connect: StoreConnect;
  /** Where the window's `now` comes from: the store's own clock, unless a test hands it another. */
  readonly clock?: ScriptClock;
  /** A fresh member for each admission: random, unless a test pins the bytes. */
  readonly newMember?: () => string;
}

export class RedisTcpCeilingStore implements CeilingStore {
  private connection: PersistentConnection | null = null;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: RedisTcpCeilingStoreOptions) {}

  /** Tear down any open persistent connection (e.g. on server shutdown). */
  close(): void {
    this.connection?.destroy();
  }

  /** Ask the window to admit one request, bounding queue wait + I/O by STORE_TIMEOUT_MS. */
  admit(request: AdmissionRequest): Promise<Admission> {
    const deadline = new AdmissionDeadline(STORE_TIMEOUT_MS);
    const slot = this.tail.then(() => this.runWhenReady(request, deadline));
    this.tail = slot.then(() => undefined, () => undefined);
    return raceWithDeadline(slot, deadline).finally(() => { deadline.clear(); });
  }

  private runWhenReady(request: AdmissionRequest, deadline: AdmissionDeadline): Promise<Admission> {
    if (deadline.expired()) return Promise.reject(timeoutError());
    return this.runAdmit(request, deadline);
  }

  private async runAdmit(request: AdmissionRequest, deadline: AdmissionDeadline): Promise<Admission> {
    const { conn, reused } = await this.acquireConnection(deadline);
    const auth = reused ? [] : authCommands(this.options.url);
    const commands = [...auth, this.windowCommandFor(request)];
    try {
      return admissionFrom(await conn.send(commands, deadline), auth.length, commands.length);
    } catch (error) {
      conn.destroy();
      throw error;
    }
  }

  private async acquireConnection(deadline: AdmissionDeadline): Promise<{ conn: PersistentConnection; reused: boolean }> {
    if (this.connection?.isOpen()) return { conn: this.connection, reused: true };
    return { conn: await this.openConnection(deadline), reused: false };
  }

  private async openConnection(deadline: AdmissionDeadline): Promise<PersistentConnection> {
    const dial = this.options.connect(this.options.url);
    const socket = await raceWithDeadline(dial, deadline, (discarded) => { discarded.destroy(); });
    const conn = new PersistentConnection(socket, (closed) => { if (this.connection === closed) this.connection = null; });
    this.connection = conn;
    return conn;
  }

  /** The window's one call for `request`, on this store's clock, under a member of its own. */
  private windowCommandFor(request: AdmissionRequest): Command {
    const member = (this.options.newMember ?? randomUUID)();
    return windowCommand(this.options.clock ?? STORE_CLOCK, request, member);
  }
}

/**
 * The AUTH the address itself carries — the Private URL's password and the
 * user it names, if any — or nothing when the address holds no credential.
 */
function authCommands(url: string): Command[] {
  const address = new URL(url);
  if (address.password === "") return [];
  const password = decodeURIComponent(address.password);
  return address.username === ""
    ? [["AUTH", password]]
    : [["AUTH", decodeURIComponent(address.username), password]];
}

/** One persistent RESP socket: listeners attach once and forward to the in-flight reader. */
class PersistentConnection {
  private active: ReplyReader | null = null;
  private closed = false;

  constructor(
    private readonly socket: StoreSocket,
    private readonly onClosed: (conn: PersistentConnection) => void,
  ) {
    socket.onData((chunk) => {
      if (this.active) this.active.arrived(chunk);
      else this.destroy();
    });
    socket.onError((cause) => { this.abort((reader) => { reader.failed(cause); }); });
    socket.onClose(() => { this.abort((reader) => { reader.hungUp(); }); });
  }

  isOpen(): boolean {
    return !this.closed;
  }

  send(commands: readonly Command[], deadline: AdmissionDeadline): Promise<Reply[]> {
    if (this.closed) return Promise.reject(new CeilingStoreError("hang-up", "the ceiling store closed the connection before answering"));
    if (deadline.expired()) return Promise.reject(timeoutError());
    return new Promise<Reply[]>((resolve, reject) => {
      this.active = new ReplyReader(commands.length, deadline, resolve, reject);
      this.socket.write(encodeCommands(commands));
    }).finally(() => { this.active = null; });
  }

  destroy(): void {
    if (this.closed) return;
    this.closed = true;
    this.active = null;
    this.onClosed(this);
    this.socket.destroy();
  }

  private abort(notify: (reader: ReplyReader) => void): void {
    const reader = this.active;
    this.destroy();
    if (reader) notify(reader);
  }
}

/**
 * One exchange, in flight: the bytes that have arrived, the replies still owed,
 * and the single outcome it settles on. A connection that fails, hangs up, or
 * says nothing before the timeout ends as a refusal — the store's whole job is
 * to be believed, so no other ending is allowed to look like an answer.
 */
class ReplyReader {
  private readonly buffered = new ReplyBuffer();
  private readonly replies: Reply[] = [];
  private readonly stopTimer: () => void;
  private settled = false;

  constructor(
    private readonly owed: number,
    private readonly deadline: AdmissionDeadline,
    private readonly resolve: (replies: Reply[]) => void,
    private readonly reject: (cause: Error) => void,
  ) {
    this.stopTimer = deadline.onExpire(() => { this.failTimeout(); });
  }

  /** Bytes off the wire, in whatever pieces they arrive: whole replies are counted, the last one grants. */
  arrived(chunk: Uint8Array): void {
    this.buffered.push(chunk);
    if (this.buffered.overlong()) {
      this.fail("oversized-reply", OVERSIZED_REPLY_HEADER);
      return;
    }
    for (let reply = this.buffered.next(); reply !== undefined; reply = this.buffered.next()) {
      this.replies.push(reply);
    }
    if (this.replies.length >= this.owed) this.grant();
  }

  failed(cause: unknown): void {
    this.fail("connection", `the ceiling store's connection failed (${String(cause)})`);
  }

  hungUp(): void {
    this.fail("hang-up", "the ceiling store closed the connection before answering");
  }

  private grant(): void {
    if (this.deadline.expired()) { this.failTimeout(); return; }
    this.settle(() => { this.resolve(this.replies); });
  }

  private failTimeout(): void {
    this.settle(() => { this.reject(timeoutError()); });
  }

  private fail(code: CeilingStoreFailureCode, message: string): void {
    this.settle(() => {
      this.reject(new CeilingStoreError(code, message));
    });
  }

  private settle(outcome: () => void): void {
    if (this.settled) return;
    this.settled = true;
    this.stopTimer();
    outcome();
  }
}

/** Validate a whole reply set: exact count, accepted AUTH, and script decision (1 or 0). */
function admissionFrom(replies: readonly Reply[], authCount: number, owed: number): Admission {
  requireEveryCommandAnswered(replies, owed);
  requireCredentialAccepted(replies, authCount);
  return admissionIn(replies[authCount]);
}

function requireEveryCommandAnswered(replies: readonly Reply[], owed: number): void {
  if (replies.length === owed) return;
  const answered = `the ceiling store answered ${String(replies.length)} commands for a pipeline of ${String(owed)}`;
  throw new CeilingStoreError("reply-count", answered);
}

function requireCredentialAccepted(replies: readonly Reply[], authCount: number): void {
  const accepted = replies.slice(0, authCount).every((reply) => reply.kind === "status" && reply.value === "OK");
  if (accepted) return;
  throw new CeilingStoreError("credential", "the ceiling store did not accept the credential its address carries");
}

/** The window's two answers, and the decision each one is. */
const DECISIONS = new Map<number, Admission>([
  [1, "admitted"],
  [0, "refused"],
]);

function admissionIn(reply: Reply | undefined): Admission {
  const decision = reply?.kind === "integer" ? DECISIONS.get(reply.value) : undefined;
  if (decision !== undefined) return decision;
  throw refusalFor(reply);
}

function refusalFor(reply: Reply | undefined): CeilingStoreError {
  if (reply?.kind === "error" && reply.value.startsWith("EXPIRY ")) {
    return new CeilingStoreError("expiry", "the ceiling store did not give the window an expiry");
  }
  const said = reply === undefined ? "nothing" : `${reply.kind} ${String(reply.value)}`;
  return new CeilingStoreError("decision", `the ceiling store's window answered no decision (${said})`);
}

/** RESP2's array of bulk strings — the only request shape this adapter writes. */
function encodeCommands(commands: readonly Command[]): string {
  return commands.map(encodeCommand).join("");
}

function encodeCommand(command: Command): string {
  return `*${String(command.length)}${CRLF}${command.map(bulk).join("")}`;
}

/** A bulk string's own framing: its length is the bytes that follow, not the characters. */
function bulk(argument: string): string {
  return `$${String(Buffer.byteLength(argument, "utf8"))}${CRLF}${argument}${CRLF}`;
}
