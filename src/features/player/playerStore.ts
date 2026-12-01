/**
 * 再生状態と再生キューの管理。
 * キューは Rust 側（SQLite）が正本で、変更のたびに最新の QueueView を受け取って反映する。
 */
import { create } from "zustand";

import { nextBatch, type ActiveStation } from "@/features/radio/stationEngine";
import { withWatchedDefault } from "@/features/radio/watchedFilter";
import { useLibraryStore } from "@/stores/libraryStore";
import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import { toast } from "@/stores/toastStore";
import type { PlaySource, QueueView, StationConfig, Video } from "@/types/youtube";
import * as yt from "./controller";

export type { RepeatMode } from "@/types/youtube";

/** 後方互換: 表示用の再生中情報 */
export interface NowPlaying {
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string | null;
  durationSec: number | null;
  isLive: boolean;
}

const EMPTY_QUEUE: QueueView = { items: [], currentId: null, shuffle: false, repeat: "off" };
/** キューの残りがこれ以下になったらラジオが自動で補充する */
const REFILL_THRESHOLD = 2;
const SAVE_EVERY_SEC = 10;

interface PlayerState {
  queue: QueueView;
  current: Video | null;
  isPlaying: boolean;
  buffering: boolean;
  positionSec: number;
  durationSec: number;
  playerReady: boolean;
  playerError: string | null;
  expanded: boolean;
  queueOpen: boolean;
  station: ActiveStation | null;
  refilling: boolean;
  source: PlaySource;
  historyId: number | null;
  sleepAt: number | null;
  /** 小さな動画を表示する隅 */
  pipCorner: "right" | "left";
  /** 互換用（AI ツールが参照） */
  shuffle: boolean;
  repeat: QueueView["repeat"];

  init: () => Promise<void>;
  playNow: (videos: Video[], source?: PlaySource, fromStart?: boolean) => Promise<void>;
  enqueue: (videos: Video[], mode?: "next" | "end", addedBy?: "user" | "auto" | "ai") => Promise<void>;
  playItem: (itemId: number) => Promise<void>;
  next: (auto?: boolean) => Promise<void>;
  prev: () => Promise<void>;
  togglePlay: () => void;
  seek: (sec: number) => void;
  setShuffle: (on: boolean) => Promise<void>;
  cycleRepeat: () => Promise<void>;
  removeItem: (itemId: number) => Promise<void>;
  moveItem: (itemId: number, toIndex: number) => Promise<void>;
  clearQueue: (mode: "all" | "played" | "upcoming") => Promise<void>;
  startStation: (s: { id?: number | null; name: string; config: StationConfig }) => Promise<void>;
  stopStation: () => void;
  setSleep: (minutes: number | null) => void;
  setExpanded: (v: boolean) => void;
  setQueueOpen: (v: boolean) => void;
  /** 再生中の動画を視聴済みにする／未視聴に戻す */
  toggleCurrentWatched: () => Promise<void>;
  /** 再生を終えてプレイヤーを閉じる（キューは残す） */
  closePlayer: () => Promise<void>;
  togglePipCorner: () => void;
  // プレイヤーからの通知
  onPlayerReady: () => void;
  onPlayerState: (state: number) => void;
  onPlayerError: (code: number) => void;
  tick: () => void;
  /** 再生位置を保存する（一時停止・切り替え・終了時） */
  saveProgress: () => Promise<void>;
  /** 外部（視聴状況の一括変更など）で動画の状態が変わったときに呼ぶ */
  refreshQueue: () => Promise<void>;
}

let secondsSinceSave = 0;
let errorSkipTimer: number | undefined;

function currentOf(q: QueueView): Video | null {
  return q.items.find((i) => i.id === q.currentId)?.video ?? null;
}

/** 視聴途中なら続きから。最後付近・視聴済み・ライブは最初から */
function startPositionFor(v: Video): number {
  if (v.liveStatus === "live" || v.watchStatus !== "in_progress") return 0;
  const d = v.durationSec ?? 0;
  if (v.positionSec < 10 || (d > 0 && v.positionSec > d - 15)) return 0;
  return v.positionSec;
}

export const usePlayerStore = create<PlayerState>((set, get) => {
  const applyQueue = (q: QueueView) => set({ queue: q, shuffle: q.shuffle, repeat: q.repeat });

  /** キューの現在項目を読み込んで再生する */
  const loadCurrent = (autoplay: boolean, fromStart = false) => {
    const v = currentOf(get().queue);
    if (!v) {
      yt.stop();
      set({ current: null, isPlaying: false, positionSec: 0, durationSec: 0, historyId: null });
      return;
    }
    const start = fromStart ? 0 : startPositionFor(v);
    secondsSinceSave = 0;
    window.clearTimeout(errorSkipTimer);
    set({ current: v, positionSec: start, durationSec: v.durationSec ?? 0, historyId: null, playerError: null });
    yt.load(v.id, start, autoplay);
    updateMediaSession(v);
  };

  const recentTitles = () =>
    get()
      .queue.items.slice(-15)
      .map((i) => i.video.title);

  const refillIfNeeded = async () => {
    const { station, queue, refilling } = get();
    if (!station || refilling) return;
    const idx = queue.items.findIndex((i) => i.id === queue.currentId);
    const remaining = queue.items.length - (idx + 1);
    if (remaining > REFILL_THRESHOLD) return;
    set({ refilling: true });
    try {
      const exclude = new Set(queue.items.map((i) => i.video.id));
      const batch = await nextBatch(station, exclude, recentTitles());
      if (batch.length === 0) {
        if (remaining === 0) toast.info(`「${station.name}」で流せる動画がなくなりました`);
        return;
      }
      applyQueue(await ipc.queueAdd(batch.map((v) => v.id), "end", "auto"));
    } catch (e) {
      toast.error(`ラジオの選曲に失敗しました: ${errorMessage(e)}`);
    } finally {
      set({ refilling: false });
    }
  };

  return {
    queue: EMPTY_QUEUE,
    current: null,
    isPlaying: false,
    buffering: false,
    positionSec: 0,
    durationSec: 0,
    playerReady: false,
    playerError: null,
    expanded: false,
    queueOpen: false,
    station: null,
    refilling: false,
    source: "manual",
    historyId: null,
    sleepAt: null,
    pipCorner: loadCorner(),
    shuffle: false,
    repeat: "off",

    init: async () => {
      try {
        const q = await ipc.queueGet();
        applyQueue(q);
        set({ current: currentOf(q), expanded: useSettingsStore.getState().settings.videoSize === "large" });
        if (get().playerReady) loadCurrent(false);
      } catch (e) {
        toast.error(`再生キューを読み込めませんでした: ${errorMessage(e)}`);
      }
    },

    playNow: async (videos, source = "manual", fromStart = false) => {
      if (videos.length === 0) return;
      await get().saveProgress();
      // 動画を自分で選んだらラジオの自動選曲は止める
      set({ station: null });
      try {
        const q = await ipc.queueAdd([videos[0]!.id], "now", "user");
        applyQueue(q);
        if (videos.length > 1) applyQueue(await ipc.queueAdd(videos.slice(1).map((v) => v.id), "next", "user"));
        set({ source });
        loadCurrent(true, fromStart);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },

    enqueue: async (videos, mode = "end", addedBy = "user") => {
      if (videos.length === 0) return;
      try {
        const hadCurrent = get().queue.currentId != null;
        applyQueue(await ipc.queueAdd(videos.map((v) => v.id), mode, addedBy));
        if (!hadCurrent) {
          set({ source: "queue" });
          loadCurrent(true);
        }
        toast.success(mode === "next" ? "次に再生します" : `キューに ${videos.length} 件追加しました`);
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },

    playItem: async (itemId) => {
      await get().saveProgress();
      await ipc.queueSetCurrent(itemId);
      applyQueue({ ...get().queue, currentId: itemId });
      applyQueue(await ipc.queueGet());
      set({ source: "queue" });
      loadCurrent(true);
    },

    next: async (auto = false) => {
      const { queue, station } = get();
      await get().saveProgress();
      if (auto && queue.repeat === "one" && get().current) {
        yt.seek(0);
        yt.play();
        return;
      }
      let idx = queue.items.findIndex((i) => i.id === queue.currentId);
      if (idx + 1 >= queue.items.length) {
        if (station) {
          await refillIfNeeded();
        } else if (queue.repeat === "all" && queue.items.length > 0) {
          idx = -1;
        } else if (auto && useSettingsStore.getState().settings.autoplay) {
          // 自動再生: 登録チャンネルからおすすめを補充する
          const exclude = new Set(queue.items.map((i) => i.video.id));
          try {
            const batch = await ipc.radioLocalCandidates(withWatchedDefault({ source: "all_channels" }), [...exclude].slice(-500), 5);
            if (batch.length) applyQueue(await ipc.queueAdd(batch.map((v) => v.id), "end", "auto"));
          } catch {
            /* 補充できなければ止まる */
          }
        }
      }
      const items = get().queue.items;
      const target = items[idx + 1];
      if (!target) {
        if (auto) {
          set({ isPlaying: false });
          toast.info("キューの最後まで再生しました");
        }
        return;
      }
      await ipc.queueSetCurrent(target.id);
      applyQueue({ ...get().queue, currentId: target.id });
      loadCurrent(true);
      void refillIfNeeded();
    },

    prev: async () => {
      if (get().positionSec > 5) {
        yt.seek(0);
        return;
      }
      const { queue } = get();
      const idx = queue.items.findIndex((i) => i.id === queue.currentId);
      const target = queue.items[idx - 1];
      if (!target) {
        yt.seek(0);
        return;
      }
      await get().saveProgress();
      await ipc.queueSetCurrent(target.id);
      applyQueue({ ...get().queue, currentId: target.id });
      loadCurrent(true);
    },

    togglePlay: () => {
      const { isPlaying, current } = get();
      if (!current) return;
      if (isPlaying) {
        yt.pause();
      } else if (!yt.isReady()) {
        toast.info("プレイヤーを準備しています…");
      } else {
        yt.play();
      }
    },

    seek: (sec) => {
      yt.seek(sec);
      set({ positionSec: sec });
    },

    setShuffle: async (on) => applyQueue(await ipc.queueSetMode(on, undefined)),

    cycleRepeat: async () => {
      const next = { off: "all", all: "one", one: "off" } as const;
      applyQueue(await ipc.queueSetMode(undefined, next[get().queue.repeat]));
    },

    removeItem: async (itemId) => {
      const wasCurrent = get().queue.currentId === itemId;
      applyQueue(await ipc.queueRemove(itemId));
      if (wasCurrent) loadCurrent(get().isPlaying);
    },

    moveItem: async (itemId, toIndex) => applyQueue(await ipc.queueMove(itemId, toIndex)),

    clearQueue: async (mode) => {
      const before = get().queue.currentId;
      applyQueue(await ipc.queueClear(mode));
      if (mode === "all") get().stopStation();
      if (get().queue.currentId !== before) loadCurrent(false);
    },

    startStation: async ({ id = null, name, config }) => {
      const station: ActiveStation = { id, name, config, pageTokens: {}, aiQueries: null };
      set({ station, refilling: true, expanded: false });
      try {
        // これから再生する分を入れ替える
        applyQueue(await ipc.queueClear("upcoming"));
        const exclude = new Set(get().queue.items.map((i) => i.video.id));
        const batch = await nextBatch(station, exclude, recentTitles());
        if (batch.length === 0) {
          set({ station: null });
          toast.error("条件に合う動画が見つかりませんでした");
          return;
        }
        await get().saveProgress();
        applyQueue(await ipc.queueAdd([batch[0]!.id], "now", "auto"));
        if (batch.length > 1) applyQueue(await ipc.queueAdd(batch.slice(1).map((v) => v.id), "end", "auto"));
        set({ source: config.source === "ai" ? "ai" : "radio" });
        loadCurrent(true);
        if (id != null) void ipc.stationTouch(id).catch(() => {});
        toast.success(`ラジオ「${name}」を開始しました`);
      } catch (e) {
        set({ station: null });
        toast.error(`ラジオを開始できませんでした: ${errorMessage(e)}`);
      } finally {
        set({ refilling: false });
      }
    },

    stopStation: () => set({ station: null }),

    setSleep: (minutes) => {
      set({ sleepAt: minutes ? Date.now() + minutes * 60_000 : null });
      if (minutes) toast.info(`${minutes} 分後に停止します`);
    },

    setExpanded: (expanded) => set({ expanded }),
    setQueueOpen: (queueOpen) => set({ queueOpen }),

    toggleCurrentWatched: async () => {
      const v = get().current;
      if (!v) return;
      const toWatched = v.watchStatus !== "watched";
      try {
        await ipc.watchSetStatus([v.id], toWatched ? "watched" : "unwatched");
        useLibraryStore.getState().overrideStatus([v.id], toWatched ? "watched" : "unwatched");
        set({ current: { ...v, watchStatus: toWatched ? "watched" : "unwatched", progress: toWatched ? 1 : 0 } });
        void get().refreshQueue();
        useLibraryStore.getState().bump();
        if (toWatched && useSettingsStore.getState().settings.markWatchedSkips) {
          toast.success("視聴済みにしました。次の動画へ進みます");
          await get().next(false);
        } else {
          toast.success(toWatched ? "視聴済みにしました" : "未視聴に戻しました");
        }
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },

    closePlayer: async () => {
      await get().saveProgress();
      yt.stop();
      window.clearTimeout(errorSkipTimer);
      try {
        await ipc.queueSetCurrent(null);
        applyQueue(await ipc.queueGet());
      } catch {
        /* 表示だけでも閉じる */
      }
      set({ current: null, isPlaying: false, positionSec: 0, durationSec: 0, historyId: null, station: null, expanded: false, playerError: null, sleepAt: null });
      if ("mediaSession" in navigator) navigator.mediaSession.metadata = null;
    },

    togglePipCorner: () => {
      const pipCorner = get().pipCorner === "right" ? "left" : "right";
      set({ pipCorner });
      try {
        localStorage.setItem("pipCorner", pipCorner);
      } catch {
        /* 保存できなくても表示は切り替わる */
      }
    },

    onPlayerReady: () => {
      set({ playerReady: true });
      const s = useSettingsStore.getState().settings;
      yt.setVolume(s.volume);
      yt.setRate(s.playbackRate);
      if (get().current) loadCurrent(false);
    },

    onPlayerState: (state) => {
      const S = window.YT?.PlayerState;
      if (!S) return;
      if (state === S.PLAYING) {
        const s = useSettingsStore.getState().settings;
        yt.setRate(s.playbackRate);
        set({ isPlaying: true, buffering: false, durationSec: yt.duration() || get().durationSec });
      } else if (state === S.PAUSED) {
        set({ isPlaying: false, buffering: false });
        void get().saveProgress();
      } else if (state === S.BUFFERING) {
        set({ buffering: true });
      } else if (state === S.ENDED) {
        set({ isPlaying: false });
        const v = get().current;
        if (v) {
          void get().saveProgress();
          void ipc.watchEnded(v.id).catch(() => {});
        }
        void get().next(true);
      }
      if ("mediaSession" in navigator) {
        navigator.mediaSession.playbackState = get().isPlaying ? "playing" : "paused";
      }
    },

    onPlayerError: (code) => {
      const msg = yt.errorText(code);
      set({ playerError: msg, isPlaying: false });
      toast.error(`${get().current?.title ?? "動画"}: ${msg}。次の動画へ進みます`);
      window.clearTimeout(errorSkipTimer);
      errorSkipTimer = window.setTimeout(() => void get().next(false), 2500);
    },

    tick: () => {
      const { isPlaying, current, sleepAt } = get();
      if (sleepAt && Date.now() >= sleepAt) {
        yt.pause();
        set({ sleepAt: null });
        toast.info("スリープタイマーで停止しました");
      }
      if (!isPlaying || !current) return;
      const pos = yt.currentTime();
      const dur = yt.duration();
      set({ positionSec: pos, durationSec: dur || get().durationSec });
      secondsSinceSave += 1;
      if (secondsSinceSave >= SAVE_EVERY_SEC) {
        secondsSinceSave = 0;
        void get().saveProgress();
      }
    },

    saveProgress: async () => {
      const { current, historyId, source } = get();
      if (!current) return;
      const pos = yt.isReady() ? yt.currentTime() : get().positionSec;
      const dur = current.liveStatus === "live" ? 0 : yt.duration() || current.durationSec || 0;
      if (pos <= 0 && !historyId) return;
      try {
        const r = await ipc.watchProgress(current.id, pos, dur, historyId, source);
        if (get().current?.id === current.id) {
          set({
            historyId: r.historyId,
            current: { ...current, watchStatus: r.status as Video["watchStatus"], positionSec: pos, progress: r.progress },
          });
        }
      } catch {
        /* 保存失敗は再生を止めない */
      }
    },

    refreshQueue: async () => {
      try {
        applyQueue(await ipc.queueGet());
      } catch {
        /* noop */
      }
    },
  };
});

function loadCorner(): "right" | "left" {
  try {
    return localStorage.getItem("pipCorner") === "left" ? "left" : "right";
  } catch {
    return "right";
  }
}

// ── 設定（音量・速度）をプレイヤーに反映 ─────────────────────
useSettingsStore.subscribe((s, prev) => {
  if (s.settings.volume !== prev.settings.volume) yt.setVolume(s.settings.volume);
  if (s.settings.playbackRate !== prev.settings.playbackRate) yt.setRate(s.settings.playbackRate);
});

// ── Windows のメディアキー・メディア表示 ─────────────────────
function updateMediaSession(v: Video) {
  if (!("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: v.title,
      artist: v.channelTitle,
      album: "Stream Player",
      artwork: v.thumbnailUrl ? [{ src: v.thumbnailUrl, sizes: "320x180", type: "image/jpeg" }] : [],
    });
  } catch {
    /* 対応していない環境 */
  }
}

if (typeof navigator !== "undefined" && "mediaSession" in navigator) {
  const st = () => usePlayerStore.getState();
  const handlers: [MediaSessionAction, () => void][] = [
    ["play", () => yt.play()],
    ["pause", () => yt.pause()],
    ["nexttrack", () => void st().next()],
    ["previoustrack", () => void st().prev()],
  ];
  for (const [action, fn] of handlers) {
    try {
      navigator.mediaSession.setActionHandler(action, fn);
    } catch {
      /* 対応していない操作 */
    }
  }
}
