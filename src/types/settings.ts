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
  claudeModel: string;
}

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
  claudeModel: "claude-sonnet-5-5",
};

export const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export type SecretKind = "claude" | "youtube";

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
