import { useEffect, useRef } from "react";
import { ExternalLink, Maximize2, Minimize2, Radio, X } from "lucide-react";

import { IconButton } from "@/components/ui/Button";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { openExternal } from "@/lib/ipc";
import { toast } from "@/stores/toastStore";
import * as yt from "./controller";
import { usePlayerStore } from "./playerStore";
import { QueuePanel } from "./QueuePanel";
import styles from "./PlayerHost.module.css";

/**
 * YouTube プレイヤー（常に 1 つ）と、大きな表示・キューの表示。
 * iframe の DOM は移動させず CSS だけで大きさと位置を変えるので、表示を切り替えても再生が途切れない。
 */
export function PlayerHost() {
  const slot = useRef<HTMLDivElement>(null);
  const current = usePlayerStore((s) => s.current);
  const expanded = usePlayerStore((s) => s.expanded);
  const queueOpen = usePlayerStore((s) => s.queueOpen);
  const station = usePlayerStore((s) => s.station);
  const error = usePlayerStore((s) => s.playerError);
  const setExpanded = usePlayerStore((s) => s.setExpanded);
  const stopStation = usePlayerStore((s) => s.stopStation);

  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    const s = usePlayerStore.getState();
    yt.mount(el, { onReady: s.onPlayerReady, onStateChange: s.onPlayerState, onError: s.onPlayerError }).catch((e) =>
      toast.error(errorMessage(e)),
    );
    const timer = window.setInterval(() => usePlayerStore.getState().tick(), 1000);
    const onUnload = () => void usePlayerStore.getState().saveProgress();
    window.addEventListener("beforeunload", onUnload);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, []);

  const mode = !current ? "hidden" : expanded ? "large" : "small";

  // 小さな動画が出ている間は、画面の下に重ならないよう余白を確保する
  useEffect(() => {
    document.documentElement.style.setProperty("--pip-space", mode === "small" ? "216px" : "0px");
  }, [mode]);

  return (
    <>
      {mode === "large" && current && (
        <div className={styles.stage} data-queue={queueOpen || undefined}>
          <div className={styles.stageVideoSpace} />
          <div className={styles.stageInfo}>
            <div className={styles.stageText}>
              <h2 className={styles.stageTitle} data-selectable>
                {current.title}
              </h2>
              <p className={styles.stageMeta}>
                {current.channelTitle}
                {current.publishedAt && `・${formatRelative(current.publishedAt)}`}
                {current.viewCount != null && `・${current.viewCount.toLocaleString("ja-JP")} 回視聴`}
              </p>
              {station && (
                <p className={styles.stationLine}>
                  <Radio size={13} /> {station.name} を再生中
                  <button type="button" className={styles.linkButton} onClick={stopStation}>
                    ラジオを止める
                  </button>
                </p>
              )}
            </div>
            <IconButton label="YouTube で開く" onClick={() => void openExternal(`https://www.youtube.com/watch?v=${current.id}`)}>
              <ExternalLink size={17} />
            </IconButton>
            <IconButton label="小さく表示" onClick={() => setExpanded(false)}>
              <Minimize2 size={17} />
            </IconButton>
          </div>
        </div>
      )}

      <div className={styles.video} data-mode={mode} data-queue={queueOpen || undefined}>
        <div className={styles.frame}>
          <div ref={slot} />
        </div>
        {mode === "small" && (
          <div className={styles.smallBar}>
            <IconButton label="大きく表示" size="sm" onClick={() => setExpanded(true)}>
              <Maximize2 size={14} />
            </IconButton>
          </div>
        )}
        {error && mode !== "hidden" && (
          <div className={styles.error}>
            <p>{error}</p>
            {current && (
              <button type="button" className={styles.linkButton} onClick={() => void openExternal(`https://www.youtube.com/watch?v=${current.id}`)}>
                YouTube で開く
              </button>
            )}
          </div>
        )}
      </div>

      {queueOpen && (
        <aside className={styles.queue}>
          <div className={styles.queueHead}>
            <h2 className={styles.queueTitle}>再生キュー</h2>
            <IconButton label="閉じる" size="sm" onClick={() => usePlayerStore.getState().setQueueOpen(false)}>
              <X size={16} />
            </IconButton>
          </div>
          <QueuePanel compact />
        </aside>
      )}
    </>
  );
}
