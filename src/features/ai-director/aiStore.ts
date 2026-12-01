/**
 * AI ディレクターの会話（ChatGPT のような複数の会話・返事の逐次表示・停止・作り直し・編集）。
 * 会話は SQLite に保存し、アプリを閉じても続きから話せる。
 */
import { create } from "zustand";

import { errorMessage } from "@/lib/errors";
import { aiChatStream, ipc } from "@/lib/ipc";
import { useSettingsStore } from "@/stores/settingsStore";
import type { ChatMessage, ChatResponse, ConversationSummary, StoredMessage } from "@/types/ai";
import { executeTool, systemPrompt, toolDefs } from "./tools";

/** 画面表示用のメッセージ */
export interface UiMessage extends ChatMessage {
  key: string;
  /** DB 上の ID（保存後に付く。作り直し・編集で使う） */
  dbId?: number;
  provider?: string | null;
  model?: string | null;
  /** ツール結果の画面用説明 */
  summary?: string;
  ok?: boolean;
  /** 途中で止めた返事 */
  cancelled?: boolean;
}

interface AiState {
  conversations: ConversationSummary[];
  activeId: number | null;
  messages: UiMessage[];
  loading: boolean;
  sending: boolean;
  /** 返事の途中（ストリーミング中の文字） */
  streamingText: string;
  error: string | null;
  notice: string | null;

  init: () => Promise<void>;
  open: (id: number) => Promise<void>;
  newConversation: () => Promise<void>;
  rename: (id: number, title: string) => Promise<void>;
  remove: (id: number) => Promise<void>;
  send: (text: string) => Promise<void>;
  stop: () => void;
  /** 最後の返事を作り直す */
  regenerate: () => Promise<void>;
  /** 最後の自分の発言を書き直して送り直す */
  editLast: (text: string) => Promise<void>;
  dismissError: () => void;
}

const HISTORY_LIMIT = 40;
const MAX_TOOL_ROUNDS = 6;

let keySeq = 0;
const nextKey = () => `m${Date.now()}_${keySeq++}`;
let currentRequestId: string | null = null;
let stopRequested = false;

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
  return { ...m, key: `s${m.id}`, dbId: m.id, summary, ok };
}

function toChat(m: UiMessage): ChatMessage {
  return { role: m.role, content: m.content, toolCalls: m.toolCalls, toolCallId: m.toolCallId, toolName: m.toolName };
}

/** 直近の履歴（先頭が孤立したツール結果にならないよう user から始める） */
function history(messages: UiMessage[]): ChatMessage[] {
  let slice = messages.slice(-HISTORY_LIMIT);
  const firstUser = slice.findIndex((m) => m.role === "user");
  slice = firstUser >= 0 ? slice.slice(firstUser) : [];
  return slice.map(toChat);
}

export const useAiStore = create<AiState>((set, get) => {
  const refreshList = async () => {
    try {
      set({ conversations: await ipc.aiConversationList() });
    } catch {
      /* 一覧が出ないだけ */
    }
  };

  /** メッセージを保存し、DB の ID を付ける */
  const persist = async (items: UiMessage[], provider?: string, model?: string) => {
    const id = get().activeId;
    if (id == null || items.length === 0) return;
    try {
      const ids = (await ipc.aiAppendMessages(id, items.map(toChat), provider, model)) ?? [];
      const byKey = new Map(items.map((m, i) => [m.key, ids[i]]));
      set((s) => ({ messages: s.messages.map((m) => (byKey.get(m.key) != null ? { ...m, dbId: byKey.get(m.key) } : m)) }));
    } catch {
      /* 保存失敗は会話を止めない */
    }
  };

  /** AI に返事をもらう（ツールを使う場合は結果を返して続ける） */
  const respond = async () => {
    const { aiProvider, aiStreaming } = useSettingsStore.getState().settings;
    await useSettingsStore.getState().flush();
    stopRequested = false;
    set({ sending: true, error: null, notice: null, streamingText: "" });
    try {
      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        if (stopRequested) break;
        const request = {
          system: await systemPrompt(),
          messages: history(get().messages),
          tools: round < MAX_TOOL_ROUNDS ? toolDefs() : [],
        };
        const requestId = `r${Date.now()}_${keySeq++}`;
        currentRequestId = requestId;
        const res: ChatResponse = aiStreaming
          ? await aiChatStream(request, aiProvider, requestId, (d) => set((s) => ({ streamingText: s.streamingText + d })))
          : await ipc.aiChat(request, aiProvider);
        currentRequestId = null;
        set({ streamingText: "" });
        if (res.toolsUnsupported) {
          set({ notice: `このモデル（${res.model}）はアプリの操作に対応していないため、会話だけで答えています。` });
        }
        const cancelled = res.cancelled || stopRequested;
        const calls = cancelled ? [] : (res.message.toolCalls ?? []);
        const assistant: UiMessage = {
          ...res.message,
          toolCalls: calls,
          key: nextKey(),
          provider: res.provider,
          model: res.model,
          cancelled,
        };
        if (assistant.content.trim() || calls.length) {
          set((s) => ({ messages: [...s.messages, assistant] }));
          await persist([assistant], res.provider, res.model);
        }
        if (cancelled || calls.length === 0) break;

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
        await persist(results);
      }
    } catch (e) {
      set({ error: errorMessage(e) });
    } finally {
      currentRequestId = null;
      set({ sending: false, streamingText: "" });
      void refreshList();
    }
  };

  return {
    conversations: [],
    activeId: null,
    messages: [],
    loading: false,
    sending: false,
    streamingText: "",
    error: null,
    notice: null,

    init: async () => {
      if (get().activeId != null || get().loading) {
        void refreshList();
        return;
      }
      set({ loading: true });
      try {
        const c = await ipc.aiGetConversation();
        set({ activeId: c.id, messages: c.messages.map(fromStored) });
        await refreshList();
      } catch (e) {
        set({ error: errorMessage(e) });
      } finally {
        set({ loading: false });
      }
    },

    open: async (id) => {
      if (get().sending || id === get().activeId) return;
      try {
        const c = await ipc.aiConversationGet(id);
        set({ activeId: c.id, messages: c.messages.map(fromStored), error: null, notice: null });
      } catch (e) {
        set({ error: errorMessage(e) });
      }
    },

    newConversation: async () => {
      if (get().sending) return;
      // 空の会話がすでに開いていればそれを使う
      if (get().messages.length === 0 && get().activeId != null) return;
      try {
        const c = await ipc.aiNewConversation();
        set({ activeId: c.id, messages: [], error: null, notice: null });
        await refreshList();
      } catch (e) {
        set({ error: errorMessage(e) });
      }
    },

    rename: async (id, title) => {
      await ipc.aiConversationRename(id, title);
      await refreshList();
    },

    remove: async (id) => {
      await ipc.aiConversationDelete(id);
      if (get().activeId === id) set({ activeId: null, messages: [] });
      await refreshList();
      if (get().activeId == null) {
        const next = get().conversations[0];
        if (next) await get().open(next.id);
        else await get().newConversation();
      }
    },

    send: async (text) => {
      const trimmed = text.trim();
      if (!trimmed || get().sending) return;
      if (get().activeId == null) await get().init();
      const userMsg: UiMessage = { key: nextKey(), role: "user", content: trimmed };
      set((s) => ({ messages: [...s.messages, userMsg] }));
      await persist([userMsg]);
      await respond();
    },

    stop: () => {
      stopRequested = true;
      if (currentRequestId) void ipc.aiCancel(currentRequestId).catch(() => {});
    },

    regenerate: async () => {
      if (get().sending) return;
      const msgs = get().messages;
      const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
      if (lastUser < 0) return;
      const after = msgs.slice(lastUser + 1);
      const firstDb = after.find((m) => m.dbId != null)?.dbId;
      const id = get().activeId;
      if (firstDb != null && id != null) await ipc.aiConversationTruncate(id, firstDb).catch(() => {});
      set({ messages: msgs.slice(0, lastUser + 1) });
      await respond();
    },

    editLast: async (text) => {
      const trimmed = text.trim();
      if (!trimmed || get().sending) return;
      const msgs = get().messages;
      const lastUser = msgs.map((m) => m.role).lastIndexOf("user");
      if (lastUser < 0) return;
      const from = msgs[lastUser]!.dbId ?? msgs.slice(lastUser).find((m) => m.dbId != null)?.dbId;
      const id = get().activeId;
      if (from != null && id != null) await ipc.aiConversationTruncate(id, from).catch(() => {});
      set({ messages: msgs.slice(0, lastUser) });
      await get().send(trimmed);
    },

    dismissError: () => set({ error: null }),
  };
});
