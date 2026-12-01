/**
 * Rust バックエンドとの唯一の接点。
 * コンポーネントから直接 invoke() を呼ばず、必ずここの関数を使う。
 *
 * Tauri 外（`npm run dev` をブラウザで開いた場合）は UI 確認用のプレビューモードで動き、
 * 設定は sessionStorage にだけ保存される。APIキーは扱わない。
 */
import { invoke } from "@tauri-apps/api/core";

import { AppError } from "./errors";
import type {
  AiTestResult,
  ChatMessage,
  ChatRequest,
  ChatResponse,
  Conversation,
  OllamaStatus,
  PullProgress,
} from "@/types/ai";
import {
  DEFAULT_SETTINGS,
  type AiProviderId,
  type AppInfo,
  type AppSettings,
  type SecretKind,
  type SecretStatus,
} from "@/types/settings";

export const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) return preview<T>(cmd, args);
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw AppError.from(e);
  }
}

// ── 公開 API ────────────────────────────────────────────

export const ipc = {
  getAppInfo: () => call<AppInfo>("get_app_info"),

  getSettings: () => call<AppSettings>("get_settings"),
  updateSettings: (patch: Partial<AppSettings>) =>
    call<AppSettings>("update_settings", { patch }),
  resetSettings: () => call<AppSettings>("reset_settings"),

  getApiKeyStatus: () => call<SecretStatus[]>("get_api_key_status"),
  setApiKey: (kind: SecretKind, value: string) =>
    call<SecretStatus>("set_api_key", { kind, value }),
  deleteApiKey: (kind: SecretKind) => call<SecretStatus>("delete_api_key", { kind }),

  // AI ディレクター
  aiChat: (request: ChatRequest, provider?: AiProviderId) => call<ChatResponse>("ai_chat", { request, provider }),
  aiTest: (provider?: AiProviderId) => call<AiTestResult>("ai_test", { provider }),
  aiListModels: (provider?: AiProviderId) => call<string[]>("ai_list_models", { provider }),
  ollamaStatus: () => call<OllamaStatus>("ollama_status"),
  ollamaPull: (model: string) => call<void>("ollama_pull", { model }),
  aiGetConversation: () => call<Conversation>("ai_get_conversation"),
  aiNewConversation: () => call<Conversation>("ai_new_conversation"),
  aiAppendMessages: (conversationId: number, messages: ChatMessage[], provider?: string, model?: string) =>
    call<void>("ai_append_messages", { conversationId, messages, provider, model }),
};

/** Ollama のモデルダウンロード進捗を購読する。戻り値で購読解除 */
export async function onOllamaPullProgress(cb: (p: PullProgress) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  try {
    const { listen } = await import("@tauri-apps/api/event");
    return await listen<PullProgress>("ollama-pull-progress", (e) => cb(e.payload));
  } catch {
    // 進捗が見えないだけで、ダウンロード自体は続行できる
    return () => {};
  }
}

// ── ブラウザプレビュー用の簡易実装 ─────────────────────────

const PREVIEW_KEY = "claude-radio-preview-settings";

function previewSettings(): AppSettings {
  try {
    const raw = sessionStorage.getItem(PREVIEW_KEY);
    return raw ? { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) } : DEFAULT_SETTINGS;
  } catch {
    return DEFAULT_SETTINGS;
  }
}

async function preview<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const result = ((): unknown => {
    switch (cmd) {
      case "get_app_info":
        return { version: "preview", dataDir: "-", dbPath: "(ブラウザプレビュー)", schemaVersion: 0 };
      case "get_settings":
        return previewSettings();
      case "update_settings": {
        const next = { ...previewSettings(), ...(args?.patch as Partial<AppSettings>) };
        try {
          sessionStorage.setItem(PREVIEW_KEY, JSON.stringify(next));
        } catch {
          /* 保存できなくてもプレビューは続行 */
        }
        return next;
      }
      case "reset_settings":
        try {
          sessionStorage.removeItem(PREVIEW_KEY);
        } catch {
          /* noop */
        }
        return DEFAULT_SETTINGS;
      case "get_api_key_status":
        return (["youtube", "claude", "gemini", "groq", "openrouter", "openai", "custom"] as const).map((kind) => ({
          kind,
          configured: false,
          hint: null,
        }));
      case "ai_get_conversation":
      case "ai_new_conversation":
        return { id: 0, messages: [] };
      case "ai_append_messages":
        return undefined;
      case "ollama_status":
        return { running: false, version: null, models: [] };
      case "set_api_key":
      case "delete_api_key":
        throw new AppError("preview", "APIキーはデスクトップアプリでのみ保存できます");
      default:
        throw new AppError("preview", `プレビューでは未対応の操作です: ${cmd}`);
    }
  })();
  return result as T;
}

/** 外部リンクを既定のブラウザで開く（https のみ） */
export async function openExternal(url: string): Promise<void> {
  if (!url.startsWith("https://")) throw new AppError("validation", "https のリンクのみ開けます");
  if (!isTauri()) {
    window.open(url, "_blank", "noopener,noreferrer");
    return;
  }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}
