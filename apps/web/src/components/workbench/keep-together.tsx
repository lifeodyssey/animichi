/**
 * `KeepTogetherTitle` — the launchpad headline renderer that honors the `|`
 * break pivot in localized copy. Japanese typesetting permits a line break
 * between any two characters, so an unguarded headline can split 聖地 across
 * two lines (owner-flagged, FE-T4 de-slop). Copy authors place `|` where the
 * nowrap tail begins; the tail must be short enough for a 320px line
 * (聖地を歩きますか？ is), so the pivot word can never split mid-word.
 * Locales without a pivot render as one plain string.
 */

export function keepTogetherText(text: string): readonly [head: string, tail: string] | null {
  const pivot = text.indexOf("|");
  if (pivot === -1) return null;
  return [text.slice(0, pivot), text.slice(pivot + 1)];
}

export function KeepTogetherTitle({ text }: Readonly<{ text: string }>) {
  const split = keepTogetherText(text);
  if (split === null) return <>{text}</>;
  return <>{split[0]}<span className="whitespace-nowrap">{split[1]}</span></>;
}
