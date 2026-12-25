import type {
  AnimeOverview,
  Itinerary,
  Point,
  PopularBangumi,
  SavedRoute,
  TimedItinerary,
} from "@animichi/contract";

export const MOCK_ORIGIN = "http://localhost:3000";
export const MOCK_CONVERSATION_ID = "s-uji";

export const MOCK_AUTH_STORAGE_KEY = "animichi.mock-auth";

const IMG = "/images";
/* Every committed dev-mock Uji URL resolves to the real shipped Uji route
 * asset; the `?shot=` tag lets the showcase capture proxy substitute the
 * richer artboard JPEGs without committing any binary to the repo. */
const UJI = `${IMG}/landing/route-uji.webp`;

function ujiShot(shot: string): string {
  return `${UJI}?shot=${shot}`;
}

/** Dev-mock field (reality) photos keyed by Point id — the walk compare and
 * the Act 2 postcard split-curtain read this only in dev-mock mode. */
export const MOCK_FIELD_PHOTO_URLS: Readonly<Record<string, string>> = {
  "uji-bridge": ujiShot("bridge-reality"),
};

const UJI_SHOTS: Readonly<Record<string, string>> = {
  "uji-bridge": ujiShot("bridge"),
  "uji-keihan": ujiShot("station"),
  "uji-shrine": ujiShot("shrine"),
  "uji-daikichiyama": ujiShot("daikichiyama"),
  "uji-byodoin": ujiShot("byodoin"),
};

/** A coherent offline dataset across four anime pilgrimage cities. */
export const mockPoints: readonly Point[] = [
  {
    id: "uji-bridge", name: "宇治橋", name_cn: "宇治桥", bangumi_id: "12345", episode: 1,
    screenshot_url: UJI_SHOTS["uji-bridge"] ?? "", latitude: 34.8913, longitude: 135.8076,
    title: "響け！ユーフォニアム", title_cn: "吹响吧！上低音号", city: "宇治",
  },
  {
    id: "uji-keihan", name: "京阪宇治駅", name_cn: "京阪宇治站", bangumi_id: "12345", episode: 1,
    screenshot_url: UJI_SHOTS["uji-keihan"] ?? "", latitude: 34.8906, longitude: 135.8076,
    title: "響け！ユーフォニアム", title_cn: "吹响吧！上低音号", city: "宇治",
  },
  {
    id: "uji-shrine", name: "宇治神社", name_cn: "宇治神社", bangumi_id: "12345", episode: 2,
    screenshot_url: UJI_SHOTS["uji-shrine"] ?? "", latitude: 34.8933, longitude: 135.8081,
    title: "響け！ユーフォニアム", title_cn: "吹响吧！上低音号", city: "宇治",
  },
  {
    id: "uji-daikichiyama", name: "大吉山展望台", name_cn: "大吉山展望台", bangumi_id: "12345", episode: 5,
    screenshot_url: UJI_SHOTS["uji-daikichiyama"] ?? "", latitude: 34.8895, longitude: 135.8072,
    title: "響け！ユーフォニアム", title_cn: "吹响吧！上低音号", city: "宇治",
  },
  {
    id: "uji-byodoin", name: "平等院鳳凰堂", name_cn: "平等院凤凰堂", bangumi_id: "12345", episode: 8,
    screenshot_url: UJI_SHOTS["uji-byodoin"] ?? "", latitude: 34.8894, longitude: 135.8079,
    title: "響け！ユーフォニアム", title_cn: "吹响吧！上低音号", city: "宇治",
  },
  {
    id: "hida-station", name: "飛騨古川駅", name_cn: "飞驒古川站", bangumi_id: "1001", episode: 1,
    screenshot_url: `${IMG}/landing/route-suga.webp`, latitude: 36.2385, longitude: 137.1862,
    cover_url: `${IMG}/landing/route-suga.webp`,
    title: "君の名は。", title_cn: "你的名字。", city: "飛騨",
  },
  {
    id: "hida-suga", name: "気多若宮神社の階段", name_cn: "气多若宫神社阶梯", bangumi_id: "1001", episode: 2,
    screenshot_url: `${IMG}/landing/suga-shrine-reality-perspective-v2.webp`, latitude: 36.2401, longitude: 137.1846,
    title: "君の名は。", title_cn: "你的名字。", city: "飛騨",
  },
  {
    id: "tokyo-suga", name: "須賀神社の階段", name_cn: "须贺神社阶梯", bangumi_id: "1001", episode: 12,
    screenshot_url: `${IMG}/landing/suga-shrine-anime-source.webp`, latitude: 35.6852, longitude: 139.7195,
    title: "君の名は。", title_cn: "你的名字。", city: "東京",
  },
  {
    id: "kagoshima-bridge", name: "大三橋", name_cn: "大三桥", bangumi_id: "1002", episode: 1,
    screenshot_url: `${IMG}/landing/route-sangubashi.webp`, latitude: 31.5966, longitude: 130.5571,
    title: "すずめの戸締まり", title_cn: "铃芽之旅", city: "鹿児島",
  },
  {
    id: "munakata-shrine", name: "宗像大社", name_cn: "宗像大社", bangumi_id: "1002", episode: 4,
    screenshot_url: `${IMG}/landing/torii.svg`, latitude: 33.8307, longitude: 130.5146,
    title: "すずめの戸締まり", title_cn: "铃芽之旅", city: "福岡",
  },
  {
    id: "toyosato-school", name: "旧豊郷小学校", name_cn: "旧丰乡小学校", bangumi_id: "1003", episode: 1,
    screenshot_url: `${IMG}/landing/suga-shrine-reality-perspective-v2.webp`, latitude: 35.2267, longitude: 136.2422,
    title: "けいおん！", title_cn: "轻音少女", city: "滋賀",
  },
  {
    id: "kyoto-kamo", name: "鴨川デルタ", name_cn: "鸭川三角洲", bangumi_id: "1003", episode: 3,
    screenshot_url: `${IMG}/landing/suga-shrine-anime-source.webp`, latitude: 35.0047, longitude: 135.7709,
    title: "けいおん！", title_cn: "轻音少女", city: "京都",
  },
];

/** Point ids grouped by their work, used by both catalog and chat cards. */
export const MOCK_POINT_IDS_BY_BANGUMI: Readonly<Record<string, readonly string[]>> = {
  "12345": ["uji-bridge", "uji-keihan", "uji-shrine", "uji-daikichiyama", "uji-byodoin"],
  "1001": ["hida-station", "hida-suga", "tokyo-suga"],
  "1002": ["kagoshima-bridge", "munakata-shrine"],
  "1003": ["toyosato-school", "kyoto-kamo"],
};

export const mockAnimeOverviews: Readonly<Record<string, AnimeOverview>> = {
  "12345": {
    bangumi_id: "12345", points_length: 5,
    title: "響け！ユーフォニアム", title_cn: "吹响吧！上低音号",
    circles: [{ region: "宇治", count: 5, lat: 34.8913, lng: 135.8076 }],
    scenes: [
      { id: "uji-bridge", name: "宇治橋の夕景", screenshot_url: UJI_SHOTS["uji-bridge"] ?? "", shot_count: 8, lat: 34.8913, lng: 135.8076, city: "宇治" },
      { id: "uji-byodoin", name: "平等院鳳凰堂の参道", screenshot_url: UJI_SHOTS["uji-byodoin"] ?? "", shot_count: 6, lat: 34.8894, lng: 135.8077, city: "宇治" },
      { id: "uji-daikichiyama", name: "大吉山の夜景", screenshot_url: UJI_SHOTS["uji-daikichiyama"] ?? "", shot_count: 5, lat: 34.8895, lng: 135.8072, city: "宇治" },
      { id: "uji-shrine", name: "宇治神社の参道", screenshot_url: UJI_SHOTS["uji-shrine"] ?? "", shot_count: 4, lat: 34.8909, lng: 135.8073, city: "宇治" },
      { id: "uji-keihan", name: "京阪宇治駅のホーム", screenshot_url: UJI_SHOTS["uji-keihan"] ?? "", shot_count: 3, lat: 34.8917, lng: 135.8076, city: "宇治" },
    ],
    sample_itineraries: [{ region: "宇治", point_ids: ["uji-bridge", "uji-keihan", "uji-shrine", "uji-daikichiyama"] }],
    points: [
      { id: "uji-keihan", name: "京阪宇治駅のホーム", screenshot_url: UJI_SHOTS["uji-keihan"] ?? "", episode: 1, time_seconds: 120, lat: 34.8917, lng: 135.8076, city: "宇治" },
      { id: "uji-bridge", name: "宇治橋の夕景", screenshot_url: UJI_SHOTS["uji-bridge"] ?? "", episode: 1, time_seconds: 480, lat: 34.8913, lng: 135.8076, city: "宇治" },
      { id: "uji-byodoin", name: "平等院鳳凰堂の参道", screenshot_url: UJI_SHOTS["uji-byodoin"] ?? "", episode: 2, time_seconds: 200, lat: 34.8894, lng: 135.8077, city: "宇治" },
      { id: "uji-shrine", name: "宇治神社の参道", screenshot_url: UJI_SHOTS["uji-shrine"] ?? "", episode: 2, time_seconds: 620, lat: 34.8909, lng: 135.8073, city: "宇治" },
      { id: "uji-daikichiyama", name: "大吉山の夜景", screenshot_url: UJI_SHOTS["uji-daikichiyama"] ?? "", episode: 3, time_seconds: 90, lat: 34.8895, lng: 135.8072, city: "宇治" },
    ],
  },
  "1001": {
    bangumi_id: "1001", title: "君の名は。", title_cn: "你的名字。", points_length: 3,
    circles: [
      { region: "飛騨", count: 2, lat: 36.2385, lng: 137.1862 },
      { region: "東京", count: 1, lat: 35.6852, lng: 139.7195 },
    ],
    scenes: [
      { id: "hida-suga", name: "須賀神社の階段（飛騨）", screenshot_url: `${IMG}/landing/suga-shrine-reality-perspective-v2.webp`, shot_count: 7, lat: 36.2401, lng: 137.1846, city: "飛騨" },
      { id: "tokyo-suga", name: "須賀神社の階段（東京）", screenshot_url: `${IMG}/landing/suga-shrine-anime-source.webp`, shot_count: 6, lat: 35.6852, lng: 139.7195, city: "東京" },
    ],
    sample_itineraries: [{ region: "飛騨", point_ids: ["hida-station", "hida-suga"] }],
    points: [
      { id: "hida-station", name: "飛騨古川駅", screenshot_url: null, episode: 1, time_seconds: 300, lat: 36.2381, lng: 137.1863, city: "飛騨" },
      { id: "hida-suga", name: "須賀神社の階段（飛騨）", screenshot_url: `${IMG}/landing/suga-shrine-reality-perspective-v2.webp`, episode: 1, time_seconds: 540, lat: 36.2401, lng: 137.1846, city: "飛騨" },
      { id: "tokyo-suga", name: "須賀神社の階段（東京）", screenshot_url: `${IMG}/landing/suga-shrine-anime-source.webp`, episode: 2, time_seconds: 60, lat: 35.6852, lng: 139.7195, city: "東京" },
    ],
  },
  "1002": {
    bangumi_id: "1002", title: "すずめの戸締まり", title_cn: "铃芽之旅", points_length: 2,
    circles: [
      { region: "鹿児島", count: 1, lat: 31.5966, lng: 130.5571 },
      { region: "福岡", count: 1, lat: 33.8307, lng: 130.5146 },
    ],
    scenes: [{ id: "kagoshima-bridge", name: "大三橋の朝", screenshot_url: `${IMG}/landing/route-sangubashi.webp`, shot_count: 4, lat: 31.5966, lng: 130.5571, city: "鹿児島" }],
    sample_itineraries: [{ region: "九州", point_ids: ["kagoshima-bridge", "munakata-shrine"] }],
    points: [
      { id: "kagoshima-bridge", name: "大三橋の朝", screenshot_url: `${IMG}/landing/route-sangubashi.webp`, episode: 1, time_seconds: 150, lat: 31.5966, lng: 130.5571, city: "鹿児島" },
      { id: "munakata-shrine", name: "宗像大社", screenshot_url: null, episode: 1, time_seconds: 700, lat: 33.8307, lng: 130.5146, city: "福岡" },
    ],
  },
  "1003": {
    bangumi_id: "1003", title: "けいおん！", title_cn: "轻音少女", points_length: 2,
    circles: [
      { region: "滋賀", count: 1, lat: 35.2267, lng: 136.2422 },
      { region: "京都", count: 1, lat: 35.0047, lng: 135.7709 },
    ],
    scenes: [{ id: "toyosato-school", name: "旧豊郷小学校", screenshot_url: `${IMG}/compare/real.jpg`, shot_count: 3, lat: 35.2267, lng: 136.2422, city: "滋賀" }],
    sample_itineraries: [{ region: "近畿", point_ids: ["toyosato-school", "kyoto-kamo"] }],
    points: [
      { id: "toyosato-school", name: "旧豊郷小学校", screenshot_url: `${IMG}/compare/real.jpg`, episode: 1, time_seconds: 200, lat: 35.2267, lng: 136.2422, city: "滋賀" },
      { id: "kyoto-kamo", name: "鴨川デルタ", screenshot_url: null, episode: 1, time_seconds: 800, lat: 35.0047, lng: 135.7709, city: "京都" },
    ],
  },
};

export const mockPopular: readonly PopularBangumi[] = [
  { bangumi_id: "12345", title: "響け！ユーフォニアム", title_cn: "吹响吧！上低音号", cover_url: UJI_SHOTS["uji-bridge"] ?? "", city: "宇治", points_count: 5, rating: 8.6 },
  { bangumi_id: "1001", title: "君の名は。", title_cn: "你的名字。", cover_url: `${IMG}/landing/route-suga.webp`, city: "飛騨", points_count: 3, rating: 8.4 },
  { bangumi_id: "1002", title: "すずめの戸締まり", title_cn: "铃芽之旅", cover_url: `${IMG}/landing/route-sangubashi.webp`, city: "鹿児島", points_count: 2, rating: 8.1 },
  { bangumi_id: "1003", title: "けいおん！", title_cn: "轻音少女", cover_url: null, city: "滋賀", points_count: 2, rating: 8.3 },
];

export const mockSavedRoutes: SavedRoute[] = [
  {
    id: "11111111-1111-4111-8111-111111111111", title: "宇治・黄檗 夕景半日しおり",
    point_ids: ["uji-keihan", "uji-bridge", "uji-shrine", "uji-daikichiyama"],
    status: "saved", saved_at: "2026-10-04T08:30:00.000Z", updated_at: "2026-10-04T08:30:00.000Z",
  },
  {
    id: "22222222-2222-4222-8222-222222222222", title: "飛騨から東京へ",
    point_ids: ["hida-station", "hida-suga", "tokyo-suga"],
    status: "draft", saved_at: null, updated_at: "2026-10-06T12:15:00.000Z",
  },
  {
    id: "33333333-3333-4333-8333-333333333333", title: "九州の扉をたどる",
    point_ids: ["kagoshima-bridge", "munakata-shrine"],
    status: "completed", saved_at: "2026-09-21T06:00:00.000Z", updated_at: "2026-09-23T10:00:00.000Z",
  },
];

export function findPoint(id: string): Point | undefined {
  return mockPoints.find((point) => point.id === id);
}

export function findAnimeOverview(bangumiId: string): AnimeOverview | undefined {
  return mockAnimeOverviews[bangumiId];
}

function clock(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

const STOP_START_MINUTES = 9 * 60;
const STOP_STRIDE_MINUTES = 35;
const STOP_DWELL_MINUTES = 20;
const WALK_MINUTES = 15;
const WALK_DISTANCE_METERS = 1100;

function stopFor(point: Point, index: number) {
  const start = STOP_START_MINUTES + index * STOP_STRIDE_MINUTES;
  return {
    cluster_id: point.id, name: point.name,
    arrive: clock(start), depart: clock(start + STOP_DWELL_MINUTES),
    dwell_minutes: STOP_DWELL_MINUTES, lat: point.latitude, lng: point.longitude, photo_count: 1,
  };
}

function legAt(points: readonly Point[], index: number) {
  const from = points[index];
  const to = points[index + 1];
  if (from === undefined || to === undefined) return [];
  return [{
    from_id: from.id, to_id: to.id, mode: "walk" as const,
    duration_minutes: WALK_MINUTES, distance_m: WALK_DISTANCE_METERS,
  }];
}

function timedItinerary(points: readonly Point[]): TimedItinerary {
  const legs = points.flatMap((_, index) => legAt(points, index));
  const minutes = points.length * STOP_DWELL_MINUTES + legs.length * WALK_MINUTES;
  return {
    stops: points.map(stopFor), legs, total_minutes: minutes,
    total_distance_m: legs.length * WALK_DISTANCE_METERS,
    spot_count: points.length, pacing: "normal", start_time: "09:00",
  };
}

function firstFields(first: Point | undefined) {
  return {
    ...(first?.cover_url === undefined ? {} : { cover_url: first.cover_url }),
    ...(first?.title === undefined ? {} : { anime_title: first.title }),
    ...(first?.title_cn === undefined ? {} : { anime_title_cn: first.title_cn }),
  };
}

function isPoint(point: Point | undefined): point is Point {
  return point !== undefined;
}

/** Build a deterministic, contract-shaped itinerary over known mock points. */
export function buildMockItinerary(pointIds: readonly string[]): Itinerary {
  const ordered = pointIds.map(findPoint).filter(isPoint);
  return {
    id: "mock-itinerary", version: "1",
    ordered_points: ordered, point_count: ordered.length,
    ...firstFields(ordered[0]), timed_itinerary: timedItinerary(ordered),
  };
}

export function mockSavedRouteTitle(pointIds: readonly string[]): string {
  const first = pointIds.map(findPoint).find((point) => point !== undefined);
  return first?.city === undefined ? "オフライン巡礼ルート" : `${first.city}の聖地巡礼`;
}
