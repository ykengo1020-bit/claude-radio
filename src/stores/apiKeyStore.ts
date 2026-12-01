import { create } from "zustand";

import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { toast } from "./toastStore";
import type { SecretKind, SecretStatus } from "@/types/settings";

/** APIキーの「設定済みかどうか」だけを保持する（キーそのものは扱わない） */
interface ApiKeyState {
  statuses: Partial<Record<SecretKind, SecretStatus>>;
  loaded: boolean;
  load: () => Promise<void>;
  setStatus: (s: SecretStatus) => void;
}

export const useApiKeyStore = create<ApiKeyState>((set) => ({
  statuses: {},
  loaded: false,
  load: async () => {
    try {
      const list = await ipc.getApiKeyStatus();
      set({ statuses: Object.fromEntries(list.map((s) => [s.kind, s])), loaded: true });
    } catch (e) {
      set({ loaded: true });
      toast.error(`APIキーの状態を取得できませんでした: ${errorMessage(e)}`);
    }
  },
  setStatus: (s) => set((st) => ({ statuses: { ...st.statuses, [s.kind]: s } })),
}));
