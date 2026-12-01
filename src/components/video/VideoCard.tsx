import type { MouseEvent, ReactNode } from "react";
import { CircleCheck, MoreHorizontal, Play, Radio } from "lucide-react";

import { Menu, useMenu } from "@/components/ui/Menu";
import { usePlayerStore } from "@/features/player/playerStore";
import { formatDuration, formatRelative } from "@/lib/format";
import { useWatchStatus } from "@/stores/libraryStore";
import { useSetting } from "@/stores/settingsStore";
import type { Video } from "@/types/youtube";
import { AddToPlaylistDialog } from "./AddToPlaylistDialog";
import { ChannelLink } from "./ChannelLink";
import { useVideoActions } from "./useVideoActions";
import styles from "./video.module.css";

export function Thumbnail({ video, children }: { video: Video; children?: ReactNode }) {
  const isLive = video.liveStatus === "live";
  const highlight = useSetting("highlightWatched");
  const watched = highlight && useWatchStatus(video.id, video.watchStatus) === "watched";
  return (
    <div className={styles.thumb} data-watched={watched || undefined}>
      {video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" draggable={false} /> : <div className={styles.thumbEmpty} />}
      {isLive ? (
        <span className={styles.live}>
          <Radio size={10} /> LIVE
        </span>
      ) : video.liveStatus === "upcoming" ? (
        <span className={styles.badge}>予定</span>
      ) : (
        video.durationSec != null && <span className={styles.badge}>{formatDuration(video.durationSec)}</span>
      )}
      {video.isShort && <span className={styles.short}>ショート</span>}
      {watched && (
        <span className={styles.watchedMark}>
          <CircleCheck size={14} /> 視聴済み
        </span>
      )}
      {video.progress > 0 && video.progress < 1 && video.watchStatus !== "watched" && (
        <span className={styles.progress}>
          <span style={{ width: `${Math.round(video.progress * 100)}%` }} />
        </span>
      )}
      {children}
    </div>
  );
}

interface Props {
  video: Video;
  onChanged?: () => void;
  /** カードの下に出す追加情報 */
  meta?: ReactNode;
}

export function VideoCard({ video, onChanged, meta }: Props) {
  const playNow = usePlayerStore((s) => s.playNow);
  const isCurrent = usePlayerStore((s) => s.current?.id === video.id);
  const menu = useMenu();
  const actions = useVideoActions(onChanged);

  const onPlay = (e: MouseEvent) => {
    e.stopPropagation();
    void playNow([video]);
  };

  const highlight = useSetting("highlightWatched");
  const status = useWatchStatus(video.id, video.watchStatus);
  return (
    <article
      className={styles.card}
      data-current={isCurrent || undefined}
      data-watched={(highlight && status === "watched") || undefined}
      onContextMenu={menu.open}
    >
      <button type="button" className={styles.cardMain} onClick={onPlay} title={video.title}>
        <Thumbnail video={video}>
          <span className={styles.playOverlay}>
            <Play size={22} fill="currentColor" />
          </span>
        </Thumbnail>
      </button>
      <div className={styles.cardText}>
        <div className={styles.cardTitleRow}>
          <p className={styles.cardTitle} title={video.title}>
            {video.title}
          </p>
          <button type="button" className={styles.more} aria-label="その他の操作" onClick={menu.open}>
            <MoreHorizontal size={16} />
          </button>
        </div>
        <p className={styles.cardChannel}>
          <ChannelLink id={video.channelId} title={video.channelTitle} />
        </p>
        <p className={styles.cardMeta}>
          {meta ??
            [
              video.publishedAt && formatRelative(video.publishedAt),
              video.watchStatus === "in_progress" && `途中 ${Math.round(video.progress * 100)}%（${formatDuration(video.positionSec)}）`,
            ]
              .filter(Boolean)
              .join("・")}
        </p>
      </div>
      <Menu anchor={menu.anchor} items={actions.items(video)} onClose={menu.close} />
      <AddToPlaylistDialog videos={actions.playlistTarget} onClose={actions.closePlaylist} />
    </article>
  );
}

export function VideoGrid({ videos, onChanged }: { videos: Video[]; onChanged?: () => void }) {
  return (
    <div className={styles.grid}>
      {videos.map((v) => (
        <VideoCard key={v.id} video={v} onChanged={onChanged} />
      ))}
    </div>
  );
}

/** 横スクロールの棚 */
export function VideoShelf({ videos, onChanged }: { videos: Video[]; onChanged?: () => void }) {
  return (
    <div className={styles.shelf}>
      {videos.map((v) => (
        <div key={v.id} className={styles.shelfItem}>
          <VideoCard video={v} onChanged={onChanged} />
        </div>
      ))}
    </div>
  );
}
