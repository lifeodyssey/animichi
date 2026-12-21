/**
 * Trilingual copy surface for the `/chat` workbench composition (ja/zh/en).
 * Actionable copy is localized per locale; Japanese proper nouns (place
 * names, anime titles) stay Japanese and are marked `lang="ja"` where the
 * document language differs. No component hardcodes a string: every label
 * flows through `workbenchCopy` so the Storybook toolbar matrix and the
 * route render the same vocabulary.
 */

export type WorkbenchLocale = "ja" | "zh" | "en";

const WORKBENCH_COPY = {
  conversationPaneLabel: { ja: "コンシェルジュとの会話", zh: "与向导的对话", en: "Conversation with the fox" },
  draftPaneLabel: { ja: "下書きパネル", zh: "草稿面板", en: "Draft pane" },
  mapPaneLabel: { ja: "聖地の地図パネル", zh: "圣地地图面板", en: "Pilgrimage map pane" },
  paneSwitcherLabel: { ja: "ワークベンチの画面切り替え", zh: "工作台面板切换", en: "Workbench panes" },
  conversationTab: { ja: "会話", zh: "对话", en: "Chat" },
  draftTab: { ja: "下書き", zh: "草稿", en: "Draft" },
  mapTab: { ja: "地図", zh: "地图", en: "Map" },
  promptLabel: { ja: "キツネへのお願い", zh: "对狐狸的请求", en: "Ask the fox" },
  promptPlaceholder: { ja: "例: 宇治でユーフォの聖地を半日で", zh: "例：在宇治半天巡礼 Eupho 圣地", en: "e.g. half a day in Uji for Eupho" },
  sendLabel: { ja: "送る", zh: "发送", en: "Send" },
  attachLabel: { ja: "スクリーンショットを添える", zh: "添加截图", en: "Attach a screenshot" },
  composerBusy: { ja: "キツネが考え中です", zh: "狐狸正在思考", en: "The fox is thinking" },
  transcriptLabel: { ja: "会話の記録", zh: "对话记录", en: "Transcript" },
  userTurnLabel: { ja: "あなた", zh: "你", en: "You" },
  assistantTurnLabel: { ja: "キツネ", zh: "狐狸", en: "The fox" },
  emptyConversationTitle: { ja: "聖地巡礼の相談をはじめましょう", zh: "开始圣地巡礼的商量吧", en: "Start planning your pilgrimage" },
  emptyConversationHint: {
    ja: "作品名やスクリーンショットを送ると、キツネが旅程を組み立てます",
    zh: "发送作品名或截图，狐狸就会编排行程",
    en: "Send a work title or a screenshot and the fox builds your itinerary",
  },
  guidanceIdle: { ja: "キツネはお伺いを待っています", zh: "狐狸在等你开口", en: "The fox is listening" },
  guidanceRecognizing: { ja: "場面を読み取っています…", zh: "正在辨认画面…", en: "Recognizing the scene…" },
  guidancePlanning: { ja: "巡る順番を考えています…", zh: "正在规划巡礼顺序…", en: "Planning the order of stops…" },
  guidanceCurating: { ja: "旅程を整えています…", zh: "正在整理行程…", en: "Curating the itinerary…" },
  guidanceDraftReady: { ja: "下書きができました。確認してください", zh: "草稿完成了，请确认", en: "The draft is ready — take a look" },
  guidanceSaving: { ja: "旅程を保存しています…", zh: "正在保存行程…", en: "Saving the itinerary…" },
  guidanceError: { ja: "うまく進みませんでした。もう一度試してください", zh: "进展不顺利，请再试一次", en: "Something went wrong — please try again" },
  guidanceStatusLabel: { ja: "キツネの様子", zh: "狐狸的状态", en: "Fox status" },
  bridgeLabel: { ja: "エージェントブリッジ", zh: "代理桥", en: "Agent bridge" },
  saveTitleDefault: { ja: "宇治の巡礼", zh: "宇治巡礼", en: "Uji pilgrimage" },
  microBlocksLabel: { ja: "キツネからの提案", zh: "狐狸的建议", en: "Suggestions from the fox" },
  openPaneHint: { ja: "左右キーで画面を切り替えられます", zh: "用左右方向键切换面板", en: "Use the arrow keys to switch panes" },
} as const satisfies Record<string, Record<WorkbenchLocale, string>>;

export type WorkbenchCopyKey = keyof typeof WORKBENCH_COPY;

/** One line of workbench copy in one locale. */
export function workbenchCopy(key: WorkbenchCopyKey, locale: WorkbenchLocale): string {
  return WORKBENCH_COPY[key][locale];
}

/** Reads the Storybook toolbar locale globals into a workbench locale. */
export function workbenchLocaleOf(globals: unknown): WorkbenchLocale {
  const locale = typeof globals === "object" && globals !== null ? (globals as Record<string, unknown>).locale : undefined;
  return locale === "zh" || locale === "en" ? locale : "ja";
}

export type GuidanceKey =
  | "guidanceIdle"
  | "guidanceRecognizing"
  | "guidancePlanning"
  | "guidanceCurating"
  | "guidanceDraftReady"
  | "guidanceSaving"
  | "guidanceError";

export type WorkbenchCopy = Readonly<Record<WorkbenchCopyKey, string> & { readonly locale: WorkbenchLocale }>;

/** The whole workbench copy surface in one locale, for memoized props. */
export function workbenchCopyFor(locale: WorkbenchLocale): WorkbenchCopy {
  const entries = Object.keys(WORKBENCH_COPY).map((key) => [key, WORKBENCH_COPY[key as WorkbenchCopyKey][locale]]);
  return { ...Object.fromEntries(entries), locale } as WorkbenchCopy;
}
