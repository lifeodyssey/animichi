import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ReplyBuffer } from "../src/resp-replies.ts";

/**
 * SUT: `ReplyBuffer` (`src/resp-replies.ts`) framing and header-length
 * boundaries. Pins the exact 512-byte header cap (including CRLF, both
 * terminated and unterminated) and the CRLF scanner rules: byte 0 is the RESP
 * type prefix, never a terminator, and neither CR nor LF alone ends a line.
 */

const MAX_REPLY_HEADER_BYTES = 512;

function makeReplyBuffer(payload: string): ReplyBuffer {
  const buffer = new ReplyBuffer();
  buffer.push(Buffer.from(payload, "latin1"));
  return buffer;
}

void describe("ReplyBuffer.overlong — header length boundary", () => {
  void it("returns false for a CRLF-terminated header of exactly 512 bytes", () => {
    const buffer = makeReplyBuffer(`+${"a".repeat(MAX_REPLY_HEADER_BYTES - 3)}\r\n`);
    assert.equal(buffer.overlong(), false);
  });

  void it("returns true for a CRLF-terminated header of 513 bytes", () => {
    const buffer = makeReplyBuffer(`+${"a".repeat(MAX_REPLY_HEADER_BYTES - 2)}\r\n`);
    assert.equal(buffer.overlong(), true);
  });

  void it("measures only the first 512-byte CRLF-terminated header when pipelined bytes follow", () => {
    const buffer = makeReplyBuffer(`+${"a".repeat(MAX_REPLY_HEADER_BYTES - 3)}\r\n:1\r\n`);
    assert.equal(buffer.overlong(), false);
  });

  void it("returns false for an unterminated header of exactly 512 bytes", () => {
    const buffer = makeReplyBuffer(`+${"a".repeat(MAX_REPLY_HEADER_BYTES - 1)}`);
    assert.equal(buffer.overlong(), false);
  });

  void it("returns true for an unterminated header of 513 bytes", () => {
    const buffer = makeReplyBuffer(`+${"a".repeat(MAX_REPLY_HEADER_BYTES)}`);
    assert.equal(buffer.overlong(), true);
  });
});

void describe("ReplyBuffer.next — CRLF framing boundaries", () => {
  void it("parses a reply terminated by a valid CRLF pair", () => {
    const buffer = makeReplyBuffer("+OK\r\n");
    assert.deepEqual(buffer.next(), { kind: "status", value: "OK" });
  });

  void it("does not treat a leading CRLF at index 0 as a reply terminator", () => {
    const buffer = makeReplyBuffer("\r\n");
    assert.equal(buffer.next(), undefined);
  });

  void it("does not terminate a header on a lone CR without LF", () => {
    const buffer = makeReplyBuffer("+OK\rX");
    assert.equal(buffer.next(), undefined);
  });

  void it("does not terminate a header on a lone LF without CR", () => {
    const buffer = makeReplyBuffer("+OK\n");
    assert.equal(buffer.next(), undefined);
  });
});
