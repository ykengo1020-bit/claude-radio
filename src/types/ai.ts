/** src-tauri/src/ai/mod.rs と対応 */
import type { AiProviderId } from "./settings";

export type Role = "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: Role;
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatRequest {
  system: string;
  messages: ChatMessage[];
  tools: ToolDef[];
}

export interface ChatResponse {
  message: ChatMessage;
  provider: AiProviderId;
  model: string;
  toolsUnsupported: boolean;
  cancelled?: boolean;
}

export interface ConversationSummary {
  id: number;
  title: string;
  updatedAt: string;
  messageCount: number;
}

export interface ChannelStat {
  channelId: string;
  title: string;
  plays: number;
  listenMinutes: number;
  completionRate: number;
  skipRate: number;
  registered: boolean;
}

export interface Memory {
  id: number;
  content: string;
  createdAt: string;
}

export interface TasteProfile {
  totalPlays: number;
  totalListenHours: number;
  topChannels: ChannelStat[];
  skippedChannels: ChannelStat[];
  playsByTime: [number, number, number, number];
  engagedByLength: [number, number, number];
  recentTitles: string[];
  favoriteTitles: string[];
  watchLaterTitles: string[];
  inProgressTitles: string[];
  categories: { name: string; channels: string[] }[];
  channelNotes: { title: string; note: string }[];
  registeredChannelCount: number;
  unwatchedCount: number;
  memories: Memory[];
}

export interface StoredMessage extends ChatMessage {
  id: number;
  provider: string | null;
  model: string | null;
  createdAt: string;
}

export interface Conversation {
  id: number;
  messages: StoredMessage[];
}

export interface AiTestResult {
  reply: string;
  model: string;
  elapsedMs: number;
}

export interface OllamaStatus {
  running: boolean;
  version: string | null;
  models: { name: string; sizeBytes: number }[];
}

export interface PullProgress {
  model: string;
  status: string;
  completed: number | null;
  total: number | null;
  done: boolean;
}
