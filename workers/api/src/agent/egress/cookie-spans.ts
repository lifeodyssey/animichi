import { isEscapedQuoteAt, matchSpan, regexSpans, type ScrubSpan } from "./scrub-spans.ts";

const COOKIE_HEAD = /\b(?:set-)?cookie[ \t]*:[ \t]*/gi;
const COOKIE_PAIR = /^[^\s=;,"'\r\n]+=(?:\\.|[^\r\n])+/;
const JSON_COOKIE_FIELD = /("(?:set-)?cookie"[ \t]*:[ \t]*")(?:\\.|[^"\\\r\n])+(")/gi;
const AUTHORIZATION_PARAM_HEAD = /(\bauthorization[ \t]*["']?[ \t]*[:=][ \t]*["']?)(?:[a-z][\w-]*[ \t]+)?[\w-]+=/gi;

function lineStartAt(value: string, index: number): number {
  return Math.max(value.lastIndexOf("\n", index - 1), value.lastIndexOf("\r", index - 1)) + 1;
}

function opensApostrophe(value: string, index: number): boolean {
  return value[index] === "'" && !/\w/.test(value[index - 1] ?? "");
}

function quoteAfter(quote: string, value: string, index: number): string {
  const char = value[index];
  if (quote === "'") return char === "'" ? "" : quote;
  if (quote === '"') return char === '"' && !isEscapedQuoteAt(value, index) ? "" : quote;
  if (opensApostrophe(value, index)) return "'";
  return char === '"' && !isEscapedQuoteAt(value, index) ? '"' : "";
}

function containerQuoteAt(value: string, index: number): string {
  let quote = "";
  for (let cursor = lineStartAt(value, index); cursor < index; cursor += 1) quote = quoteAfter(quote, value, cursor);
  return quote;
}

function lineEnd(value: string, start: number): number {
  let cursor = start;
  while (cursor < value.length && value[cursor] !== "\r" && value[cursor] !== "\n") cursor += 1;
  return cursor;
}

function containerEnd(value: string, start: number, quote: string): number {
  for (let cursor = start; cursor < value.length; cursor += 1) {
    if (value[cursor] === "\r" || value[cursor] === "\n") return cursor;
    if (value[cursor] === quote && (quote === "'" || !isEscapedQuoteAt(value, cursor))) return cursor;
  }
  return value.length;
}

export function headerEnd(value: string, headIndex: number, valueStart: number): number {
  const quote = containerQuoteAt(value, headIndex);
  return quote === "" ? lineEnd(value, valueStart) : containerEnd(value, valueStart, quote);
}

function cookieHeaderSpan(value: string, match: RegExpExecArray): ScrubSpan | null {
  const prefixEnd = match.index + match[0].length;
  const end = headerEnd(value, match.index, prefixEnd);
  if (!COOKIE_PAIR.test(value.slice(prefixEnd, end))) return null;
  return { start: prefixEnd, end };
}

export function cookieSpans(value: string): ScrubSpan[] {
  const headers = regexSpans(value, COOKIE_HEAD, (match) => cookieHeaderSpan(value, match));
  const fields = regexSpans(value, JSON_COOKIE_FIELD, (match) => matchSpan(match, (match[1] ?? "").length, (match[2] ?? "").length));
  return [...headers, ...fields];
}

export function multiParamAuthorizationSpans(value: string): ScrubSpan[] {
  return regexSpans(value, AUTHORIZATION_PARAM_HEAD, (match) => {
    const start = match.index + (match[1] ?? "").length;
    return { start, end: headerEnd(value, match.index, start) };
  });
}
