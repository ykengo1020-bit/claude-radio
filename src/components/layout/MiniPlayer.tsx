import {
  ListMusic,
  Maximize2,
  Minimize2,
  Music2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";

import { IconButton } from "@/components/ui/Button";
import { Slider } from "@/components/ui/Slider";
import { usePlayerStore } from "@/features/player/playerStore";
import { formatDuration } from "@/lib/format";
import { useSettingsStore } from "@/stores/settingsStore";
import { PLAYBACK_RATES } from "@/types/settings";
import styles from "./MiniPlayer.module.css";

/** 画面下部に常時表示されるプレイヤー */
export function MiniPlayer() {
  const { current, isPlaying, positionSec, shuffle, repeat } = usePlayerStore();
  const volume = useSettingsStore((s) => s.settings.volume);
  const playbackRate = useSettingsStore((s) => s.settings.playbackRate);
  const videoSize = useSettingsStore((s) => s.settings.videoSize);
  const update = useSettingsStore((s) => s.update);

  const hasMedia = current != null;
  const duration = current?.durationSec ?? 0;
  const VolumeIcon = volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;

  const cycleRate = () => {
    const i = PLAYBACK_RATES.indexOf(playbackRate as (typeof PLAYBACK_RATES)[number]);
    const next = PLAYBACK_RATES[(i + 1) % PLAYBACK_RATES.length] ?? 1;
    update({ playbackRate: next });
  };

  return (
    <footer className={styles.player} aria-label="プレイヤー">
      {/* 左: 再生中の動画 */}
      <div className={styles.nowPlaying}>
        <div className={styles.artwork}>
          {current?.thumbnailUrl ? (
            <img src={current.thumbnailUrl} alt="" />
          ) : (
            <Music2 size={20} strokeWidth={1.6} />
          )}
        </div>
        <div className={styles.meta}>
          <p className={styles.title}>{current?.title ?? "再生していません"}</p>
          <p className={styles.channel}>
            {current?.channelTitle ?? "「見つける」や「ラジオ」から番組を選んでください"}
          </p>
        </div>
      </div>

      {/* 中央: 操作とシークバー */}
      <div className={styles.center}>
        <div className={styles.controls}>
          <IconButton label="シャッフル" size="sm" active={shuffle} disabled={!hasMedia}>
            <Shuffle size={16} />
          </IconButton>
          <IconButton label="前の動画" disabled={!hasMedia}>
            <SkipBack size={18} fill="currentColor" />
          </IconButton>
          <IconButton label={isPlaying ? "一時停止" : "再生"} size="lg" className={styles.play} disabled={!hasMedia}>
            {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </IconButton>
          <IconButton label="次の動画" disabled={!hasMedia}>
            <SkipForward size={18} fill="currentColor" />
          </IconButton>
          <IconButton label={repeat === "one" ? "1曲リピート" : "リピート"} size="sm" active={repeat !== "off"} disabled={!hasMedia}>
            {repeat === "one" ? <Repeat1 size={16} /> : <Repeat size={16} />}
          </IconButton>
        </div>
        <div className={styles.seek}>
          <span className={styles.time}>{formatDuration(hasMedia ? positionSec : null)}</span>
          <Slider
            label="再生位置"
            value={positionSec}
            max={Math.max(duration, 1)}
            onChange={() => {}}
            disabled={!hasMedia || current?.isLive}
          />
          <span className={styles.time}>{current?.isLive ? "LIVE" : formatDuration(hasMedia ? duration : null)}</span>
        </div>
      </div>

      {/* 右: 速度・表示・キュー・音量 */}
      <div className={styles.right}>
        <button type="button" className={styles.rate} onClick={cycleRate} title="再生速度">
          {playbackRate}x
        </button>
        <IconButton
          label={videoSize === "large" ? "動画を小さく表示" : "動画を大きく表示"}
          size="sm"
          onClick={() => update({ videoSize: videoSize === "large" ? "small" : "large" })}
        >
          {videoSize === "large" ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </IconButton>
        <IconButton label="再生キュー" size="sm" disabled>
          <ListMusic size={17} />
        </IconButton>
        <div className={styles.volume}>
          <IconButton
            label={volume === 0 ? "ミュート解除" : "ミュート"}
            size="sm"
            onClick={() => update({ volume: volume === 0 ? 50 : 0 })}
          >
            <VolumeIcon size={17} />
          </IconButton>
          <Slider label="音量" value={volume} onChange={(v) => update({ volume: v })} />
        </div>
      </div>
    </footer>
  );
}
