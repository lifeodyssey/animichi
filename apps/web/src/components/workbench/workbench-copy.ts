/**
 * Trilingual copy surface for the `/chat` workbench composition (ja/zh/en).
 * Actionable copy is localized per locale; Japanese proper nouns (place
 * names, anime titles) stay Japanese and are marked `lang="ja"` where the
 * document language differs. No component hardcodes a string: every label
 * flows through `workbenchCopy` so the Storybook toolbar matrix and the
 * route render the same vocabulary.
 */

export type WorkbenchLocale = "ja" | "zh" | "en";

import type { DeferredAuthLabels } from "../../features/deferred-auth/lib/labels";

const WORKBENCH_COPY = {
  paneSwitcherLabel: { ja: "ワークベンチの画面切り替え", zh: "工作台面板切换", en: "Workbench panes" },
  conversationTab: { ja: "会話", zh: "对话", en: "Chat" },
  draftTab: { ja: "下書き", zh: "草稿", en: "Draft" },
  mapTab: { ja: "地図", zh: "地图", en: "Map" },
  promptLabel: { ja: "キツネへのお願い", zh: "对狐狸的请求", en: "Ask the fox" },
  promptPlaceholder: {
    ja: "作品名・駅名を入力して巡礼ルートを相談…",
    zh: "输入作品名或站名，开始圣地路线咨询…",
    en: "Enter an anime or station to plan a pilgrimage…",
  },
  dockPromptPlaceholder: { ja: "条件を追加…", zh: "添加条件…", en: "Add a condition…" },
  sendLabel: { ja: "順路を組む", zh: "编排顺路", en: "Send" },
  dockSendLabel: { ja: "再計算", zh: "重新编排", en: "Send" },
  attachLabel: { ja: "スクリーンショットを添える", zh: "添加截图", en: "Attach a screenshot" },
  attachChipLabel: { ja: "スクショ特定", zh: "截图识别", en: "Screenshot" },
  nearbyChipLabel: { ja: "近くから探す", zh: "从附近找", en: "Nearby" },
  nearbyQuery: {
    ja: "宇治の近くで半日で巡る聖地巡礼ルートを組んで",
    zh: "帮我规划宇治附近半天能走完的圣地巡礼路线",
    en: "Plan a half-day anime pilgrimage route near Uji",
  },
  composerBusy: { ja: "キツネが考え中です", zh: "狐狸正在思考", en: "The fox is thinking" },
  transcriptLabel: { ja: "会話の記録", zh: "对话记录", en: "Transcript" },
  userTurnLabel: { ja: "あなた", zh: "你", en: "You" },
  assistantTurnLabel: { ja: "コンちゃん", zh: "コンちゃん", en: "The fox" },
  emptyConversationTitle: {
    ja: "今日はどの作品の聖地を歩きますか？",
    zh: "今天想去哪部作品的圣地走走？",
    en: "Start planning your pilgrimage",
  },
  emptyConversationHint: {
    ja: "登録不要 · 作品名や駅名から、電車＋徒歩の半日しおりを組みます",
    zh: "无需注册 · 输入作品名或站名，编排电车＋步行的半日行程",
    en: "No sign-in needed · Turn a title or station into a half-day transit + walk plan",
  },
  starter1Label: {
    ja: "響け！ユーフォニアム · 宇治川〜大吉山の夕景半日コース",
    zh: "吹响吧！上低音号 · 宇治川〜大吉山夕景半日路线",
    en: "Sound! Euphonium · Uji River to Daikichiyama sunset half-day",
  },
  starter1Query: {
    ja: "京阪宇治から半日で『響け！ユーフォニアム』の代表画角を夕景の大吉山まで巡るルートを組んで",
    zh: "从京阪宇治出发，半天巡礼《吹响吧！上低音号》宇治川到大吉山夕景路线",
    en: "Half-day Sound! Euphonium pilgrimage route from Keihan Uji to Daikichiyama sunset",
  },
  starter2Label: {
    ja: "君の名は。 · 四ツ谷駅〜須賀神社男坂の朝逆光ルート",
    zh: "你的名字。 · 四谷站〜须贺神社男坂清晨路线",
    en: "Your Name. · Yotsuya Station to Suga Shrine steps",
  },
  starter2Query: {
    ja: "四ツ谷駅から『君の名は。』の須賀神社男坂を巡る半日ルートを組んで",
    zh: "从四谷站出发规划《你的名字。》须贺神社男坂半日巡礼路线",
    en: "Half-day Your Name. route from Yotsuya Station to Suga Shrine steps",
  },
  starter3Label: {
    ja: "ゆるキャン△ · 身延〜本栖湖ビューポイント巡り",
    zh: "摇曳露营△ · 身延〜本栖湖观景点巡礼",
    en: "Laid-Back Camp · Minobu to Lake Motosu viewpoints",
  },
  starter3Query: {
    ja: "『ゆるキャン△』の身延から本栖湖を回る巡礼ルートを組んで",
    zh: "规划《摇曳露营△》从身延到本栖湖的巡礼路线",
    en: "Laid-Back Camp pilgrimage route from Minobu to Lake Motosu",
  },
  starterListLabel: { ja: "おすすめの巡礼コース例", zh: "推荐巡礼路线示例", en: "Suggested pilgrimage starters" },
  draftCountBadge: { ja: "{count} 駅案", zh: "{count} 站方案", en: "{count}-stop draft" },
  saveDraftShort: { ja: "しおりを保存", zh: "保存行程", en: "Save the itinerary" },
  saveGuestHint: { ja: "保存時のみ軽量ログイン", zh: "仅保存时轻量登录", en: "Sign in only when saving" },
  openMapButton: { ja: "地図を見る", zh: "查看地图", en: "View map" },
  closeMapButton: { ja: "地図を閉じる", zh: "关闭地图", en: "Close map" },
  mapDrawerTitle: { ja: "聖地マップ", zh: "圣地地图", en: "Pilgrimage map" },
  mapHudCount: { ja: "{count} か所表示中", zh: "已显示 {count} 处", en: "{count} spots shown" },
  mapPreviewTapHint: { ja: "タップで地図を開く", zh: "轻点展开完整地图", en: "Tap to open map" },
  closePostcardLabel: { ja: "ポストカードを閉じる", zh: "关闭明信片", en: "Close postcard" },
  postcardAriaLabel: { ja: "聖地画角ポストカード", zh: "圣地画角明信片", en: "Pilgrimage spot postcard" },
  episodePrefix: { ja: "第{ep}話", zh: "第{ep}集", en: "Ep. {ep}" },
  animeTag: { ja: "アニメ原作", zh: "动画原作", en: "Anime frame" },
  realTag: { ja: "現地実景", zh: "实地实景", en: "Real view" },
  hankoVisited: { ja: "巡礼済", zh: "已巡礼", en: "Visited" },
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
  errorUnsupportedFile: { ja: "画像ファイルを選んでください（PNG・JPEG・WebP）", zh: "请选择图片文件（PNG、JPEG、WebP）", en: "Choose an image file (PNG, JPEG, or WebP)" },
  errorFileTooLarge: { ja: "画像は5MBまでです。小さい画像を選んでください", zh: "图片最大 5MB，请选择更小的图片", en: "Images must be 5 MB or smaller — pick a smaller one" },
  errorFilesRequired: { ja: "画像が選ばれていません", zh: "没有选择图片", en: "No image was selected" },
  dismissErrorLabel: { ja: "エラーを閉じる", zh: "关闭错误提示", en: "Dismiss the error" },
  recognitionStripLabel: { ja: "写真から見つけた聖地の候補", zh: "从照片中找到的圣地候选", en: "Candidates recognized from your screenshots" },
  recognitionClarificationLabel: { ja: "キツネからの確認", zh: "狐狸的确认", en: "The fox asks" },
  candidatePlanLabel: { ja: "この聖地で旅程を立てる", zh: "用这个圣地规划行程", en: "Plan around this Point" },
  confidenceLabel: { ja: "確からしさ", zh: "置信度", en: "confidence" },
} as const satisfies Record<string, Record<WorkbenchLocale, string>>;

/** Trilingual `DeferredAuthDrawer` copy — the drawer's labels prop is
 * intentionally flat so this table maps 1:1 onto `DeferredAuthLabels`. */
const DRAWER_COPY = {
  drawerTitle: { ja: "旅程を保存する", zh: "保存行程", en: "Save the itinerary" },
  saveHint: { ja: "ログインすると、この旅程をどの端末からでも開けます。", zh: "登录后可以在任何设备上打开这段行程。", en: "Sign in and this itinerary opens on any device." },
  emailLabel: { ja: "メールアドレス", zh: "邮箱地址", en: "Email address" },
  emailPlaceholder: { ja: "you@example.com", zh: "you@example.com", en: "you@example.com" },
  emailRequiredError: { ja: "メールアドレスを入力してください", zh: "请输入邮箱地址", en: "Enter your email address" },
  emailInvalidError: { ja: "メールアドレスの形式が正しくありません", zh: "邮箱格式不正确", en: "That does not look like an email address" },
  submitLabel: { ja: "マジックリンクを送る", zh: "发送魔法链接", en: "Send the magic link" },
  sendingLabel: { ja: "送信中…", zh: "发送中…", en: "Sending…" },
  sentHeading: { ja: "メールを送りました", zh: "邮件已发送", en: "Email sent" },
  sentBody: { ja: "届いたリンクを開くとログインが完了します。", zh: "打开邮件中的链接即可完成登录。", en: "Open the link in the email to finish signing in." },
  resendLabel: { ja: "もう一度送る", zh: "重新发送", en: "Send again" },
  changeEmailLabel: { ja: "メールアドレスを変更", zh: "更换邮箱", en: "Change email" },
  closeLabel: { ja: "閉じる", zh: "关闭", en: "Close" },
  checkingAuthLabel: { ja: "ログイン状態を確認しています", zh: "正在确认登录状态", en: "Checking your sign-in" },
  claimBody: { ja: "ゲストの下書きをアカウントに引き継ぎます。", zh: "将把游客草稿接管到账户。", en: "Your guest draft moves into your account." },
  claimingLabel: { ja: "下書きを引き継いでいます", zh: "正在接管草稿", en: "Claiming the draft" },
  claimedHeading: { ja: "引き継ぎが完了しました", zh: "接管完成", en: "All claimed" },
  claimedBody: { ja: "この端末の下書きはアカウントに保存されました。", zh: "此设备上的草稿已保存到账户。", en: "The draft on this device now lives in your account." },
  claimErrorTitle: { ja: "引き継げませんでした", zh: "无法接管", en: "The claim failed" },
  claimErrorHint: { ja: "電波の届く場所でもう一度お試しください。", zh: "请在网络良好的地方重试。", en: "Try again where the signal is better." },
  sendErrorTitle: { ja: "メールを送れませんでした", zh: "邮件发送失败", en: "The email could not be sent" },
  sendErrorHint: { ja: "時間をおいてもう一度お試しください。", zh: "请稍后再试。", en: "Wait a moment and try again." },
  retryLabel: { ja: "もう一度試す", zh: "重试", en: "Try again" },
} as const satisfies Record<string, Record<WorkbenchLocale, string>>;

/** The full `DeferredAuthLabels` surface in one workbench locale — built as
 * an explicitly typed object so a drift between the drawer keys and the
 * labels interface fails typecheck instead of slipping past a blind cast. */
export function deferredAuthLabelsFor(locale: WorkbenchLocale): DeferredAuthLabels {
  const pick = (key: keyof typeof DRAWER_COPY): string => DRAWER_COPY[key][locale];
  const email = { emailLabel: pick("emailLabel"), emailPlaceholder: pick("emailPlaceholder"), emailRequiredError: pick("emailRequiredError"), emailInvalidError: pick("emailInvalidError") };
  const sending = { submitLabel: pick("submitLabel"), sendingLabel: pick("sendingLabel"), sentHeading: pick("sentHeading"), sentBody: pick("sentBody"), resendLabel: pick("resendLabel"), changeEmailLabel: pick("changeEmailLabel") };
  const claim = { checkingAuthLabel: pick("checkingAuthLabel"), claimBody: pick("claimBody"), claimingLabel: pick("claimingLabel"), claimedHeading: pick("claimedHeading"), claimedBody: pick("claimedBody"), claimErrorTitle: pick("claimErrorTitle"), claimErrorHint: pick("claimErrorHint") };
  const errors = { sendErrorTitle: pick("sendErrorTitle"), sendErrorHint: pick("sendErrorHint"), retryLabel: pick("retryLabel"), closeLabel: pick("closeLabel"), drawerTitle: pick("drawerTitle"), saveHint: pick("saveHint") };
  return { ...email, ...sending, ...claim, ...errors } satisfies DeferredAuthLabels;
}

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
