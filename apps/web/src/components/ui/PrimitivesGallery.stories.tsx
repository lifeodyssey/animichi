/**
 * Primitives Gallery — every Washi primitive across all 8 interaction states
 * (rest / hover / active / focus / disabled / loading / error / empty), in
 * one responsive canvas. Zero mocks: state is pinned declaratively — hover
 * and active through the same `*-pressed` utility the real interaction
 * applies (flat washi shares that step), focus through the `.ui-force-focus`
 * gallery helper, loading/error/empty through the primitives' own props.
 * The play test proves the matrix itself: 8 sections render and the canvas
 * carries no horizontal overflow at whatever viewport the toolbar holds.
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

function ButtonSet() {
  return (
    <>
      <Button variant="primary">巡礼をはじめる</Button><Button variant="secondary">下書きを開く</Button><Button variant="ghost">あとで</Button>
      <Button variant="destructive">削除</Button><Button variant="icon" aria-label="閉じる">×</Button>
    </>
  );
}

function RestRow() {
  return <><ButtonSet /><TextInput label="出発地" placeholder="例: 宇治駅" /></>;
}

function HoverRow() {
  return (
    <>
      <Button variant="primary" className="bg-inari-pressed">hover · primary</Button>
      <Button variant="secondary" className="bg-surface-subtle">hover · secondary</Button>
      <Button variant="ghost" className="bg-surface-subtle">hover · ghost</Button>
    </>
  );
}

function ActiveRow() {
  return (
    <>
      <Button variant="primary" className="bg-inari-pressed">active · primary</Button>
      <Button variant="secondary" className="bg-surface-subtle">active · secondary</Button>
    </>
  );
}

function FocusRow() {
  return (
    <>
      <Button variant="primary" className="ui-force-focus">focus · primary</Button>
      <Button variant="secondary" className="ui-force-focus">focus · secondary</Button>
      <Button variant="icon" className="ui-force-focus" aria-label="閉じる">×</Button>
    </>
  );
}

function DisabledRow() {
  return (
    <>
      <Button variant="primary" disabled>disabled</Button>
      <TextInput label="出発地" disabled defaultValue="宇治駅" />
      <Chip disabled onSelect={fn()}>平等院</Chip>
    </>
  );
}

function LoadingRow() {
  return (
    <>
      <Button variant="primary" loading>保存中</Button>
      <TextInput label="出発地" loading defaultValue="検索中…" />
      <span className="w-full max-w-md"><StateNotice state="loading" label="読み込み中" rows={2} /></span>
    </>
  );
}

function ErrorRow() {
  return (
    <>
      <TextInput label="出発地" error="出発地を入力してください" defaultValue="" />
      <span className="w-full max-w-md"><StateNotice state="error" title="読み込めませんでした" hint="電波の届く場所でもう一度" onRetry={fn()} /></span>
    </>
  );
}

function BadgeSet() {
  return (
    <>
      <Badge tone="hanko">巡礼済</Badge><Badge tone="positive">営業中</Badge><Badge tone="warning">閉店間際</Badge>
      <Badge tone="negative">休業日</Badge><Badge tone="info">季節限定</Badge><Badge bangumiHue={250}>響け！ユーフォニアム</Badge>
    </>
  );
}

function EmptyRow() {
  return (
    <>
      <span className="w-full max-w-md"><StateNotice state="empty" title="まだ聖地がありません" hint="地図から最初の一箇所を加えましょう" /></span><BadgeSet />
    </>
  );
}

function IdentityRow() {
  return (
    <>
      <Surface variant="paper" className="max-w-md">Surface · paper — flat washi, one hairline border.</Surface>
      <span className="w-full max-w-lg"><UndoBanner message="「宇治橋」を旅程から外しました" onUndo={fn()} onExpire={fn()} /></span>
      <Chip selected onSelect={fn()}>宇治橋</Chip>
      <Chip onSelect={fn()} onDismiss={fn()}>三室戸寺</Chip>
    </>
  );
}

const STATE_ROWS: readonly Readonly<{ state: string; row: () => ReactNode }>[] = [
  { state: "rest", row: RestRow },
  { state: "hover", row: HoverRow },
  { state: "active", row: ActiveRow },
  { state: "focus", row: FocusRow },
  { state: "disabled", row: DisabledRow },
  { state: "loading", row: LoadingRow },
  { state: "error", row: ErrorRow },
  { state: "empty", row: EmptyRow },
];

function Gallery() {
  return (
    <div className="flex flex-col gap-8 bg-washi p-4 sm:p-8" data-testid="primitives-gallery">
      {STATE_ROWS.map(({ state, row: Row }) => <StateSection key={state} state={state}><Row /></StateSection>)}
      <StateSection state="rest · surfaces & chips"><IdentityRow /></StateSection>
    </div>
  );
}

export const AllStates: Story = {
  render: () => <Gallery />,
  play: async ({ canvasElement }) => {
    const states = STATE_ROWS.map(({ state }) => state);
    for (const state of states) {
      await expect(canvasElement.querySelector(`section[data-state="${state}"]`)).not.toBeNull();
    }
    const gallery = within(canvasElement).getByTestId("primitives-gallery");
    await expect(gallery.scrollWidth).toBeLessThanOrEqual(gallery.clientWidth + 1);
  },
};
