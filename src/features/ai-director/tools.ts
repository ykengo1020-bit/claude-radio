/**
 * AI ディレクターが使えるツール（許可リスト）。
 * ここに無い操作は AI から一切実行できない。削除系の操作は定義しない。
 * 引数はすべてここで検証してから実行する。
 */
import { getCurrentPath, navigateTo } from "@/app/navigation";
import { SCREENS } from "@/app/screens";
import { usePlayerStore } from "@/features/player/playerStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { PLAYBACK_RATES, type ScreenKey, type Theme, type VideoSize } from "@/types/settings";
import type { ToolCall, ToolDef } from "@/types/ai";

const SCREEN_KEYS = SCREENS.map((s) => s.key);

export const TOOL_DEFS: ToolDef[] = [
  {
    name: "get_app_state",
    description: "現在の画面・音量・再生速度・テーマ・再生中の動画など、アプリの状態を取得する。",
    parameters: { type: "object", properties: {}, required: [] },
  },
  {
    name: "navigate_to_screen",
    description:
      "アプリの画面を切り替える。home=ホーム, discover=見つける(検索), radio=ラジオ, channels=マイチャンネル, library=ライブラリ, watch=視聴状況, history=履歴, ai=AIディレクター, settings=設定",
    parameters: {
      type: "object",
      properties: { screen: { type: "string", enum: SCREEN_KEYS } },
      required: ["screen"],
    },
  },
  {
    name: "set_volume",
    description: "音量を 0〜100 で設定する。",
    parameters: {
      type: "object",
      properties: { volume: { type: "integer", minimum: 0, maximum: 100 } },
      required: ["volume"],
    },
  },
  {
    name: "set_playback_rate",
    description: "再生速度を設定する。",
    parameters: {
      type: "object",
      properties: { rate: { type: "number", enum: [...PLAYBACK_RATES] } },
      required: ["rate"],
    },
  },
  {
    name: "set_video_size",
    description: "動画の表示サイズを切り替える。small=小さく（ラジオ向け）, large=大きく",
    parameters: {
      type: "object",
      properties: { size: { type: "string", enum: ["small", "large"] } },
      required: ["size"],
    },
  },
  {
    name: "set_theme",
    description: "アプリの配色を変える。dark=ダーク, light=ライト, system=OSに合わせる",
    parameters: {
      type: "object",
      properties: { theme: { type: "string", enum: ["dark", "light", "system"] } },
      required: ["theme"],
    },
  },
];

export interface ToolResult {
  ok: boolean;
  /** AI に返す内容 */
  content: string;
  /** 画面に表示する短い説明 */
  summary: string;
}

const fail = (summary: string): ToolResult => ({ ok: false, content: JSON.stringify({ error: summary }), summary });
const done = (summary: string, data: unknown = { ok: true }): ToolResult => ({
  ok: true,
  content: JSON.stringify(data),
  summary,
});

export function executeTool(call: ToolCall): ToolResult {
  const a = (call.arguments ?? {}) as Record<string, unknown>;
  const settings = useSettingsStore.getState();

  switch (call.name) {
    case "get_app_state": {
      const s = settings.settings;
      const p = usePlayerStore.getState();
      const screen = SCREENS.find((x) => x.path === getCurrentPath());
      return done("アプリの状態を確認", {
        screen: screen?.key ?? null,
        volume: s.volume,
        playbackRate: s.playbackRate,
        theme: s.theme,
        videoSize: s.videoSize,
        nowPlaying: p.current ? { title: p.current.title, channel: p.current.channelTitle } : null,
        isPlaying: p.isPlaying,
      });
    }
    case "navigate_to_screen": {
      const key = a.screen as ScreenKey;
      const screen = SCREENS.find((s) => s.key === key);
      if (!screen) return fail("不明な画面です");
      if (!navigateTo(screen.path)) return fail("画面を切り替えられませんでした");
      return done(`「${screen.label}」を開きました`);
    }
    case "set_volume": {
      const v = Number(a.volume);
      if (!Number.isFinite(v)) return fail("音量の値が正しくありません");
      const volume = Math.round(Math.min(100, Math.max(0, v)));
      settings.update({ volume });
      return done(`音量を ${volume} にしました`);
    }
    case "set_playback_rate": {
      const r = Number(a.rate);
      if (!PLAYBACK_RATES.includes(r as (typeof PLAYBACK_RATES)[number])) return fail("その再生速度は使えません");
      settings.update({ playbackRate: r });
      return done(`再生速度を ${r}x にしました`);
    }
    case "set_video_size": {
      const size = a.size as VideoSize;
      if (size !== "small" && size !== "large") return fail("表示サイズが正しくありません");
      settings.update({ videoSize: size });
      return done(size === "small" ? "動画を小さく表示にしました" : "動画を大きく表示にしました");
    }
    case "set_theme": {
      const theme = a.theme as Theme;
      if (!["dark", "light", "system"].includes(theme)) return fail("テーマが正しくありません");
      settings.update({ theme });
      const label = { dark: "ダーク", light: "ライト", system: "OS に合わせる" }[theme];
      return done(`テーマを「${label}」にしました`);
    }
    default:
      return fail(`「${call.name}」という操作はできません`);
  }
}

export function systemPrompt(): string {
  const now = new Date().toLocaleString("ja-JP", { dateStyle: "full", timeStyle: "short" });
  return [
    "あなたは YouTube ラジオアプリ「Claude Radio」の AI ディレクターです。",
    "利用者が作業中・勉強中・ゲーム中に聴く番組選びや、アプリの操作を手伝います。",
    `現在日時: ${now}`,
    "",
    "## ルール",
    "- 日本語で、短く親しみやすく答える（2〜4文程度）。",
    "- アプリを操作するときは、用意されたツールだけを使う。ツールで実行した結果は短く伝える。",
    "- 動画の検索・再生・再生キュー・チャンネル登録の機能は次のアップデートで使えるようになる。頼まれたら、まだできないと正直に伝え、今できること（音量・速度・画面の切り替えなど）を提案する。",
    "- できないことを、できたように言わない。チャンネル・動画・履歴を削除する操作はできない。",
  ].join("\n");
}
