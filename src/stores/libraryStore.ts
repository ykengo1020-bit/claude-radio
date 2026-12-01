import { create } from "zustand";

import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { toast } from "./toastStore";
import type { Category, Channel, Playlist, WatchStatus } from "@/types/youtube";

/** 登録チャンネル・カテゴリー・プレイリストの一覧（複数画面で共有） */
interface LibraryState {
  channels: Channel[];
  categories: Category[];
  playlists: Playlist[];
  loaded: boolean;
  /** データが変わったら増える（各画面の再読み込みの合図） */
  version: number;
  load: () => Promise<void>;
  bump: () => void;
  isRegistered: (channelId: string) => boolean;
  /** 画面に表示中の動画カードへ、視聴状態の変更をすぐ反映するための上書き */
  statusOverrides: Record<string, WatchStatus>;
  overrideStatus: (ids: string[], status: WatchStatus) => void;
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  channels: [],
  categories: [],
  playlists: [],
  loaded: false,
  version: 0,
  load: async () => {
    try {
      const [channels, categories, playlists] = await Promise.all([ipc.channelList(), ipc.categoryList(), ipc.playlistList()]);
      set({ channels, categories, playlists, loaded: true });
    } catch (e) {
      set({ loaded: true });
      toast.error(`ライブラリを読み込めませんでした: ${errorMessage(e)}`);
    }
  },
  bump: () => {
    set((s) => ({ version: s.version + 1 }));
    void get().load();
  },
  isRegistered: (id) => get().channels.some((c) => c.id === id),
  statusOverrides: {},
  overrideStatus: (ids, status) =>
    set((s) => ({ statusOverrides: { ...s.statusOverrides, ...Object.fromEntries(ids.map((i) => [i, status])) } })),
}));

/** 上書きを反映した視聴状態 */
export function useWatchStatus(id: string, base: WatchStatus): WatchStatus {
  return useLibraryStore((s) => s.statusOverrides[id]) ?? base;
}
