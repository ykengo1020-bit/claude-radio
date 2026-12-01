import type { ReactNode } from "react";
import { MoreHorizontal, Play } from "lucide-react";

import { Menu, useMenu } from "@/components/ui/Menu";
import { usePlayerStore } from "@/features/player/playerStore";
import { formatDuration, formatRelative } from "@/lib/format";
import { useWatchStatus } from "@/stores/libraryStore";
import { useSetting } from "@/stores/settingsStore";
import type { Video } from "@/types/youtube";
import { AddToPlaylistDialog } from "./AddToPlaylistDialog";
import { ChannelLink } from "./ChannelLink";
import { Thumbnail } from "./VideoCard";
import { useVideoActions } from "./useVideoActions";
import styles from "./video.module.css";

interface Props {
  video: Video;
  onChanged?: () => void;
  /** 選択チェックボックス（一括操作用） */
  selected?: boolean;
  onSelect?: (on: boolean) => void;
  /** 行の左（番号やドラッグつまみなど） */
  leading?: ReactNode;
  /** 行の右に出す追加ボタン */
  trailing?: ReactNode;
  /** クリック時の動作（省略時は今すぐ再生） */
  onPlay?: () => void;
  active?: boolean;
  dim?: boolean;
  /** チャンネル名の後ろに出す情報（チャンネル名は自動で付く） */
  meta?: ReactNode;
  compact?: boolean;
  /** チャンネル名を出さない（チャンネルページなど） */
  hideChannel?: boolean;
}

export function VideoRow({ video, onChanged, selected, onSelect, leading, trailing, onPlay, active, dim, meta, compact, hideChannel }: Props) {
  const playNow = usePlayerStore((s) => s.playNow);
  const menu = useMenu();
  const actions = useVideoActions(onChanged);
  const play = onPlay ?? (() => void playNow([video]));
  const status = useWatchStatus(video.id, video.watchStatus);
  const watched = useSetting("highlightWatched") && status === "watched";

  return (
    <div
      className={styles.row}
      data-active={active || undefined}
      data-dim={dim || undefined}
      data-watched={watched || undefined}
      data-compact={compact || undefined}
      onContextMenu={menu.open}
      onDoubleClick={play}
    >
      {onSelect && (
        <input
          type="checkbox"
          className={styles.check}
          checked={selected ?? false}
          aria-label="選択"
          onChange={(e) => onSelect(e.target.checked)}
        />
      )}
      {leading}
      <button type="button" className={styles.rowThumb} onClick={play} aria-label={`${video.title} を再生`}>
        <Thumbnail video={video}>
          <span className={styles.playOverlay}>
            <Play size={16} fill="currentColor" />
          </span>
        </Thumbnail>
      </button>
      <div className={styles.rowText}>
        <p className={styles.rowTitle} title={video.title}>
          {watched && <span className={styles.watchedLabel}>視聴済み</span>}
          {video.title}
        </p>
        <p className={styles.rowMetaLine}>
          {!hideChannel && <ChannelLink id={video.channelId} title={video.channelTitle} />}
          <span className={styles.rowMetaRest}>
            {!hideChannel && "・"}
            {meta ??
              [
                video.liveStatus === "live" ? "ライブ中" : formatDuration(video.durationSec),
                video.publishedAt && formatRelative(video.publishedAt),
                video.watchStatus === "in_progress" && `途中 ${Math.round(video.progress * 100)}%`,
              ]
                .filter(Boolean)
                .join("・")}
          </span>
        </p>
      </div>
      {trailing}
      <button type="button" className={styles.more} aria-label="その他の操作" onClick={menu.open}>
        <MoreHorizontal size={16} />
      </button>
      <Menu anchor={menu.anchor} items={actions.items(video)} onClose={menu.close} />
      <AddToPlaylistDialog videos={actions.playlistTarget} onClose={actions.closePlaylist} />
    </div>
  );
}
