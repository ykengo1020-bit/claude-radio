import { create } from "zustand";

import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { toast } from "./toastStore";
import { DEFAULT_SETTINGS, type AppSettings } from "@/types/settings";

interface SettingsState {
  settings: AppSettings;
  /** DB 上の最新値（保存失敗時の巻き戻し用） */
  persisted: AppSettings;
  status: "idle" | "loading" | "ready" | "error";
  loadError: string | null;
  load: () => Promise<void>;
  /** 画面には即反映し、DB 保存はまとめて少し遅らせる（スライダー操作対策） */
  update: (patch: Partial<AppSettings>) => void;
  /** 保留中の保存を即時実行する（アプリ終了前など） */
  flush: () => Promise<void>;
  reset: () => Promise<void>;
}

const SAVE_DELAY_MS = 350;
let pending: Partial<AppSettings> = {};
let timer: number | undefined;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  settings: DEFAULT_SETTINGS,
  persisted: DEFAULT_SETTINGS,
  status: "idle",
  loadError: null,

  load: async () => {
    set({ status: "loading", loadError: null });
    try {
      // 古いバックエンドなどで項目が欠けていても既定値で補う
      const s = { ...DEFAULT_SETTINGS, ...(await ipc.getSettings()) };
      set({ settings: s, persisted: s, status: "ready" });
    } catch (e) {
      set({ status: "error", loadError: errorMessage(e) });
    }
  },

  update: (patch) => {
    set((s) => ({ settings: { ...s.settings, ...patch } }));
    pending = { ...pending, ...patch };
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void get().flush(), SAVE_DELAY_MS);
  },

  flush: async () => {
    window.clearTimeout(timer);
    if (Object.keys(pending).length === 0) return;
    const patch = pending;
    pending = {};
    try {
      const saved = { ...DEFAULT_SETTINGS, ...(await ipc.updateSettings(patch)) };
      // 保存中に更に変更されていればそれを優先する
      set((s) => ({ persisted: saved, settings: { ...saved, ...pendingSnapshot(s.settings) } }));
    } catch (e) {
      set((s) => ({ settings: s.persisted }));
      toast.error(`設定を保存できませんでした: ${errorMessage(e)}`);
    }
  },

  reset: async () => {
    window.clearTimeout(timer);
    pending = {};
    try {
      const s = await ipc.resetSettings();
      set({ settings: s, persisted: s });
      toast.success("設定を初期値に戻しました");
    } catch (e) {
      toast.error(errorMessage(e));
    }
  },
}));

function pendingSnapshot(current: AppSettings): Partial<AppSettings> {
  const out: Partial<AppSettings> = {};
  for (const k of Object.keys(pending) as (keyof AppSettings)[]) {
    (out as Record<string, unknown>)[k] = current[k];
  }
  return out;
}

/** 個別の設定値を購読するフック */
export function useSetting<K extends keyof AppSettings>(key: K): AppSettings[K] {
  return useSettingsStore((s) => s.settings[key]);
}
