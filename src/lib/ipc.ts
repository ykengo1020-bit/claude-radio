/**
 * Rust バックエンドとの唯一の接点。
 * コンポーネントから直接 invoke() を呼ばず、必ずここの関数を使う。
 *
 * Tauri 外（iPhone・iPad などのブラウザ）では、同じコマンドを TypeScript で実装した
 * Web 版のバックエンド（src/web）で動く。
 */
import { invoke } from "@tauri-apps/api/core";

import { AppError } from "./errors";
import type {
  ConversationSummary,
  Memory,
  TasteProfile,
  AiTestResult,
  ChatMessage,
  ChatRequest,
  ChatResponse,
  Conversation,
  OllamaStatus,
  PullProgress,
} from "@/types/ai";
import type {
  Category,
  Channel,
  ChannelInfo,
  HistoryEntry,
  HomeFeed,
  Playlist,
  PlaylistInfo,
  PlaySource,
  QueueView,
  QuotaInfo,
  RefreshResult,
  RepeatMode,
  ResolveResult,
  SearchOptions,
  SearchResults,
  Station,
  StationConfig,
  Video,
  WatchCounts,
  WatchFilter,
} from "@/types/youtube";
import type {
  AiProviderId,
  AppInfo,
  AppSettings,
  SecretKind,
  SecretStatus,
} from "@/types/settings";

export const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    try {
      const { webInvoke } = await import("@/web/backend");
      return await webInvoke<T>(cmd, args);
    } catch (e) {
      throw AppError.from(e);
    }
  }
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
    call<number[]>("ai_append_messages", { conversationId, messages, provider, model }),
  aiCancel: (requestId: string) => call<void>("ai_cancel", { requestId }),
  aiProfile: () => call<TasteProfile>("ai_profile"),
  aiMemoryList: () => call<Memory[]>("ai_memory_list"),
  aiMemoryAdd: (content: string) => call<number>("ai_memory_add", { content }),
  aiMemoryDelete: (id: number) => call<void>("ai_memory_delete", { id }),
  aiMemoryClear: () => call<void>("ai_memory_clear"),
  aiConversationList: () => call<ConversationSummary[]>("ai_conversation_list"),
  aiConversationGet: (id: number) => call<Conversation>("ai_conversation_get", { id }),
  aiConversationRename: (id: number, title: string) => call<void>("ai_conversation_rename", { id, title }),
  aiConversationDelete: (id: number) => call<void>("ai_conversation_delete", { id }),
  aiConversationTruncate: (id: number, fromMessageId: number) => call<void>("ai_conversation_truncate", { id, fromMessageId }),

  // YouTube
  ytSearch: (query: string, options?: SearchOptions) => call<SearchResults>("yt_search", { query, options }),
  ytVideos: (ids: string[]) => call<Video[]>("yt_videos", { ids }),
  ytChart: (categoryId?: string, max?: number) => call<Video[]>("yt_chart", { categoryId, max }),
  ytPlaylist: (id: string, pageToken?: string) =>
    call<{ info: PlaylistInfo | null; videos: Video[]; nextPageToken: string | null }>("yt_playlist", { id, pageToken }),
  ytQuota: () => call<QuotaInfo>("yt_quota"),
  ytResolve: (input: string) => call<ResolveResult>("yt_resolve", { input }),
  ytChannelInfo: (id: string) => call<ChannelInfo>("yt_channel_info", { id }),

  // チャンネル
  channelAdd: (input: string) => call<{ channel: ChannelInfo; videoCount: number }>("channel_add", { input }),
  channelRefresh: (force = false) => call<RefreshResult>("channel_refresh", { force }),
  channelFetchMore: (id: string, pageToken?: string) =>
    call<{ videos: Video[]; nextPageToken: string | null }>("channel_fetch_more", { id, pageToken }),
  channelList: () => call<Channel[]>("channel_list"),
  channelUpdate: (id: string, patch: { note?: string; excludeFromRadio?: boolean; categoryIds?: number[] }) =>
    call<void>("channel_update", { id, patch }),
  channelRemove: (id: string) => call<void>("channel_remove", { id }),
  channelVideos: (id: string, limit?: number, offset?: number) => call<Video[]>("channel_videos", { id, limit, offset }),
  categoryList: () => call<Category[]>("category_list"),
  categoryCreate: (name: string, color?: string) => call<number>("category_create", { name, color }),
  categoryRename: (id: number, name: string) => call<void>("category_rename", { id, name }),
  categoryDelete: (id: number) => call<void>("category_delete", { id }),

  // 視聴状態・履歴
  watchProgress: (videoId: string, position: number, duration: number, historyId: number | null, source: PlaySource) =>
    call<{ status: string; progress: number; historyId: number | null }>("watch_progress", {
      videoId,
      position,
      duration,
      historyId,
      source,
    }),
  watchEnded: (videoId: string) => call<void>("watch_ended", { videoId }),
  watchSetStatus: (ids: string[], status: "watched" | "unwatched") => call<number>("watch_set_status", { ids, status }),
  watchList: (filter: WatchFilter) => call<Video[]>("watch_list", { filter }),
  watchCounts: (filter: WatchFilter) => call<WatchCounts>("watch_counts", { filter }),
  historyList: (limit?: number, offset?: number) => call<HistoryEntry[]>("history_list", { limit, offset }),
  historyClear: () => call<void>("history_clear"),
  historyRemoveEntry: (id: number) => call<void>("history_remove_entry", { id }),
  historyForgetVideo: (videoId: string) => call<number>("history_forget_video", { videoId }),
  homeFeed: () => call<HomeFeed>("home_feed"),
  videosGet: (ids: string[]) => call<Video[]>("videos_get", { ids }),

  // ライブラリ
  favoriteSet: (videoId: string, on: boolean) => call<void>("favorite_set", { videoId, on }),
  favoritesList: () => call<Video[]>("favorites_list"),
  playlistList: () => call<Playlist[]>("playlist_list"),
  playlistItems: (id: number) => call<Video[]>("playlist_items", { id }),
  playlistCreate: (name: string, videoIds: string[]) => call<number>("playlist_create", { name, videoIds }),
  playlistAddVideos: (id: number, videoIds: string[]) => call<number>("playlist_add_videos", { id, videoIds }),
  watchLaterAdd: (videoIds: string[]) => call<number>("watch_later_add", { videoIds }),
  playlistRemoveVideo: (id: number, videoId: string) => call<void>("playlist_remove_video", { id, videoId }),
  playlistDelete: (id: number) => call<void>("playlist_delete", { id }),
  playlistImport: (youtubeId: string) => call<number>("playlist_import", { youtubeId }),

  // キュー
  queueGet: () => call<QueueView>("queue_get"),
  queueAdd: (videoIds: string[], mode: "end" | "next" | "now" = "end", addedBy: "user" | "auto" | "ai" = "user") =>
    call<QueueView>("queue_add", { videoIds, mode, addedBy }),
  queueRemove: (itemId: number) => call<QueueView>("queue_remove", { itemId }),
  queueMove: (itemId: number, toIndex: number) => call<QueueView>("queue_move", { itemId, toIndex }),
  queueSetCurrent: (itemId: number | null) => call<unknown>("queue_set_current", { itemId }),
  queueSetMode: (shuffle?: boolean, repeat?: RepeatMode) => call<QueueView>("queue_set_mode", { shuffle, repeat }),
  queueClear: (mode: "all" | "played" | "upcoming") => call<QueueView>("queue_clear", { mode }),

  // ラジオ局
  stationList: () => call<Station[]>("station_list"),
  stationSave: (id: number | null, name: string, config: StationConfig) => call<number>("station_save", { id, name, config }),
  stationTouch: (id: number) => call<void>("station_touch", { id }),
  stationDelete: (id: number) => call<void>("station_delete", { id }),
  radioLocalCandidates: (config: StationConfig, excludeIds: string[], limit?: number) =>
    call<Video[]>("radio_local_candidates", { config, excludeIds, limit }),

  // 端末間の同期（src/features/sync だけが使う）
  syncQuery: (sql: string, params: unknown[] = []) => call<Record<string, unknown>[]>("sync_query", { sql, params }),
  syncExecute: (statements: { sql: string; params?: unknown[] }[]) =>
    call<number>("sync_execute", { statements: statements.map((s) => ({ sql: s.sql, params: s.params ?? [] })) }),
  // Google 連携（デスクトップ版。Web 版は src/features/sync/auth.ts がブラウザで行う）
  googleSignIn: () => call<GoogleStatus>("google_sign_in"),
  googleStatus: () => call<GoogleStatus>("google_status"),
  googleAccessToken: () => call<string>("google_access_token"),
  googleSignOut: () => call<void>("google_sign_out"),
};

export interface GoogleStatus {
  available: boolean;
  connected: boolean;
  email: string | null;
}

/**
 * 返事を少しずつ受け取りながら AI に問い合わせる。
 * Tauri 外やストリーミング非対応の場合は通常の問い合わせにする。
 */
export async function aiChatStream(
  request: ChatRequest,
  provider: AiProviderId,
  requestId: string,
  onDelta: (text: string) => void,
): Promise<ChatResponse> {
  if (!isTauri()) {
    try {
      const { webChatStream } = await import("@/web/backend");
      return await webChatStream(request, provider, requestId, onDelta);
    } catch (e) {
      throw AppError.from(e);
    }
  }
  let unlisten: (() => void) | null = null;
  try {
    const { listen } = await import("@tauri-apps/api/event");
    unlisten = await listen<{ requestId: string; text: string }>("ai-stream", (e) => {
      if (e.payload.requestId === requestId) onDelta(e.payload.text);
    });
  } catch {
    unlisten = null;
  }
  try {
    return await call<ChatResponse>("ai_chat_stream", { request, provider, requestId });
  } finally {
    if (unlisten) {
      const u = unlisten;
      void Promise.resolve()
        .then(u)
        .catch(() => {});
    }
  }
}

/** Ollama のモデルダウンロード進捗を購読する。戻り値で購読解除 */
export async function onOllamaPullProgress(cb: (p: PullProgress) => void): Promise<() => void> {
  if (!isTauri()) return () => {};
  try {
    const { listen } = await import("@tauri-apps/api/event");
    const unlisten = await listen<PullProgress>("ollama-pull-progress", (e) => cb(e.payload));
    return () => {
      // 解除の失敗（既に解除済みなど）は無視する
      void Promise.resolve()
        .then(unlisten)
        .catch(() => {});
    };
  } catch {
    // 進捗が見えないだけで、ダウンロード自体は続行できる
    return () => {};
  }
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
