import { useSettingsStore } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";
import type { StationConfig, Video } from "@/types/youtube";

/** 設定「選曲で視聴済みを流さない」が有効か */
export const excludeWatchedByDefault = () => useSettingsStore.getState().settings.excludeWatchedInRandom;

/** ラジオの条件で「視聴済みを除外」が指定されていなければ、設定の値を使う */
export function withWatchedDefault(c: StationConfig): StationConfig {
  return { ...c, excludeWatched: c.excludeWatched ?? excludeWatchedByDefault() };
}

/** シャッフル再生など、ランダムに流すときの動画を選ぶ（設定に従って視聴済みを外す） */
export function forRandomPlay(videos: Video[]): Video[] {
  const playable = videos.filter((v) => v.liveStatus !== "upcoming");
  if (!excludeWatchedByDefault()) return shuffle(playable);
  const fresh = playable.filter((v) => v.watchStatus !== "watched");
  if (fresh.length === 0 && playable.length > 0) {
    toast.info("未視聴の動画がありません（設定で「選曲で視聴済みを流さない」をオフにすると視聴済みも流れます）");
  } else if (fresh.length < playable.length) {
    toast.info(`視聴済みの ${playable.length - fresh.length} 本を除いてシャッフル再生します`);
  }
  return shuffle(fresh);
}

export function shuffle<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j]!, r[i]!];
  }
  return r;
}
