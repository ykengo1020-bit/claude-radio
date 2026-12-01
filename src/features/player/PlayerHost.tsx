import { useEffect, useRef } from "react";
import { ArrowLeftRight, Clock, ExternalLink, Heart, Maximize2, Minimize2, Plus, Radio, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/Button";
import { ChannelLink } from "@/components/video/ChannelLink";
import { errorMessage } from "@/lib/errors";
import { formatRelative } from "@/lib/format";
import { ipc, openExternal } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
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
  const error = usePlayerStore((s) => s.playerError);
  const corner = usePlayerStore((s) => s.pipCorner);
  const { setExpanded, closePlayer, togglePipCorner } = usePlayerStore.getState();

  useEffect(() => {
    const el = slot.current;
    if (!el) return;
    const s = usePlayerStore.getState();
    yt.mount(el, { onReady: s.onPlayerReady, onStateChange: s.onPlayerState, onError: s.onPlayerError }).catch((e) =>
      toast.error(errorMessage(e)),
    );
    const timer = window.setInterval(() => usePlayerStore.getState().tick(), 1000);
    const onUnload = () => void usePlayerStore.getState().saveProgress();
    // iPhone・iPad では beforeunload が来ないことが多いので、画面を離れたときにも保存する
    const onHide = () => document.visibilityState === "hidden" && onUnload();
    window.addEventListener("beforeunload", onUnload);
    window.addEventListener("pagehide", onUnload);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("beforeunload", onUnload);
      window.removeEventListener("pagehide", onUnload);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  const mode = !current ? "hidden" : expanded ? "large" : "small";

  // 小さな動画が出ている間は、画面の下に重ならないよう余白を確保する
  useEffect(() => {
    document.documentElement.style.setProperty("--pip-space", mode === "small" ? "216px" : "0px");
  }, [mode]);

  // Esc で大きな表示を閉じる
  useEffect(() => {
    if (mode !== "large") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("[role=dialog]")) setExpanded(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, setExpanded]);

  return (
    <>
      {mode === "large" && current && <Stage />}

      <div className={styles.video} data-mode={mode} data-queue={queueOpen || undefined} data-corner={corner}>
        <div className={styles.frame}>
          <div ref={slot} />
        </div>
        {mode === "small" && (
          <div className={styles.smallBar}>
            <IconButton label="反対側の隅へ移動" size="sm" onClick={togglePipCorner}>
              <ArrowLeftRight size={14} />
            </IconButton>
            <IconButton label="大きく表示" size="sm" onClick={() => setExpanded(true)}>
              <Maximize2 size={14} />
            </IconButton>
            <IconButton label="再生をやめて閉じる" size="sm" onClick={() => void closePlayer()}>
              <X size={15} />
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

/** 大きな表示の下側（タイトル・チャンネル・操作） */
function Stage() {
  const current = usePlayerStore((s) => s.current)!;
  const queueOpen = usePlayerStore((s) => s.queueOpen);
  const station = usePlayerStore((s) => s.station);
  const { setExpanded, stopStation, closePlayer } = usePlayerStore.getState();
  const registered = useLibraryStore((s) => s.channels.some((c) => c.id === current.channelId));
  const bump = useLibraryStore((s) => s.bump);

  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try {
      await fn();
      toast.success(msg);
      bump();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className={styles.stage} data-queue={queueOpen || undefined}>
      <div className={styles.stageVideoSpace} />
      <div className={styles.stageInfo}>
        <div className={styles.stageText}>
          <h2 className={styles.stageTitle} data-selectable>
            {current.title}
          </h2>
          <p className={styles.stageMeta}>
            <ChannelLink id={current.channelId} title={current.channelTitle} className={styles.stageChannel} />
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
          <div className={styles.stageActions}>
            {!registered && (
              <Button size="sm" icon={<Plus size={13} />} onClick={() => void run(() => ipc.channelAdd(current.channelId), "チャンネルを登録しました")}>
                チャンネルを登録
              </Button>
            )}
            <Button
              size="sm"
              icon={<Heart size={13} />}
              onClick={() => void run(() => ipc.favoriteSet(current.id, !current.favorite), current.favorite ? "お気に入りから外しました" : "お気に入りに追加しました")}
            >
              {current.favorite ? "お気に入り済み" : "お気に入り"}
            </Button>
            <Button size="sm" icon={<Clock size={13} />} onClick={() => void run(() => ipc.watchLaterAdd([current.id]), "「後で聴く」に追加しました")}>
              後で聴く
            </Button>
          </div>
        </div>
        <IconButton label="YouTube で開く" onClick={() => void openExternal(`https://www.youtube.com/watch?v=${current.id}`)}>
          <ExternalLink size={17} />
        </IconButton>
        <IconButton label="小さく表示（Esc）" onClick={() => setExpanded(false)}>
          <Minimize2 size={17} />
        </IconButton>
        <IconButton label="再生をやめて閉じる" onClick={() => void closePlayer()}>
          <X size={18} />
        </IconButton>
      </div>
    </div>
  );
}
