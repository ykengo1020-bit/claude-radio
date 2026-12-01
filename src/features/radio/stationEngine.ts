/**
 * ラジオ局の条件から次に流す動画を集める。
 * - 登録チャンネル系: DB から選ぶ（YouTube API を使わない）
 * - ジャンル: 急上昇（1 ユニット）→ 足りなければ検索
 * - 検索・AI 選局: search.list（100 ユニット）。結果はキャッシュされる
 */
import { rankCandidates, suggestQueries } from "@/features/ai-director/aiHelpers";
import { ipc } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import type { StationConfig, Video } from "@/types/youtube";
import { withWatchedDefault } from "./watchedFilter";

export interface ActiveStation {
  id: number | null;
  name: string;
  config: StationConfig;
  /** 検索の続きのページ */
  pageTokens: Record<string, string | null>;
  /** AI 選局で作った検索語 */
  aiQueries: string[] | null;
}

export const GENRES: { id: string; label: string; query: string }[] = [
  { id: "10", label: "音楽", query: "音楽 作業用" },
  { id: "20", label: "ゲーム", query: "ゲーム実況" },
  { id: "24", label: "エンタメ", query: "エンタメ" },
  { id: "22", label: "雑談・ブログ", query: "雑談 配信" },
  { id: "1", label: "アニメ・映画", query: "アニメ" },
  { id: "25", label: "ニュース", query: "ニュース" },
  { id: "27", label: "学び", query: "解説" },
  { id: "28", label: "科学・技術", query: "テクノロジー 解説" },
  { id: "17", label: "スポーツ", query: "スポーツ ハイライト" },
  { id: "23", label: "お笑い", query: "お笑い" },
];

export const DEFAULT_FILTERS = {
  excludeWatched: true,
  excludeLive: true,
  excludeShorts: true,
  shuffle: true,
} as const;

function passes(v: Video, c: StationConfig, exclude: Set<string>): boolean {
  if (exclude.has(v.id)) return false;
  if ((c.excludeShorts ?? true) && v.isShort) return false;
  if ((c.excludeLive ?? true) && (v.liveStatus === "live" || v.liveStatus === "upcoming")) return false;
  if (v.liveStatus === "upcoming") return false;
  if (c.excludeWatched !== false && v.watchStatus === "watched") return false;
  if (c.excludedChannelIds?.includes(v.channelId)) return false;
  if (c.minDuration && (v.durationSec ?? 0) < c.minDuration) return false;
  if (c.maxDuration && (v.durationSec ?? Infinity) > c.maxDuration) return false;
  return true;
}

function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j]!, r[i]!];
  }
  return r;
}

function durationParam(c: StationConfig): "short" | "medium" | "long" | undefined {
  if (c.minDuration && c.minDuration >= 20 * 60) return "long";
  if (c.minDuration && c.minDuration >= 4 * 60) return "medium";
  return undefined;
}

async function searchMore(station: ActiveStation, query: string, exclude: Set<string>): Promise<Video[]> {
  const key = query;
  if (station.pageTokens[key] === null) return []; // もう続きが無い
  const res = await ipc.ytSearch(query, {
    kind: "video",
    duration: durationParam(station.config),
    pageToken: station.pageTokens[key] ?? undefined,
    maxResults: 25,
  });
  station.pageTokens[key] = res.nextPageToken;
  return res.videos.filter((v) => passes(v, station.config, exclude));
}

/**
 * 次に流す動画を最大 count 件返す。exclude はキューや履歴に既にある動画 ID
 */
export async function nextBatch(station: ActiveStation, exclude: Set<string>, recentTitles: string[], count = 8): Promise<Video[]> {
  // 「視聴済みを除外」が指定されていなければ設定の値を使う
  const c = withWatchedDefault(station.config);
  const autoSelect = useSettingsStore.getState().settings.autoSelect;
  let pool: Video[] = [];

  switch (c.source) {
    case "all_channels":
    case "channels":
    case "category":
      pool = await ipc.radioLocalCandidates(c, [...exclude].slice(-500), autoSelect ? 30 : count * 2);
      break;
    case "genre": {
      if (!station.pageTokens["__chart"]) {
        station.pageTokens["__chart"] = "done";
        pool = (await ipc.ytChart(c.genreId ?? undefined, 50)).filter((v) => passes(v, c, exclude));
      }
      if (pool.length < count) {
        const g = GENRES.find((x) => x.id === c.genreId);
        pool = pool.concat(await searchMore({ ...station, config: c }, g?.query ?? "おすすめ", exclude));
      }
      if (c.shuffle ?? true) pool = shuffle(pool);
      break;
    }
    case "search":
      pool = await searchMore({ ...station, config: c }, c.query ?? "", exclude);
      if (c.shuffle ?? true) pool = shuffle(pool);
      break;
    case "ai": {
      if (!station.aiQueries) {
        station.aiQueries = (await suggestQueries(c.prompt ?? "", recentTitles)) ?? [c.prompt ?? "作業用 BGM"];
      }
      for (const q of station.aiQueries) {
        if (pool.length >= count * 2) break;
        pool = pool.concat(await searchMore({ ...station, config: c }, q, new Set([...exclude, ...pool.map((p) => p.id)])));
      }
      // 検索語を使い切ったら作り直す
      if (pool.length === 0) {
        station.aiQueries = null;
        station.pageTokens = {};
      }
      pool = shuffle(pool);
      break;
    }
  }

  const unique = [...new Map(pool.map((v) => [v.id, v])).values()].filter((v) => !exclude.has(v.id));
  if (autoSelect && unique.length > count) {
    const ranked = await rankCandidates(unique, recentTitles, count);
    if (ranked) return ranked;
  }
  return unique.slice(0, count);
}

export function describeStation(c: StationConfig): string {
  switch (c.source) {
    case "all_channels":
      return "登録チャンネルすべて";
    case "channels":
      return `選んだチャンネル（${c.channelIds?.length ?? 0}）`;
    case "category":
      return "カテゴリー";
    case "genre":
      return `ジャンル: ${GENRES.find((g) => g.id === c.genreId)?.label ?? ""}`;
    case "search":
      return `検索: ${c.query ?? ""}`;
    case "ai":
      return `AI 選局: ${c.prompt ?? ""}`;
  }
}
