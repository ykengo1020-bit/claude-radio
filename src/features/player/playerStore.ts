import { create } from "zustand";

/** 再生中の動画の表示用情報（Phase 2 で IFrame Player と接続） */
export interface NowPlaying {
  videoId: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string | null;
  durationSec: number | null;
  isLive: boolean;
}

export type RepeatMode = "off" | "all" | "one";

interface PlayerState {
  current: NowPlaying | null;
  isPlaying: boolean;
  positionSec: number;
  shuffle: boolean;
  repeat: RepeatMode;
  /** 大きな動画表示を開いているか */
  expanded: boolean;
  setExpanded: (v: boolean) => void;
}

export const usePlayerStore = create<PlayerState>((set) => ({
  current: null,
  isPlaying: false,
  positionSec: 0,
  shuffle: false,
  repeat: "off",
  expanded: false,
  setExpanded: (expanded) => set({ expanded }),
}));
