/**
 * Primitives Gallery — every Washi primitive across all 8 interaction states
 * (rest / hover / active / focus / disabled / loading / error / empty), in
 * one responsive canvas. Zero mocks: state is pinned declaratively — hover
 * and active through the same `*-pressed` utility the real interaction
 * applies (flat washi shares that step), focus through the `.ui-force-focus`
 * gallery helper, loading/error/empty through the primitives' own props.
 * The play test proves the matrix itself: 8 sections render and the canvas
 * carries no horizontal overflow at whatever viewport the toolbar holds.
 *
 * Sample copy follows the toolbar locale (`storybook-copy.ts`): actionable
 * labels are localized ja/zh/en, and fixed Japanese proper nouns (宇治橋,
 * 平等院, the anime title) are wrapped `lang="ja"` so a screen reader never
 * voices them under an en/zh document language.
 */

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, within } from "storybook/test";
import type { ReactNode } from "react";
import { Badge, Chip } from "./Badge";
import { Button } from "./Button";
import { TextInput } from "./Field";
import { StateNotice } from "./StateNotice";
import { Surface } from "./Surface";
import { UndoBanner } from "./UndoBanner";
import { type StoryLocale, copy, storyLocaleOf, Ja } from "../../../.storybook/storybook-copy";

const meta = {
  title: "Washi/Primitives Gallery",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function StateSection({ state, children }: Readonly<{ state: string; children: ReactNode }>) {
  return (
    <section data-state={state} className="flex flex-col gap-3">
      <h2 className="text-caption font-semibold uppercase tracking-wide text-ink-secondary">{state}</h2>
      <div className="flex flex-wrap items-start gap-3">{children}</div>
    </section>
  );
}

function ButtonSet({ l }: Readonly<{ l: StoryLocale }>) {
  return (
    <>
      <Button variant="primary">{copy("beginPilgrimage", l)}</Button><Button variant="secondary">{copy("openDraft", l)}</Button><Button variant="ghost">{copy("later", l)}</Button>
      <Button variant="destructive">{copy("delete", l)}</Button><Button variant="icon" aria-label={copy("close", l)}>×</Button>
    </>
  );
}

function RestRow({ l }: Readonly<{ l: StoryLocale }>) {
  return <><ButtonSet l={l} /><TextInput label={copy("departure", l)} placeholder={copy("departurePlaceholder", l)} /></>;
}

function HoverRow(_props: RowProps) {
  return (
    <>
      <Button variant="primary" className="bg-inari-pressed">hover · primary</Button>
      <Button variant="secondary" className="bg-surface-subtle">hover · secondary</Button>
      <Button variant="ghost" className="bg-surface-subtle">hover · ghost</Button>
    </>
  );
}

function ActiveRow(_props: RowProps) {
  return (
    <>
      <Button variant="primary" className="bg-inari-pressed">active · primary</Button>
      <Button variant="secondary" className="bg-surface-subtle">active · secondary</Button>
    </>
  );
}

function FocusRow({ l }: Readonly<{ l: StoryLocale }>) {
  return (
    <>
      <Button variant="primary" className="ui-force-focus">focus · primary</Button>
      <Button variant="secondary" className="ui-force-focus">focus · secondary</Button>
      <Button variant="icon" className="ui-force-focus" aria-label={copy("close", l)}>×</Button>
    </>
  );
}

function DisabledRow({ l }: Readonly<{ l: StoryLocale }>) {
  return (
    <>
      <Button variant="primary" disabled>{copy("disabled", l)}</Button>
      <TextInput label={copy("departure", l)} disabled defaultValue={copy("ujiStation", l)} />
      <Chip disabled onSelect={fn()}><Ja>平等院</Ja></Chip>
    </>
  );
}

function LoadingRow({ l }: Readonly<{ l: StoryLocale }>) {
  return (
    <>
      <Button variant="primary" loading>{copy("saving", l)}</Button>
      <TextInput label={copy("departure", l)} loading defaultValue={copy("searching", l)} />
      <span className="w-full max-w-md"><StateNotice state="loading" label={copy("loading", l)} rows={2} /></span>
    </>
  );
}

function ErrorRow({ l }: Readonly<{ l: StoryLocale }>) {
  return (
    <>
      <TextInput label={copy("departure", l)} error={copy("departureRequired", l)} defaultValue="" />
      <span className="w-full max-w-md"><StateNotice state="error" title={copy("loadFailed", l)} hint={copy("retryHint", l)} retryLabel={copy("retryLabel", l)} onRetry={fn()} /></span>
    </>
  );
}

function BadgeSet() {
  return (
    <>
      <Badge tone="hanko"><Ja>巡礼済</Ja></Badge><Badge tone="positive"><Ja>営業中</Ja></Badge><Badge tone="warning"><Ja>閉店間際</Ja></Badge>
      <Badge tone="negative"><Ja>休業日</Ja></Badge><Badge tone="info"><Ja>季節限定</Ja></Badge><Badge bangumiHue={250}><Ja>響け！ユーフォニアム</Ja></Badge>
    </>
  );
}

function EmptyRow({ l }: Readonly<{ l: StoryLocale }>) {
  return (
    <>
      <span className="w-full max-w-md"><StateNotice state="empty" title={copy("noPointsYet", l)} hint={copy("addFirstPoint", l)} /></span><BadgeSet />
    </>
  );
}

function IdentityRow({ l }: Readonly<{ l: StoryLocale }>) {
  return (
    <>
      <Surface variant="paper" className="max-w-md">Surface · paper — flat washi, one hairline border.</Surface>
      <span className="w-full max-w-lg"><UndoBanner message={copy("undoMessage", l)} undoLabel={copy("undoLabel", l)} onUndo={fn()} onExpire={fn()} /></span>
      <Chip selected onSelect={fn()}><Ja>宇治橋</Ja></Chip>
      <Chip onSelect={fn()} onDismiss={fn()} dismissLabel={copy("dismissLabel", l)}><Ja>三室戸寺</Ja></Chip>
    </>
  );
}

type RowProps = Readonly<{ l: StoryLocale }>;

function rowFor(state: string): (props: RowProps) => ReactNode {
  if (state === "rest") return RestRow;
  if (state === "hover") return HoverRow;
  if (state === "active") return ActiveRow;
  if (state === "focus") return FocusRow;
  if (state === "disabled") return DisabledRow;
  if (state === "loading") return LoadingRow;
  if (state === "error") return ErrorRow;
  return EmptyRow;
}

const STATES = ["rest", "hover", "active", "focus", "disabled", "loading", "error", "empty"] as const;

function StateRow({ state, l }: RowProps & Readonly<{ state: string }>) {
  const Row = rowFor(state);
  return <StateSection state={state}><Row l={l} /></StateSection>;
}

function Gallery({ l }: RowProps) {
  return (
    <div className="flex flex-col gap-8 bg-washi p-4 sm:p-8" data-testid="primitives-gallery">
      {STATES.map((state) => <StateRow key={state} state={state} l={l} />)}
      <StateSection state="rest · surfaces & chips"><IdentityRow l={l} /></StateSection>
    </div>
  );
}

export const AllStates: Story = {
  render: (_args, context) => <Gallery l={storyLocaleOf(context.globals)} />,
  play: async ({ canvasElement }) => {
    for (const state of STATES) {
      await expect(canvasElement.querySelector(`section[data-state="${state}"]`)).not.toBeNull();
    }
    const gallery = within(canvasElement).getByTestId("primitives-gallery");
    await expect(gallery.scrollWidth).toBeLessThanOrEqual(gallery.clientWidth + 1);
  },
};
