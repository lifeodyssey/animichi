// Interval collection for credential redaction. Shape matches and bound literals
// are gathered on the original text, merged, and replaced in one pass so an
// earlier replacement can never hide or break a later match.

import { REDACTED } from "./credential-tree.ts";

export interface ScrubSpan {
  readonly start: number;
  readonly end: number;
}

export function matchSpan(match: RegExpExecArray, prefixLength = 0, suffixLength = 0): ScrubSpan {
  return { start: match.index + prefixLength, end: match.index + match[0].length - suffixLength };
}

export function regexSpans(value: string, pattern: RegExp, map: (match: RegExpExecArray) => ScrubSpan | null): ScrubSpan[] {
  const spans: ScrubSpan[] = [];
  pattern.lastIndex = 0;
  for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
    const span = map(match);
    if (span !== null) spans.push(span);
  }
  return spans;
}

function orderedSpans(spans: readonly ScrubSpan[]): ScrubSpan[] {
  return spans.filter((span) => span.end > span.start)
    .sort((left, right) => left.start - right.start || left.end - right.end);
}

export function mergeSpans(spans: readonly ScrubSpan[]): ScrubSpan[] {
  const merged: ScrubSpan[] = [];
  for (const span of orderedSpans(spans)) {
    const last = merged[merged.length - 1];
    if (last !== undefined && span.start < last.end) merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, span.end) };
    else merged.push(span);
  }
  return merged;
}

export function redactSpans(value: string, spans: readonly ScrubSpan[]): string {
  let cursor = 0;
  let output = "";
  for (const span of mergeSpans(spans)) {
    output += value.slice(cursor, span.start) + REDACTED;
    cursor = span.end;
  }
  return output + value.slice(cursor);
}

function markerSpans(value: string): ScrubSpan[] {
  const spans: ScrubSpan[] = [];
  for (let index = value.indexOf(REDACTED); index !== -1; index = value.indexOf(REDACTED, index + REDACTED.length)) {
    spans.push({ start: index, end: index + REDACTED.length });
  }
  return spans;
}

function overlapsAny(span: ScrubSpan, barriers: readonly ScrubSpan[]): boolean {
  return barriers.some((barrier) => span.start < barrier.end && span.end > barrier.start);
}

export function isEscapedQuoteAt(value: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === "\\"; cursor -= 1) slashes += 1;
  return slashes % 2 === 1;
}

function literalMatches(value: string, literal: string): ScrubSpan[] {
  const spans: ScrubSpan[] = [];
  for (let start = value.indexOf(literal); start !== -1; start = value.indexOf(literal, start + 1)) {
    spans.push({ start, end: start + literal.length });
  }
  return spans;
}

export function literalSpans(value: string, literals: readonly string[]): ScrubSpan[] {
  const markers = markerSpans(value);
  const schemeWords = schemeWordSpans(value);
  const forms = [...new Set(literals)].filter((literal) => literal.length > 0);
  const matches = forms.flatMap((literal) => literalMatches(value, literal));
  return matches.filter((span) => !overlapsAny(span, markers) && !isProtectedLiteral(span, schemeWords));
}

const AUTH_SCHEME_WORD = /\b(?:basic|bearer|digest|negotiate|token)(?=\s)/gi;

function schemeWordSpans(value: string): ScrubSpan[] {
  return regexSpans(value, AUTH_SCHEME_WORD, (match) => matchSpan(match));
}

function isProtectedLiteral(span: ScrubSpan, schemeWords: readonly ScrubSpan[]): boolean {
  if (span.end - span.start > 1) return false;
  return schemeWords.some((word) => span.start >= word.start && span.end <= word.end);
}
