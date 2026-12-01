/**
 * AI に渡す「あなたについて」のまとめ。
 * 設定「AI に視聴データを渡す」がオフなら何も渡さない（覚えた好みは「AI が好みを覚える」に従う）。
 */
import { ipc } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import type { TasteProfile } from "@/types/ai";

let cache: { at: number; profile: TasteProfile } | null = null;

export async function loadProfile(force = false): Promise<TasteProfile | null> {
  if (!force && cache && Date.now() - cache.at < 60_000) return cache.profile;
  try {
    const profile = await ipc.aiProfile();
    cache = { at: Date.now(), profile };
    return profile;
  } catch {
    return null;
  }
}

export function invalidateProfile() {
  cache = null;
}

const TIME_LABELS = ["朝（5〜11 時）", "昼（11〜17 時）", "夕方〜夜（17〜22 時）", "深夜（22〜5 時）"];
const LENGTH_LABELS = ["10 分未満", "10〜30 分", "30 分以上"];

function topOf(counts: number[], labels: string[]): string {
  const total = counts.reduce((a, b) => a + b, 0);
  if (total === 0) return "まだ傾向なし";
  return counts
    .map((n, i) => ({ n, l: labels[i]! }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .map((x) => `${x.l} ${Math.round((x.n / total) * 100)}%`)
    .join("、");
}

/** システムプロンプトに入れる短いまとめ（トークン節約のため要点だけ） */
export function profileSummary(p: TasteProfile, opts: { data: boolean; memories: boolean }): string {
  const lines: string[] = [];
  if (opts.data) {
    lines.push("## 利用者の視聴傾向（アプリ内のデータから自動集計）");
    lines.push(`- 再生 ${p.totalPlays} 回・合計 ${p.totalListenHours} 時間。マイチャンネル ${p.registeredChannelCount} 件、未視聴 ${p.unwatchedCount} 本`);
    if (p.topChannels.length) {
      lines.push(
        `- よく聴くチャンネル: ${p.topChannels
          .slice(0, 8)
          .map((c) => `${c.title}（${c.listenMinutes}分・最後まで${Math.round(c.completionRate * 100)}%${c.registered ? "・登録済み" : ""}）`)
          .join("、")}`,
      );
    }
    if (p.skippedChannels.length) lines.push(`- すぐ飛ばしがち: ${p.skippedChannels.map((c) => c.title).join("、")}`);
    lines.push(`- よく聴く時間帯: ${topOf(p.playsByTime, TIME_LABELS)}`);
    lines.push(`- しっかり聴く長さ: ${topOf(p.engagedByLength, LENGTH_LABELS)}`);
    if (p.categories.some((c) => c.channels.length)) {
      lines.push(`- カテゴリー: ${p.categories.filter((c) => c.channels.length).map((c) => `${c.name}（${c.channels.slice(0, 5).join("、")}）`).join(" / ")}`);
    }
    if (p.channelNotes.length) lines.push(`- チャンネルのメモ: ${p.channelNotes.slice(0, 10).map((n) => `${n.title}「${n.note}」`).join(" / ")}`);
    if (p.recentTitles.length) lines.push(`- 最近聴いた: ${p.recentTitles.slice(0, 10).join(" / ")}`);
    if (p.favoriteTitles.length) lines.push(`- お気に入り: ${p.favoriteTitles.slice(0, 8).join(" / ")}`);
    if (p.watchLaterTitles.length) lines.push(`- 後で聴く: ${p.watchLaterTitles.slice(0, 5).join(" / ")}`);
    if (p.inProgressTitles.length) lines.push(`- 途中まで聴いた: ${p.inProgressTitles.slice(0, 5).join(" / ")}`);
  }
  if (opts.memories && p.memories.length) {
    lines.push("## 利用者が話してくれた好み（覚えていること）");
    for (const m of p.memories.slice(-40)) lines.push(`- ${m.content}`);
  }
  return lines.join("\n");
}

/** 設定に従って AI に渡すまとめを作る（何も渡さない設定なら空文字） */
export async function profileForAi(): Promise<string> {
  const s = useSettingsStore.getState().settings;
  if (!s.aiUseProfile && !s.aiMemory) return "";
  const p = await loadProfile();
  if (!p) return "";
  return profileSummary(p, { data: s.aiUseProfile, memories: s.aiMemory });
}

export function nowContext(): string {
  const d = new Date();
  const h = d.getHours();
  const part = h < 5 ? "深夜" : h < 11 ? "朝" : h < 17 ? "昼" : h < 22 ? "夕方〜夜" : "深夜";
  return `${d.toLocaleString("ja-JP", { dateStyle: "full", timeStyle: "short" })}（${part}）`;
}
