/**
 * 会話以外で AI を使う処理（AI 選局ラジオの検索語づくり、自動選局、おすすめ）。
 * どれも失敗したら null を返し、呼び出し側は AI なしの方法に切り替える。
 */
import { ipc } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import type { Video } from "@/types/youtube";

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced?.[1] ?? text;
  const start = body.search(/[[{]/);
  if (start < 0) return null;
  for (let end = body.length; end > start; end--) {
    try {
      return JSON.parse(body.slice(start, end));
    } catch {
      /* 末尾を削って再挑戦 */
    }
  }
  return null;
}

async function ask(system: string, user: string): Promise<string | null> {
  try {
    const provider = useSettingsStore.getState().settings.aiProvider;
    const res = await ipc.aiChat({ system, messages: [{ role: "user", content: user }], tools: [] }, provider);
    return res.message.content;
  } catch {
    return null;
  }
}

/** 気分や指示から YouTube の検索語を作る（最大 3 個） */
export async function suggestQueries(prompt: string, recentTitles: string[]): Promise<string[] | null> {
  const text = await ask(
    [
      "あなたは YouTube ラジオの選曲担当です。利用者の要望に合う動画を見つけるための YouTube 検索語を考えます。",
      '出力は JSON だけ: {"queries": ["検索語1", "検索語2"]}',
      "検索語は日本語または英語で 2〜3 個。具体的に（例: 「作業用 lofi 1時間」「マイクラ 雑談 配信」）。",
    ].join("\n"),
    `要望: ${prompt}\n最近聴いた動画: ${recentTitles.slice(0, 10).join(" / ") || "なし"}`,
  );
  if (!text) return null;
  const v = extractJson(text) as { queries?: unknown } | null;
  const qs = Array.isArray(v?.queries) ? v.queries.filter((q): q is string => typeof q === "string" && q.trim() !== "") : [];
  return qs.length ? qs.slice(0, 3) : null;
}

/** 候補の中から、次に流す順番を AI に選ばせる（自動選局） */
export async function rankCandidates(candidates: Video[], recentTitles: string[], count: number): Promise<Video[] | null> {
  if (candidates.length <= 1) return candidates;
  const list = candidates
    .slice(0, 30)
    .map((v, i) => `${i}: ${v.title}（${v.channelTitle}${v.durationSec ? `・${Math.round(v.durationSec / 60)}分` : ""}）`)
    .join("\n");
  const text = await ask(
    [
      "あなたは YouTube ラジオの選曲担当です。最近の再生傾向に合い、流れが自然になるように次に流す動画を選びます。",
      '出力は JSON だけ: {"order": [番号, 番号, ...]}',
    ].join("\n"),
    `最近聴いた動画:\n${recentTitles.slice(0, 10).join("\n") || "なし"}\n\n候補:\n${list}\n\n${count} 個選んでください。`,
  );
  if (!text) return null;
  const v = extractJson(text) as { order?: unknown } | null;
  if (!Array.isArray(v?.order)) return null;
  const picked = v.order
    .map((n) => (typeof n === "number" ? candidates[n] : undefined))
    .filter((x): x is Video => x != null);
  const unique = [...new Map(picked.map((p) => [p.id, p])).values()];
  return unique.length ? unique.slice(0, count) : null;
}

/** ホーム用: 再生傾向から「次に聴くと良さそうなもの」の検索語を作る */
export async function recommendationQueries(recentTitles: string[], channelNames: string[]): Promise<string[] | null> {
  if (recentTitles.length === 0 && channelNames.length === 0) return null;
  return suggestQueries(
    `最近の再生傾向と登録チャンネル（${channelNames.slice(0, 10).join("、") || "なし"}）から、まだ見ていなさそうで好みに合う動画`,
    recentTitles,
  );
}

// ── 高度なおすすめ（プロフィール × 候補 → AI が理由つきで選ぶ） ──────────

export interface Recommendation {
  video: Video;
  reason: string | null;
}

export interface RecommendationResult {
  theme: string | null;
  queries: string[];
  items: Recommendation[];
  /** AI が使えず、未視聴から並べただけ */
  fallback: boolean;
}

/**
 * 1. 視聴プロフィールをまとめる
 * 2. 候補を集める: マイチャンネルの未視聴（クォータ不要）＋ AI が考えた検索語での検索（設定でオン・オフ）
 * 3. AI が時間帯や好みを考えて、理由つきで選ぶ
 */
export async function recommendForMe(count = 12): Promise<RecommendationResult> {
  const { profileForAi, nowContext } = await import("./profile");
  const { withWatchedDefault } = await import("@/features/radio/watchedFilter");
  const s = useSettingsStore.getState().settings;
  const profile = await profileForAi();

  let local: Video[] = [];
  try {
    local = await ipc.radioLocalCandidates(withWatchedDefault({ source: "all_channels", shuffle: true }), [], 40);
  } catch {
    /* 登録チャンネルが無い */
  }

  let queries: string[] = [];
  let searched: Video[] = [];
  if (s.aiRecommendSearch) {
    const text = await ask(
      [
        "あなたは利用者の好みをよく知る YouTube ラジオの選曲担当です。",
        "利用者がまだ見ていなさそうで、好みに合いそうな動画を見つけるための YouTube 検索語を 2 個考えます。",
        "いつも聴いているものの延長だけでなく、少し新しい発見も 1 つ入れてください。",
        '出力は JSON だけ: {"queries": ["検索語1", "検索語2"]}',
      ].join("\n"),
      `現在: ${nowContext()}\n${profile || "（視聴データなし）"}`,
    );
    const v = text ? (extractJson(text) as { queries?: unknown } | null) : null;
    queries = Array.isArray(v?.queries) ? v.queries.filter((q): q is string => typeof q === "string" && q.trim() !== "").slice(0, 2) : [];
    for (const q of queries) {
      try {
        const r = await ipc.ytSearch(q, { kind: "video", maxResults: 12 });
        searched = searched.concat(r.videos);
      } catch {
        /* クォータ切れなど。未視聴だけで続ける */
      }
    }
  }

  const skipWatched = s.excludeWatchedInRandom;
  const pool = [...new Map([...local, ...searched].map((v) => [v.id, v])).values()].filter(
    (v) => !v.isShort && v.liveStatus !== "upcoming" && !(skipWatched && v.watchStatus === "watched"),
  );
  if (pool.length === 0) return { theme: null, queries, items: [], fallback: true };

  const list = pool
    .slice(0, 50)
    .map(
      (v, i) =>
        `${i}: ${v.title}（${v.channelTitle}${v.durationSec ? `・${Math.round(v.durationSec / 60)}分` : ""}${v.liveStatus === "live" ? "・ライブ中" : ""}${
          local.some((l) => l.id === v.id) ? "・マイチャンネルの未視聴" : ""
        }）`,
    )
    .join("\n");
  const text = await ask(
    [
      "あなたは利用者の好みをよく知る YouTube ラジオの選曲担当です。候補から、今この利用者に一番合う動画を選び、短い理由を添えます。",
      "時間帯・長さの好み・よく聴くチャンネル・飛ばしがちなもの・覚えている好みを考えてください。似たものばかりにせず、流れも考えて並べます。",
      "理由は 25 文字前後の日本語で、利用者に語りかけるように（例:「最近よく聴く〇〇の新作です」「夜に合うゆったりした曲」）。",
      `出力は JSON だけ: {"theme": "今回のおすすめを一言で", "picks": [{"n": 番号, "reason": "理由"}]}（${count} 個まで）`,
    ].join("\n"),
    `現在: ${nowContext()}\n${profile || "（視聴データなし）"}\n\n候補:\n${list}`,
  );
  const v = text ? (extractJson(text) as { theme?: unknown; picks?: unknown } | null) : null;
  if (!v || !Array.isArray(v.picks)) {
    return { theme: null, queries, items: pool.slice(0, count).map((video) => ({ video, reason: null })), fallback: true };
  }
  const seen = new Set<string>();
  const items: Recommendation[] = [];
  for (const p of v.picks as { n?: unknown; reason?: unknown }[]) {
    const video = typeof p?.n === "number" ? pool[p.n] : undefined;
    if (!video || seen.has(video.id)) continue;
    seen.add(video.id);
    items.push({ video, reason: typeof p.reason === "string" ? p.reason.slice(0, 60) : null });
    if (items.length >= count) break;
  }
  return { theme: typeof v.theme === "string" ? v.theme.slice(0, 60) : null, queries, items, fallback: items.length === 0 };
}
