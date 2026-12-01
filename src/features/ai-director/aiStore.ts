import { create } from "zustand";

import { errorMessage } from "@/lib/errors";
import { ipc } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import type { ChatMessage, StoredMessage } from "@/types/ai";
import { executeTool, systemPrompt, TOOL_DEFS } from "./tools";

/** 画面表示用のメッセージ（ツール結果には画面用の説明を付ける） */
export interface UiMessage extends ChatMessage {
  key: string;
  provider?: string | null;
  model?: string | null;
  /** ツール結果の画面用説明 */
  summary?: string;
  ok?: boolean;
}

interface AiState {
  conversationId: number | null;
  messages: UiMessage[];
  loading: boolean;
  sending: boolean;
  error: string | null;
  notice: string | null;
  load: () => Promise<void>;
  send: (text: string) => Promise<void>;
  newConversation: () => Promise<void>;
  dismissError: () => void;
}

/** AI に送る履歴の最大件数（長くなりすぎないように） */
const HISTORY_LIMIT = 30;
/** 1 回の依頼で AI がツールを呼べる最大往復数 */
const MAX_TOOL_ROUNDS = 5;

let keySeq = 0;
const nextKey = () => `m${Date.now()}_${keySeq++}`;

function fromStored(m: StoredMessage): UiMessage {
  let summary: string | undefined;
  let ok: boolean | undefined;
  if (m.role === "tool") {
    try {
      const parsed = JSON.parse(m.content) as { error?: string; summary?: string };
      ok = !parsed.error;
      summary = parsed.error ?? parsed.summary;
    } catch {
      /* 表示用の説明が無いだけ */
    }
  }
  return { ...m, key: `s${m.id}`, summary, ok };
}

function toChat(m: UiMessage): ChatMessage {
  return { role: m.role, content: m.content, toolCalls: m.toolCalls, toolCallId: m.toolCallId, toolName: m.toolName };
}

/** 直近の履歴を取り出す。先頭が孤立したツール結果にならないよう、user から始める */
function history(messages: UiMessage[]): ChatMessage[] {
  let slice = messages.slice(-HISTORY_LIMIT);
  const firstUser = slice.findIndex((m) => m.role === "user");
  slice = firstUser >= 0 ? slice.slice(firstUser) : [];
  return slice.map(toChat);
}

export const useAiStore = create<AiState>((set, get) => ({
  conversationId: null,
  messages: [],
  loading: false,
  sending: false,
  error: null,
  notice: null,

  load: async () => {
    if (get().conversationId != null || get().loading) return;
    set({ loading: true });
    try {
      const c = await ipc.aiGetConversation();
      set({ conversationId: c.id, messages: c.messages.map(fromStored) });
    } catch (e) {
      set({ error: errorMessage(e) });
    } finally {
      set({ loading: false });
    }
  },

  newConversation: async () => {
    if (get().sending) return;
    try {
      const c = await ipc.aiNewConversation();
      set({ conversationId: c.id, messages: [], error: null, notice: null });
    } catch (e) {
      set({ error: errorMessage(e) });
    }
  },

  dismissError: () => set({ error: null }),

  send: async (text) => {
    const trimmed = text.trim();
    if (!trimmed || get().sending) return;
    await get().load();
    const conversationId = get().conversationId;
    if (conversationId == null) return;

    const { aiProvider } = useSettingsStore.getState().settings;
    // 設定の保存待ちがあれば先に反映する（モデル変更直後の送信対策）
    await useSettingsStore.getState().flush();

    const userMsg: UiMessage = { key: nextKey(), role: "user", content: trimmed };
    set((s) => ({ messages: [...s.messages, userMsg], sending: true, error: null, notice: null }));
    const persist = (items: UiMessage[], provider?: string, model?: string) =>
      ipc.aiAppendMessages(conversationId, items.map(toChat), provider, model).catch(() => {
        /* 保存失敗は会話を止めない */
      });
    void persist([userMsg]);

    try {
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const res = await ipc.aiChat(
          { system: systemPrompt(), messages: history(get().messages), tools: round < MAX_TOOL_ROUNDS ? TOOL_DEFS : [] },
          aiProvider,
        );
        if (res.toolsUnsupported) {
          set({ notice: `このモデル（${res.model}）はアプリの操作に対応していないため、会話だけで答えています。` });
        }
        const assistant: UiMessage = { ...res.message, key: nextKey(), provider: res.provider, model: res.model };
        set((s) => ({ messages: [...s.messages, assistant] }));
        void persist([assistant], res.provider, res.model);

        const calls = res.message.toolCalls ?? [];
        if (calls.length === 0) break;

        const results: UiMessage[] = [];
        for (const call of calls) {
          const r = await executeTool(call);
          results.push({
            key: nextKey(),
            role: "tool",
            // AI に返す内容に画面用の説明も含め、再読み込み後も表示できるようにする
            content: JSON.stringify({ ...(JSON.parse(r.content) as object), summary: r.summary }),
            toolCallId: call.id,
            toolName: call.name,
            summary: r.summary,
            ok: r.ok,
          });
        }
        set((s) => ({ messages: [...s.messages, ...results] }));
        void persist(results);
      }
    } catch (e) {
      set({ error: errorMessage(e) });
    } finally {
      set({ sending: false });
    }
  },
}));
