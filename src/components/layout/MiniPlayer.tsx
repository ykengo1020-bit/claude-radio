import { useState } from "react";
import {
  ListMusic,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  Music2,
  Pause,
  Play,
  Radio,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume1,
  Volume2,
  VolumeX,
  X,
  CircleCheck,
} from "lucide-react";

import { IconButton } from "@/components/ui/Button";
import { Menu, useMenu } from "@/components/ui/Menu";
import { Slider } from "@/components/ui/Slider";
import { ChannelLink } from "@/components/video/ChannelLink";
import { usePlayerStore } from "@/features/player/playerStore";
import { formatDuration } from "@/lib/format";
import { useSettingsStore } from "@/stores/settingsStore";
import { PLAYBACK_RATES } from "@/types/settings";
import { toggleMute } from "@/features/player/volume";
import styles from "./MiniPlayer.module.css";

/** 画面下部に常時表示されるプレイヤー */
export function MiniPlayer() {
  const current = usePlayerStore((s) => s.current);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const buffering = usePlayerStore((s) => s.buffering);
  const positionSec = usePlayerStore((s) => s.positionSec);
  const durationSec = usePlayerStore((s) => s.durationSec);
  const queue = usePlayerStore((s) => s.queue);
  const expanded = usePlayerStore((s) => s.expanded);
  const queueOpen = usePlayerStore((s) => s.queueOpen);
  const station = usePlayerStore((s) => s.station);
  const sleepAt = usePlayerStore((s) => s.sleepAt);
  const p = usePlayerStore.getState();

  const volume = useSettingsStore((s) => s.settings.volume);
  const playbackRate = useSettingsStore((s) => s.settings.playbackRate);
  const sleepDefault = useSettingsStore((s) => s.settings.sleepTimerMin);
  const showWatchedButton = useSettingsStore(
    (s) => s.settings.showMarkWatchedButton,
  );
  const update = useSettingsStore((s) => s.update);

  const [scrub, setScrub] = useState<number | null>(null);
  const sleepMenu = useMenu();
  const rateMenu = useMenu();

  const hasMedia = current != null;
  const isLive = current?.liveStatus === "live";
  const VolumeIcon = volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;
  const sleepLeft = sleepAt
    ? Math.max(0, Math.ceil((sleepAt - Date.now()) / 60000))
    : null;

  const toggleSize = () => {
    p.setExpanded(!expanded);
    update({ videoSize: expanded ? "small" : "large" });
  };

  const sleepItems = [
    ...(sleepAt
      ? [{ label: "タイマーを解除", onSelect: () => p.setSleep(null) }]
      : []),
    ...[15, 30, 45, 60, 90, 120].map((m) => ({
      label: `${m} 分後に停止${m === sleepDefault ? "（既定）" : ""}`,
      onSelect: () => p.setSleep(m),
    })),
  ];

  return (
    <footer className={styles.player} aria-label="プレイヤー">
      {/* 左: 再生中の動画 */}
      <div className={styles.nowPlaying}>
        <button
          type="button"
          className={styles.artwork}
          onClick={() => hasMedia && toggleSize()}
          title={hasMedia ? "大きく表示" : undefined}
        >
          {current?.thumbnailUrl ? (
            <img src={current.thumbnailUrl} alt="" />
          ) : (
            <Music2 size={20} strokeWidth={1.6} />
          )}
        </button>
        <div className={styles.meta}>
          <p className={styles.title} title={current?.title}>
            {current ? (
              <button
                type="button"
                className={styles.titleButton}
                onClick={toggleSize}
              >
                {current.title}
              </button>
            ) : (
              "再生していません"
            )}
          </p>
          <p className={styles.channel}>
            {station && (
              <span className={styles.station}>
                <Radio size={11} /> {station.name}・
              </span>
            )}
            {current ? (
              <ChannelLink
                id={current.channelId}
                title={current.channelTitle}
              />
            ) : (
              "「見つける」や「ラジオ」から番組を選んでください"
            )}
          </p>
        </div>
        {hasMedia && (
          <IconButton
            label="再生をやめて閉じる"
            size="sm"
            className={`${styles.close} ${styles.optional}`}
            onClick={() => void p.closePlayer()}
          >
            <X size={15} />
          </IconButton>
        )}
      </div>

      {/* 中央: 操作とシークバー */}
      <div className={styles.center}>
        <div className={styles.controls}>
          <IconButton
            label="シャッフル"
            size="sm"
            className={styles.optional}
            active={queue.shuffle}
            disabled={!hasMedia}
            onClick={() => void p.setShuffle(!queue.shuffle)}
          >
            <Shuffle size={16} />
          </IconButton>
          <IconButton
            label="前の動画"
            className={styles.optional}
            disabled={!hasMedia}
            onClick={() => void p.prev()}
          >
            <SkipBack size={18} fill="currentColor" />
          </IconButton>
          <IconButton
            label={isPlaying ? "一時停止" : "再生"}
            size="lg"
            className={styles.play}
            disabled={!hasMedia}
            onClick={p.togglePlay}
          >
            {buffering ? (
              <Loader2 size={20} className={styles.spin} />
            ) : isPlaying ? (
              <Pause size={20} fill="currentColor" />
            ) : (
              <Play size={20} fill="currentColor" />
            )}
          </IconButton>
          <IconButton
            label="次の動画"
            disabled={!hasMedia}
            onClick={() => void p.next()}
          >
            <SkipForward size={18} fill="currentColor" />
          </IconButton>
          {showWatchedButton && (
            <IconButton
              label={
                current?.watchStatus === "watched"
                  ? "視聴済み（押すと未視聴に戻す）"
                  : "もう見たことにする（視聴済みにする）"
              }
              size="sm"
              className={styles.optional}
              active={current?.watchStatus === "watched"}
              disabled={!hasMedia || isLive}
              onClick={() => void p.toggleCurrentWatched()}
            >
              <CircleCheck size={16} />
            </IconButton>
          )}
          <IconButton
            label={
              queue.repeat === "one"
                ? "1 本リピート"
                : queue.repeat === "all"
                  ? "キューをリピート"
                  : "リピート"
            }
            size="sm"
            className={styles.optional}
            active={queue.repeat !== "off"}
            disabled={!hasMedia}
            onClick={() => void p.cycleRepeat()}
          >
            {queue.repeat === "one" ? (
              <Repeat1 size={16} />
            ) : (
              <Repeat size={16} />
            )}
          </IconButton>
        </div>
        <div className={styles.seek}>
          <span className={styles.time}>
            {formatDuration(hasMedia ? (scrub ?? positionSec) : null)}
          </span>
          <Slider
            label="再生位置"
            value={scrub ?? positionSec}
            max={Math.max(durationSec, 1)}
            step={1}
            onChange={(v) => setScrub(v)}
            onCommit={(v) => {
              p.seek(v);
              setScrub(null);
            }}
            disabled={!hasMedia || isLive}
          />
          <span className={styles.time}>
            {isLive ? "LIVE" : formatDuration(hasMedia ? durationSec : null)}
          </span>
        </div>
      </div>

      {/* 右: 速度・タイマー・表示・キュー・音量 */}
      <div className={styles.right}>
        <button
          type="button"
          className={`${styles.rate} ${styles.optional}`}
          onClick={rateMenu.open}
          title="再生速度"
        >
          {playbackRate}x
        </button>
        <IconButton
          label={
            sleepLeft != null
              ? `スリープタイマー（残り ${sleepLeft} 分）`
              : "スリープタイマー"
          }
          size="sm"
          className={styles.optional}
          active={sleepAt != null}
          onClick={sleepMenu.open}
        >
          <Moon size={16} />
        </IconButton>
        <IconButton
          label={expanded ? "動画を小さく表示" : "動画を大きく表示"}
          size="sm"
          className={styles.optional}
          disabled={!hasMedia}
          onClick={toggleSize}
        >
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </IconButton>
        <IconButton
          label="再生キュー"
          size="sm"
          active={queueOpen}
          onClick={() => p.setQueueOpen(!queueOpen)}
        >
          <ListMusic size={17} />
        </IconButton>
        <div className={`${styles.volume} ${styles.optional}`}>
          <IconButton
            label={volume === 0 ? "ミュート解除" : "ミュート"}
            size="sm"
            onClick={toggleMute}
          >
            <VolumeIcon size={17} />
          </IconButton>
          <Slider
            label="音量"
            value={volume}
            onChange={(v) => update({ volume: v })}
          />
        </div>
      </div>

      <Menu
        anchor={sleepMenu.anchor}
        items={sleepItems}
        onClose={sleepMenu.close}
      />
      <Menu
        anchor={rateMenu.anchor}
        items={PLAYBACK_RATES.map((r) => ({
          label: `${r === playbackRate ? "✓ " : ""}${r}x${r === 1 ? "（標準）" : ""}`,
          onSelect: () => update({ playbackRate: r }),
        }))}
        onClose={rateMenu.close}
      />
    </footer>
  );
}
