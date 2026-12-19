import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RedisTcpCeilingStore, STORE_TIMEOUT_MS, type StoreSocket } from "../src/redis-tcp-ceiling-store.ts";
import { MEMBER, PRIVATE_URL, REQUEST } from "./store-over-socket.ts";

interface ControlledSocket {
  readonly socket: StoreSocket;
  readonly written: string[];
  closed(): boolean;
  emitData(text: string): void;
  emitClose(): void;
  emitError(cause: Error): void;
}

function controlledSocket(onWrite?: (chunk: string, self: ControlledSocket) => void): ControlledSocket {
  const written: string[] = [];
  const data: ((chunk: Uint8Array) => void)[] = [];
  const errors: ((cause: unknown) => void)[] = [];
  const closures: (() => void)[] = [];
  let closed = false;
  const self: ControlledSocket = {
    written,
    closed: () => closed,
    emitData: (text) => {
      const encoded = new TextEncoder().encode(text);
      for (const listener of data) listener(encoded);
    },
    emitClose: () => { for (const listener of closures) listener(); },
    emitError: (cause) => { for (const listener of errors) listener(cause); },
    socket: {
      write: (chunk) => { written.push(chunk); onWrite?.(chunk, self); },
      destroy: () => { closed = true; },
      onData: (listener) => { data.push(listener); },
      onError: (listener) => { errors.push(listener); },
      onClose: (listener) => { closures.push(listener); },
    },
  };
  return self;
}

void describe("RedisTcpCeilingStore persistent connection reuse", () => {
  void it("reuses one connection across admissions and sends AUTH only on the first call", async () => {
    let dials = 0;
    const sock = controlledSocket((_chunk, self) => {
      self.emitData(self.written.length === 1 ? "+OK\r\n:1\r\n" : ":0\r\n");
    });
    const store = new RedisTcpCeilingStore({
      url: PRIVATE_URL, newMember: () => MEMBER,
      connect: () => { dials += 1; return Promise.resolve(sock.socket); },
    });
    assert.equal(await store.admit(REQUEST), "admitted");
    assert.equal(await store.admit(REQUEST), "refused");
    assert.equal(dials, 1);
    assert.equal(sock.closed(), false);
    assert.match(sock.written[0] ?? "", /AUTH/);
    assert.equal((sock.written[1] ?? "").includes("AUTH"), false);
  });

  void it("serializes concurrent admissions over one persistent connection", async () => {
    let dials = 0;
    const sock = controlledSocket();
    const store = new RedisTcpCeilingStore({
      url: PRIVATE_URL, newMember: () => MEMBER,
      connect: () => { dials += 1; return Promise.resolve(sock.socket); },
    });
    const first = store.admit(REQUEST);
    const second = store.admit(REQUEST);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(dials, 1);
    assert.equal(sock.written.length, 1);
    sock.emitData("+OK\r\n:1\r\n");
    assert.equal(await first, "admitted");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sock.written.length, 2);
    sock.emitData(":0\r\n");
    assert.equal(await second, "refused");
  });
});

void describe("RedisTcpCeilingStore reconnect on close or failure", () => {
  void it("reconnects and re-authenticates after an idle close between admissions", async () => {
    const sockets: ControlledSocket[] = [];
    const store = new RedisTcpCeilingStore({
      url: PRIVATE_URL, newMember: () => MEMBER,
      connect: () => {
        const sock = controlledSocket((_chunk, self) => { self.emitData("+OK\r\n:1\r\n"); });
        sockets.push(sock);
        return Promise.resolve(sock.socket);
      },
    });
    assert.equal(await store.admit(REQUEST), "admitted");
    sockets[0]?.emitClose();
    assert.equal(sockets[0]?.closed(), true);
    assert.equal(await store.admit(REQUEST), "admitted");
    assert.equal(sockets.length, 2);
    assert.match(sockets[1]?.written[0] ?? "", /AUTH/);
  });

  void it("destroys the socket on failure and reconnects cleanly on the next admission", async () => {
    const sockets: ControlledSocket[] = [];
    const store = new RedisTcpCeilingStore({
      url: PRIVATE_URL, newMember: () => MEMBER,
      connect: () => {
        const index = sockets.length;
        const sock = controlledSocket((_chunk, self) => {
          if (index === 0) self.emitError(new Error("read ECONNRESET"));
          else self.emitData("+OK\r\n:1\r\n");
        });
        sockets.push(sock);
        return Promise.resolve(sock.socket);
      },
    });
    await assert.rejects(store.admit(REQUEST), /connection failed/);
    assert.equal(sockets[0]?.closed(), true);
    assert.equal(await store.admit(REQUEST), "admitted");
    assert.equal(sockets.length, 2);
  });
});

void describe("RedisTcpCeilingStore bounded queue deadline", () => {
  void it("bounds queued admissions by STORE_TIMEOUT_MS behind a stalled call without running them after expiry", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const sockets: ControlledSocket[] = [];
    const store = new RedisTcpCeilingStore({
      url: PRIVATE_URL, newMember: () => MEMBER,
      connect: () => {
        const sock = controlledSocket();
        sockets.push(sock);
        return Promise.resolve(sock.socket);
      },
    });
    const first = assert.rejects(store.admit(REQUEST), /did not answer within its timeout/);
    const queued = assert.rejects(store.admit(REQUEST), /did not answer within its timeout/);
    await new Promise((resolve) => setImmediate(resolve));
    context.mock.timers.tick(STORE_TIMEOUT_MS);
    await Promise.all([first, queued]);
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0]?.written.length, 1);
  });

  void it("applies remaining STORE_TIMEOUT_MS budget across queue wait plus execution", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const sock = controlledSocket();
    const store = new RedisTcpCeilingStore({
      url: PRIVATE_URL, newMember: () => MEMBER,
      connect: () => Promise.resolve(sock.socket),
    });
    const first = store.admit(REQUEST);
    const second = assert.rejects(store.admit(REQUEST), /did not answer within its timeout/);
    await new Promise((resolve) => setImmediate(resolve));
    context.mock.timers.tick(STORE_TIMEOUT_MS - 1_000);
    sock.emitData("+OK\r\n:1\r\n");
    assert.equal(await first, "admitted");
    await new Promise((resolve) => setImmediate(resolve));
    context.mock.timers.tick(1_000);
    await second;
    assert.equal(sock.closed(), true);
  });
});

void describe("RedisTcpCeilingStore overdue clock deadline", () => {
  void it("rejects overdue queued admissions without writing when the clock passes the deadline before timers fire", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    let now = 1_000;
    context.mock.method(performance, "now", () => now);
    const sockets: ControlledSocket[] = [];
    const store = new RedisTcpCeilingStore({
      url: PRIVATE_URL, newMember: () => MEMBER,
      connect: () => {
        const sock = controlledSocket();
        sockets.push(sock);
        return Promise.resolve(sock.socket);
      },
    });
    const first = assert.rejects(store.admit(REQUEST), /did not answer within its timeout/);
    const queued = assert.rejects(store.admit(REQUEST), /did not answer within its timeout/);
    await new Promise((resolve) => setImmediate(resolve));
    now += STORE_TIMEOUT_MS;
    sockets[0]?.emitData("+OK\r\n:1\r\n");
    await Promise.all([first, queued]);
    assert.equal(sockets.length, 1);
    assert.equal(sockets[0]?.written.length, 1);
  });

  void it("destroys a dialed socket when the deadline elapses before connect fulfills", async (context) => {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    let now = 1_000;
    context.mock.method(performance, "now", () => now);
    const sock = controlledSocket();
    let resolveDial: ((socket: StoreSocket) => void) | undefined;
    const dial = new Promise<StoreSocket>((resolve) => { resolveDial = resolve; });
    const store = new RedisTcpCeilingStore({ url: PRIVATE_URL, newMember: () => MEMBER, connect: () => dial });
    const pending = assert.rejects(store.admit(REQUEST), /did not answer within its timeout/);
    await new Promise((resolve) => setImmediate(resolve));
    now += STORE_TIMEOUT_MS;
    resolveDial?.(sock.socket);
    await pending;
    assert.equal(sock.closed(), true);
  });
});
