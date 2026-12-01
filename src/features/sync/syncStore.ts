import { create } from "zustand";

import { AppError, errorMessage } from "@/lib/errors";
import type { GoogleStatus } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { useSettingsStore } from "@/stores/settingsStore";
import * as auth from "./auth";
import { AUTO_SYNC_INTERVAL_MS } from "./config";
import * as drive from "./drive";
import {
  applyMerged,
  exportLocal,
  merge,
  SNAPSHOT_VERSION,
  type Snapshot,
} from "./snapshot";

const LAST_KEY = "stream-player-last-sync";

interface SyncState {
  google: GoogleStatus | null;
  syncing: boolean;
  lastSyncedAt: string | null;
  error: string | null;
  /** Web 版で、Google の確認のために押してもらう必要がある */
  needsTap: boolean;
  lastResult: { changed: number; removed: number } | null;

  refreshStatus: () => Promise<void>;
  connect: () => Promise<void>;
  disconnect: (deleteRemote: boolean) => Promise<void>;
  /** interactive: 利用者が押した（Web 版で Google の画面を出してよい） */
  syncNow: (interactive?: boolean) => Promise<void>;
  startAuto: () => () => void;
}

let running: Promise<void> | null = null;

export const useSyncStore = create<SyncState>((set, get) => ({
  google: null,
  syncing: false,
  lastSyncedAt: (() => {
    try {
      return localStorage.getItem(LAST_KEY);
    } catch {
      return null;
    }
  })(),
  error: null,
  needsTap: false,
  lastResult: null,

  refreshStatus: async () => {
    try {
      set({ google: await auth.status() });
    } catch {
      set({ google: { available: false, connected: false, email: null } });
    }
  },

  connect: async () => {
    set({ error: null });
    try {
      const g = await auth.signIn();
      set({ google: g, needsTap: false });
      await get().syncNow(true);
    } catch (e) {
      set({ error: errorMessage(e) });
      throw e;
    }
  },

  disconnect: async (deleteRemote) => {
    if (deleteRemote) {
      try {
        const token = await auth.accessToken(true);
        const f = await drive.findSyncFile(token);
        if (f) await drive.remove(token, f.id);
      } catch {
        /* 連携解除は続ける */
      }
    }
    await auth.signOut();
    try {
      localStorage.removeItem(LAST_KEY);
    } catch {
      /* noop */
    }
    set({
      google: {
        available: get().google?.available ?? true,
        connected: false,
        email: null,
      },
      lastSyncedAt: null,
      error: null,
      needsTap: false,
    });
  },

  syncNow: async (interactive = false) => {
    if (running) return running;
    if (!get().google?.connected) return;
    running = (async () => {
      set({ syncing: true, error: null });
      try {
        await useSettingsStore.getState().flush();
        let token: string;
        try {
          token = await auth.accessToken(interactive);
        } catch (e) {
          if (e instanceof auth.NeedsTapError) {
            set({ needsTap: true });
            return;
          }
          throw e;
        }
        const file = await drive.findSyncFile(token);
        let remote: Snapshot | null = null;
        if (file) {
          try {
            remote = JSON.parse(
              await drive.download(token, file.id),
            ) as Snapshot;
          } catch {
            throw new AppError(
              "sync",
              "ドライブ上の同期データを読み込めませんでした",
            );
          }
          if (remote.version > SNAPSHOT_VERSION) {
            throw new AppError(
              "sync",
              "ほかの端末のアプリの方が新しいため同期できません。このアプリを最新版にしてください",
            );
          }
        }
        const local = await exportLocal();
        const merged = merge(local, remote);
        const result = await applyMerged(local, merged);
        await drive.upload(token, JSON.stringify(merged), file?.id ?? null);
        const at = new Date().toISOString();
        try {
          localStorage.setItem(LAST_KEY, at);
        } catch {
          /* noop */
        }
        set({ lastSyncedAt: at, needsTap: false, lastResult: result });
        if (result.changed + result.removed > 0) {
          await useSettingsStore.getState().load();
          useLibraryStore.getState().bump();
        }
      } catch (e) {
        if (e instanceof AppError && e.code === "auth") auth.dropToken();
        set({ error: errorMessage(e) });
      } finally {
        set({ syncing: false });
        running = null;
      }
    })();
    return running;
  },

  startAuto: () => {
    void get()
      .refreshStatus()
      .then(() => window.setTimeout(() => void get().syncNow(false), 4000));
    const timer = window.setInterval(
      () => void get().syncNow(false),
      AUTO_SYNC_INTERVAL_MS,
    );
    // 画面を閉じる・別のアプリに切り替えるときにも同期する
    let last = 0;
    const onHide = () => {
      if (document.visibilityState !== "hidden" || Date.now() - last < 60_000)
        return;
      last = Date.now();
      void get().syncNow(false);
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onHide);
    };
  },
}));
