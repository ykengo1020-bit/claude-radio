/** src-tauri/src/settings.rs の AppSettings と対応 */

export type Theme = "dark" | "light" | "system";
export type VideoSize = "small" | "large";
export type ScreenKey =
  | "home"
  | "discover"
  | "radio"
  | "channels"
  | "library"
  | "watch"
  | "ai"
  | "history"
  | "settings";

export interface AppSettings {
  theme: Theme;
  startupScreen: ScreenKey;
  autoplay: boolean;
  autoSelect: boolean;
  watchedThreshold: number;
  fetchIntervalMin: number;
  volume: number;
  playbackRate: number;
  videoSize: VideoSize;
  sleepTimerMin: number;
  aiProvider: AiProviderId;
  aiModels: Partial<Record<AiProviderId, string>>;
  ollamaUrl: string;
  lmstudioUrl: string;
  customBaseUrl: string;
  showMarkWatchedButton: boolean;
  markWatchedSkips: boolean;
  highlightWatched: boolean;
  excludeWatchedInRandom: boolean;
  aiUseProfile: boolean;
  aiMemory: boolean;
  aiStreaming: boolean;
  aiRecommendSearch: boolean;
}

export type AiProviderId = "ollama" | "lmstudio" | "claude" | "gemini" | "groq" | "openrouter" | "openai" | "custom";

export const DEFAULT_SETTINGS: AppSettings = {
  theme: "dark",
  startupScreen: "home",
  autoplay: true,
  autoSelect: false,
  watchedThreshold: 90,
  fetchIntervalMin: 30,
  volume: 70,
  playbackRate: 1,
  videoSize: "small",
  sleepTimerMin: 0,
  aiProvider: "ollama",
  aiModels: {},
  ollamaUrl: "http://localhost:11434",
  lmstudioUrl: "http://localhost:1234",
  customBaseUrl: "",
  showMarkWatchedButton: true,
  markWatchedSkips: true,
  highlightWatched: true,
  excludeWatchedInRandom: true,
  aiUseProfile: true,
  aiMemory: true,
  aiStreaming: true,
  aiRecommendSearch: true,
};

export const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export type SecretKind = "youtube" | "claude" | "gemini" | "groq" | "openrouter" | "openai" | "custom";

export interface SecretStatus {
  kind: SecretKind;
  configured: boolean;
  hint: string | null;
}

export interface AppInfo {
  version: string;
  dataDir: string;
  dbPath: string;
  schemaVersion: number;
}
