import { once } from "node:events";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import type { TestContext } from "node:test";

/** The visitor's line to the app. `cut` drops every open connection and refuses the next one; `dropTurn` drops only the
 * connection the last chat turn was sent on, and the line stays up. */
export async function visitorLine(context: TestContext, app: URL) {
  const open = new Set<Socket>();
  const turn: { connection?: Socket } = {};
  const line = createServer((visitor) => {
    const server = connect(Number(app.port), app.hostname);
    for (const socket of [visitor, server]) open.add(socket.on("error", () => { socket.destroy(); }));
    visitor.on("data", (bytes) => { if (bytes.includes("POST /v1/chat")) turn.connection = visitor; });
    visitor.pipe(server).pipe(visitor);
  }).listen(0, "127.0.0.1");
  const cut = () => { line.close(); open.forEach((socket) => { socket.destroy(); }); };
  context.after(cut);
  await once(line, "listening");
  return { url: `http://127.0.0.1:${String((line.address() as AddressInfo).port)}/`, cut, dropTurn: () => { turn.connection?.destroy(); } };
}
