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
