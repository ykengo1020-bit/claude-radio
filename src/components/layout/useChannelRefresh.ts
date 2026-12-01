import { useEffect } from "react";

import { ipc, isTauri } from "@/lib/ipc";
import { useApiKeyStore } from "@/stores/apiKeyStore";
import { useLibraryStore } from "@/stores/libraryStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";

/** 登録チャンネルの新着を設定の間隔で確認する（RSS を使うのでクォータはほぼ使わない） */
export function useChannelRefresh() {
  const interval = useSettingsStore((s) => s.settings.fetchIntervalMin);
  const hasKey = useApiKeyStore((s) => s.statuses.youtube?.configured ?? false);

  useEffect(() => {
    if (!isTauri() || !hasKey) return;
    let stopped = false;
    const run = async () => {
      try {
        const r = await ipc.channelRefresh(false);
        if (stopped) return;
        if (r.newVideos > 0) {
          toast.info(`登録チャンネルに新着動画が ${r.newVideos} 件あります`);
          useLibraryStore.getState().bump();
        }
      } catch {
        /* 次の回で再試行 */
      }
    };
    const first = window.setTimeout(run, 5000);
    // 実際に確認するかは Rust 側が「前回からの経過時間」で判断する
    const timer = window.setInterval(run, Math.max(5, Math.min(interval, 30)) * 60_000);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [interval, hasKey]);
}
