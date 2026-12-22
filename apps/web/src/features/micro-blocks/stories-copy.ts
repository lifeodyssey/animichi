/**
 * Locale-aware sample copy for the micro-block workshop stories, colocated
 * with the feature so the shared `.storybook/storybook-copy.tsx` stays
 * untouched (parallel-ticket zero-overlap contract). Same discipline as the
 * shared copy: actionable chrome is localized ja/zh/en; Japanese proper
 * nouns stay Japanese inside `<Ja>` wrappers at render time.
 */

import type { PointHoursState } from "@animichi/contract";
import type { StoryLocale } from "../../../.storybook/storybook-copy";

export const MICRO_BLOCKS_COPY = {
  firstDateLabel: { ja: "12月21日（日）", zh: "12月21日（周日）", en: "Sun, Dec 21" },
  firstWeatherSummary: { ja: "冬晴れ、気温 4–11°C。宇治川沿いは風が強め。", zh: "冬日晴，气温 4–11°C。宇治川边风较大。", en: "Clear winter day, 4–11°C. Breezy along the Uji river." },
  secondDateLabel: { ja: "12月22日（月）", zh: "12月22日（周一）", en: "Mon, Dec 22" },
  secondWeatherSummary: { ja: "昼前から雨、気温 6–9°C。屋内の聖地が安心。", zh: "上午开始下雨，气温 6–9°C。室内圣地更稳妥。", en: "Rain from late morning, 6–9°C. Indoor points are safer." },
  clarifyQuestion: { ja: "宇治ではどちらを優先しますか？", zh: "在宇治你想优先哪一边？", en: "Which side of Uji should come first?" },
  choiceShrines: { ja: "神社仏閣を中心に", zh: "以神社寺院为主", en: "Shrines and temples first" },
  choiceRiver: { ja: "宇治川沿いを歩く", zh: "沿宇治川散步", en: "Walk the riverbank" },
  choiceCafe: { ja: "カフェ休憩多めで", zh: "多安排咖啡休息", en: "More café breaks" },
  choiceStamps: { ja: "スタンプを集めたい", zh: "想收集印章", en: "Collect the stamps" },
  hoursDetailClosing: { ja: "17:00 閉門、最終入場 16:30", zh: "17:00 关门，最终入场 16:30", en: "Closes 17:00, last entry 16:30" },
  hoursDetailClosed: { ja: "毎週月曜は休館日", zh: "每周一闭馆", en: "Closed every Monday" },
  galleryTitle: { ja: "マイクロブロック一覧", zh: "微区块一览", en: "Micro-block gallery" },
  invalidNotice: { ja: "この回答は表示できません", zh: "这条回复无法显示", en: "This answer cannot be displayed" },
  transitUnit: { ja: "電車", zh: "电车", en: "train" },
  walkUnit: { ja: "徒歩", zh: "步行", en: "walk" },
  minutesUnit: { ja: "分", zh: "分钟", en: "min" },
  pointOpen: { ja: "営業中", zh: "营业中", en: "Open" },
  pointClosingSoon: { ja: "まもなく閉店", zh: "即将关门", en: "Closing soon" },
  pointClosed: { ja: "本日休業", zh: "今日休息", en: "Closed today" },
  pointHoursUnknown: { ja: "営業時間不明", zh: "营业时间不明", en: "Hours unknown" },
  resultSpotByodoin: { ja: "平等院", zh: "平等院", en: "Byōdō-in" },
  resultSpotUjiBridge: { ja: "宇治橋", zh: "宇治桥", en: "Uji Bridge" },
  resultSpotTale: { ja: "源氏物語ミュージアム", zh: "源氏物语博物馆", en: "Tale of Genji Museum" },
} as const satisfies Record<string, Record<StoryLocale, string>>;

export type MicroBlocksCopyKey = keyof typeof MICRO_BLOCKS_COPY;

export function microCopy(key: MicroBlocksCopyKey, locale: StoryLocale): string {
  return MICRO_BLOCKS_COPY[key][locale];
}

function storyPointHours(locale: StoryLocale): Record<PointHoursState, string> {
  return {
    open: microCopy("pointOpen", locale),
    closing_soon: microCopy("pointClosingSoon", locale),
    closed: microCopy("pointClosed", locale),
    hours_unknown: microCopy("pointHoursUnknown", locale),
  };
}

/** Localized `MicroBlockLabels` for a story locale — the chrome override the
 * renderer accepts through its `labels` prop in production too. */
export function microBlockStoryLabels(locale: StoryLocale) {
  return {
    transitUnit: microCopy("transitUnit", locale),
    walkUnit: microCopy("walkUnit", locale),
    minutesUnit: microCopy("minutesUnit", locale),
    pointHours: storyPointHours(locale),
    invalidBlockNotice: microCopy("invalidNotice", locale),
  };
}
