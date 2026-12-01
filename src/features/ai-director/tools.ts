/**
 * AI ディレクターが使えるツール（許可リスト）。
 * ここに無い操作は AI から一切実行できない。チャンネル・動画・履歴・プレイリストを削除する操作は定義しない。
 * 引数はすべてここで検証してから実行する。
 */
import { getCurrentPath, navigateTo } from "@/app/navigation";
import { SCREENS } from "@/app/screens";
import { usePlayerStore } from "@/features/player/playerStore";
import { describeStation, GENRES } from "@/features/radio/stationEngine";
import { errorMessage } from "@/lib/errors";
import { formatDuration } from "@/lib/format";
import { invalidateProfile, loadProfile, nowContext, profileForAi } from "./profile";
import { ipc } from "@/lib/ipc";
import { useLibraryStore } from "@/stores/libraryStore";
import { useSettingsStore } from "@/stores/settingsStore";
import { PLAYBACK_RATES, type ScreenKey, type Theme, type VideoSize } from "@/types/settings";
import type { ToolCall, ToolDef } from "@/types/ai";
import type { StationConfig, Video, WatchStatus } from "@/types/youtube";

const SCREEN_KEYS = SCREENS.map((s) => s.key);
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required });
const ids = { type: "array", items: { type: "string" }, minItems: 1, maxItems: 50, description: "動画 ID（検索結果などで得たもの）" };

const BASE_TOOL_DEFS: ToolDef[] = [
  {
    name: "get_my_profile",
    description:
      "利用者の詳しい視聴プロフィール（よく聴く・飛ばすチャンネル、時間帯、長さの好み、最近・お気に入り・後で聴く、カテゴリー、メモ、覚えた好み）を取得する。おすすめを考えるときに使う。",
    parameters: obj({}),
  },
  {
    name: "list_unwatched_from_my_channels",
    description:
      "マイチャンネルの未視聴動画を取得する（YouTube のクォータを使わない）。おすすめはまずここから探す。channel にチャンネル名か ID、category にカテゴリー名で絞り込める。",
    parameters: obj({
      channel: { type: "string" },
      category: { type: "string" },
      min_minutes: { type: "integer", minimum: 0 },
      max_minutes: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 1, maximum: 25 },
    }),
  },
  {
    name: "get_app_state",
    description: "現在の画面・再生中の動画（ID・チャンネル ID）・ラジオ・キューの残り・音量などを取得する。",
    parameters: obj({}),
  },
  {
    name: "search_youtube",
    description:
      "YouTube を検索する。1 回で 1 日のクォータの 1%（100 ユニット）を使うので、1 回の依頼で 2 回までにする。結果の動画 ID は再生やキュー追加に使える。",
    parameters: obj(
      {
        query: { type: "string", description: "検索語（具体的に）" },
        kind: { type: "string", enum: ["video", "live", "channel"], description: "video=動画, live=配信中のライブ, channel=チャンネル" },
        duration: { type: "string", enum: ["any", "short", "medium", "long"], description: "short=4分未満, medium=4〜20分, long=20分以上" },
        max_results: { type: "integer", minimum: 1, maximum: 15 },
      },
      ["query"],
    ),
  },
  {
    name: "play_videos",
    description: "動画を今すぐ再生する。複数指定すると続けて再生する。",
    parameters: obj({ video_ids: ids }, ["video_ids"]),
  },
  {
    name: "add_to_queue",
    description: "動画を再生キューに追加する。position=next で次に再生、end で最後に追加。",
    parameters: obj({ video_ids: ids, position: { type: "string", enum: ["next", "end"] } }, ["video_ids"]),
  },
  {
    name: "get_queue",
    description: "再生キューの内容（再生中と、これから再生する動画）を取得する。",
    parameters: obj({}),
  },
  {
    name: "player_control",
    description: "再生・一時停止・次の動画・前の動画。",
    parameters: obj({ action: { type: "string", enum: ["play", "pause", "next", "previous"] } }, ["action"]),
  },
  {
    name: "start_radio",
    description: [
      "ラジオ（条件に合う動画を自動で流し続ける）を開始する。これから再生する予定のキューは入れ替わる。",
      "source: all_channels=登録チャンネルすべて / channel=特定の登録チャンネル（value にチャンネル ID か名前）/ category=カテゴリー（value に名前）",
      `/ genre=ジャンル（value: ${GENRES.map((g) => g.label).join("・")}）/ search=検索語（value に検索語）/ ai=気分や雰囲気（value に説明）。`,
      "「もっと落ち着いた動画」のような雰囲気の指示は ai を使う。登録チャンネル系は YouTube のクォータを使わない。",
    ].join(""),
    parameters: obj(
      {
        source: { type: "string", enum: ["all_channels", "channel", "category", "genre", "search", "ai"] },
        value: { type: "string" },
        min_minutes: { type: "integer", minimum: 0, description: "この長さ以上の動画だけ（分）" },
        include_watched: { type: "boolean", description: "視聴済みも流す。利用者が「見たことあるのも流して」などと指定したときだけ true" },
      },
      ["source"],
    ),
  },
  { name: "stop_radio", description: "ラジオの自動選曲を止める（再生中の動画はそのまま）。", parameters: obj({}) },
  {
    name: "list_my_channels",
    description: "マイチャンネル（このアプリに登録したチャンネル）とカテゴリーの一覧を取得する。",
    parameters: obj({}),
  },
  {
    name: "add_channel",
    description: "チャンネルをマイチャンネルに登録する（チャンネル ID・@ハンドル・URL）。登録解除はできない。",
    parameters: obj({ channel: { type: "string" } }, ["channel"]),
  },
  {
    name: "get_watch_status",
    description: "視聴状況（未視聴・視聴途中・視聴済み）の動画一覧を取得する。",
    parameters: obj(
      { status: { type: "string", enum: ["unwatched", "in_progress", "watched"] }, limit: { type: "integer", minimum: 1, maximum: 20 } },
      ["status"],
    ),
  },
  {
    name: "get_recent_history",
    description: "最近再生した動画を取得する（好みを知るのに使う）。",
    parameters: obj({ limit: { type: "integer", minimum: 1, maximum: 30 } }),
  },
  {
    name: "save_for_later",
    description: "動画を「後で聴く」プレイリストに追加する。「この動画は後で聴きたい」は再生中の動画 ID で呼ぶ。",
    parameters: obj({ video_ids: ids }, ["video_ids"]),
  },
  {
    name: "mark_watched",
    description: "動画を視聴済み（もう見た）にする。video_ids を省略すると再生中の動画。",
    parameters: obj({ video_ids: ids }),
  },
  {
    name: "add_favorite",
    description: "動画をお気に入りに追加する。",
    parameters: obj({ video_ids: ids }, ["video_ids"]),
  },
  {
    name: "navigate_to_screen",
    description:
      "アプリの画面を切り替える。home=ホーム, discover=見つける(検索), radio=ラジオ, channels=マイチャンネル, library=ライブラリ, watch=視聴状況, history=履歴, ai=AIディレクター, settings=設定",
    parameters: obj({ screen: { type: "string", enum: SCREEN_KEYS } }, ["screen"]),
  },
  { name: "set_volume", description: "音量を 0〜100 で設定する。", parameters: obj({ volume: { type: "integer", minimum: 0, maximum: 100 } }, ["volume"]) },
  {
    name: "set_playback_rate",
    description: "再生速度を設定する。",
    parameters: obj({ rate: { type: "number", enum: [...PLAYBACK_RATES] } }, ["rate"]),
  },
  {
    name: "set_video_size",
    description: "動画の表示サイズを切り替える。small=小さく（ラジオ向け）, large=大きく",
    parameters: obj({ size: { type: "string", enum: ["small", "large"] } }, ["size"]),
  },
  {
    name: "set_sleep_timer",
    description: "スリープタイマー（指定した分数後に停止）。0 で解除。",
    parameters: obj({ minutes: { type: "integer", minimum: 0, maximum: 600 } }, ["minutes"]),
  },
  {
    name: "set_theme",
    description: "アプリの配色を変える。dark=ダーク, light=ライト, system=OSに合わせる",
    parameters: obj({ theme: { type: "string", enum: ["dark", "light", "system"] } }, ["theme"]),
  },
];

const MEMORY_TOOL: ToolDef = {
  name: "remember_preference",
  description:
    "利用者が話した好み・苦手・習慣を、次回以降も覚えておく（例: 「夜は静かな曲が好き」「ホラー系は苦手」）。短い 1 文で。忘れる操作はできない（利用者が設定画面で消せる）。",
  parameters: obj({ content: { type: "string", description: "覚える内容（1 文・300 文字以内）" } }, ["content"]),
};

/** 設定に応じて使えるツール */
export function toolDefs(): ToolDef[] {
  const s = useSettingsStore.getState().settings;
  return [...BASE_TOOL_DEFS, ...(s.aiMemory ? [MEMORY_TOOL] : [])].filter((t) => s.aiUseProfile || t.name !== "get_my_profile");
}

/** 互換用 */
export const TOOL_DEFS = BASE_TOOL_DEFS;

export interface ToolResult {
  ok: boolean;
  /** AI に返す内容（JSON 文字列） */
  content: string;
  /** 画面に表示する短い説明 */
  summary: string;
}

const fail = (summary: string): ToolResult => ({ ok: false, content: JSON.stringify({ error: summary }), summary });
const done = (summary: string, data: unknown = { ok: true }): ToolResult => ({ ok: true, content: JSON.stringify(data), summary });

/** AI に渡す動画の要約 */
function brief(v: Video) {
  return {
    id: v.id,
    title: v.title,
    channel: v.channelTitle,
    channelId: v.channelId,
    duration: v.liveStatus === "live" ? "ライブ中" : formatDuration(v.durationSec),
    status: v.watchStatus,
    ...(v.isShort ? { short: true } : {}),
  };
}

function idList(a: Record<string, unknown>): string[] | null {
  const v = a.video_ids;
  if (!Array.isArray(v)) return null;
  const list = v.filter((x): x is string => typeof x === "string" && /^[\w-]{11}$/.test(x)).slice(0, 50);
  return list.length ? list : null;
}

/** 指定された ID の動画を取得する（DB に無ければ YouTube から詳細を取る） */
async function videosFor(a: Record<string, unknown>): Promise<Video[] | ToolResult> {
  const list = idList(a);
  if (!list) return fail("動画 ID が正しくありません");
  try {
    const vs = await ipc.ytVideos(list);
    return vs.length ? vs : fail("動画が見つかりませんでした");
  } catch (e) {
    return fail(errorMessage(e));
  }
}

export async function executeTool(call: ToolCall): Promise<ToolResult> {
  const a = (call.arguments ?? {}) as Record<string, unknown>;
  const settings = useSettingsStore.getState();
  const player = usePlayerStore.getState();

  try {
    switch (call.name) {
      case "get_app_state": {
        const s = settings.settings;
        const q = player.queue;
        const idx = q.items.findIndex((i) => i.id === q.currentId);
        const screen = SCREENS.find((x) => x.path === getCurrentPath());
        return done("アプリの状態を確認", {
          screen: screen?.key ?? null,
          nowPlaying: player.current ? { ...brief(player.current), positionSec: Math.round(player.positionSec) } : null,
          isPlaying: player.isPlaying,
          radio: player.station ? { name: player.station.name, description: describeStation(player.station.config) } : null,
          queueRemaining: idx >= 0 ? q.items.length - idx - 1 : q.items.length,
          volume: s.volume,
          playbackRate: s.playbackRate,
          sleepTimer: player.sleepAt ? Math.ceil((player.sleepAt - Date.now()) / 60000) : null,
          myChannelCount: useLibraryStore.getState().channels.length,
        });
      }

      case "get_my_profile": {
        if (!settings.settings.aiUseProfile) return fail("視聴データの利用は設定でオフになっています");
        const p = await loadProfile(true);
        if (!p) return fail("プロフィールを読み込めませんでした");
        const { memories, ...rest } = p;
        return done("あなたの視聴傾向を確認", {
          ...rest,
          memories: settings.settings.aiMemory ? memories.map((m) => m.content) : [],
        });
      }

      case "list_unwatched_from_my_channels": {
        const lib = useLibraryStore.getState();
        if (!lib.channels.length) return fail("マイチャンネルが登録されていません");
        const ch = typeof a.channel === "string" && a.channel.trim()
          ? lib.channels.find((c) => c.id === a.channel || c.title === a.channel) ?? lib.channels.find((c) => c.title.includes(String(a.channel)))
          : undefined;
        const cat = typeof a.category === "string" && a.category.trim() ? lib.categories.find((c) => c.name === a.category || c.name.includes(String(a.category))) : undefined;
        if (a.channel && !ch) return fail(`マイチャンネルに「${String(a.channel)}」はありません`);
        if (a.category && !cat) return fail(`カテゴリー「${String(a.category)}」はありません`);
        const config: StationConfig = ch
          ? { source: "channels", channelIds: [ch.id] }
          : cat
            ? { source: "category", categoryIds: [cat.id] }
            : { source: "all_channels" };
        config.excludeWatched = true;
        config.shuffle = false;
        if (Number(a.min_minutes) > 0) config.minDuration = Number(a.min_minutes) * 60;
        if (Number(a.max_minutes) > 0) config.maxDuration = Number(a.max_minutes) * 60;
        const limit = Math.min(25, Math.max(1, Number(a.limit) || 15));
        const list = await ipc.radioLocalCandidates(config, [], limit);
        return done(`マイチャンネルの未視聴を確認（${list.length} 件）`, { videos: list.map(brief) });
      }

      case "remember_preference": {
        if (!settings.settings.aiMemory) return fail("好みを覚える機能は設定でオフになっています");
        const content = String(a.content ?? "").trim();
        if (!content) return fail("覚える内容がありません");
        const id = await ipc.aiMemoryAdd(content);
        invalidateProfile();
        return done(id ? `「${content}」を覚えました` : "すでに覚えています");
      }

      case "search_youtube": {
        const query = String(a.query ?? "").trim();
        if (!query) return fail("検索語がありません");
        const kind = a.kind === "live" || a.kind === "channel" ? a.kind : "video";
        const duration = ["short", "medium", "long"].includes(String(a.duration)) ? (a.duration as "short" | "medium" | "long") : undefined;
        const max = Math.min(15, Math.max(1, Number(a.max_results) || 8));
        const r = await ipc.ytSearch(query, { kind, duration, maxResults: max });
        if (kind === "channel") {
          return done(`「${query}」のチャンネルを検索`, {
            channels: r.channels.map((c) => ({ id: c.id, title: c.title, handle: c.handle, registered: useLibraryStore.getState().isRegistered(c.id) })),
          });
        }
        return done(`「${query}」を検索（${r.videos.length} 件）`, { videos: r.videos.map(brief) });
      }

      case "play_videos": {
        const vs = await videosFor(a);
        if (!Array.isArray(vs)) return vs;
        await player.playNow(vs, "ai");
        return done(vs.length > 1 ? `${vs.length} 本の動画を再生` : `「${vs[0]!.title}」を再生`);
      }

      case "add_to_queue": {
        const vs = await videosFor(a);
        if (!Array.isArray(vs)) return vs;
        const pos = a.position === "next" ? "next" : "end";
        await player.enqueue(vs, pos, "ai");
        return done(pos === "next" ? `${vs.length} 本を次に再生` : `${vs.length} 本をキューに追加`);
      }

      case "get_queue": {
        const q = player.queue;
        const idx = q.items.findIndex((i) => i.id === q.currentId);
        return done("キューを確認", {
          current: idx >= 0 ? brief(q.items[idx]!.video) : null,
          upcoming: q.items.slice(idx + 1, idx + 21).map((i) => brief(i.video)),
          total: q.items.length,
          shuffle: q.shuffle,
          repeat: q.repeat,
        });
      }

      case "player_control": {
        switch (a.action) {
          case "play":
            if (!player.isPlaying) player.togglePlay();
            return done("再生しました");
          case "pause":
            if (player.isPlaying) player.togglePlay();
            return done("一時停止しました");
          case "next":
            await player.next();
            return done("次の動画へ");
          case "previous":
            await player.prev();
            return done("前の動画へ");
          default:
            return fail("その操作はできません");
        }
      }

      case "start_radio": {
        const source = String(a.source);
        const value = String(a.value ?? "").trim();
        const lib = useLibraryStore.getState();
        const base: Partial<StationConfig> = {
          // 指定が無ければ設定「選曲で視聴済みを流さない」に従う
          excludeWatched: a.include_watched === true ? false : undefined,
          minDuration: Number(a.min_minutes) > 0 ? Number(a.min_minutes) * 60 : null,
        };
        let name: string;
        let config: StationConfig;
        switch (source) {
          case "all_channels":
            if (!lib.channels.length) return fail("マイチャンネルが登録されていません");
            name = "登録チャンネル ラジオ";
            config = { ...base, source: "all_channels" };
            break;
          case "channel": {
            const ch = lib.channels.find((c) => c.id === value || c.title === value || c.handle === value.replace(/^@/, "")) ??
              lib.channels.find((c) => c.title.includes(value));
            if (!ch) return fail(`マイチャンネルに「${value}」が見つかりません（先に add_channel で登録できます）`);
            name = `${ch.title} ラジオ`;
            config = { ...base, source: "channels", channelIds: [ch.id] };
            break;
          }
          case "category": {
            const cat = lib.categories.find((c) => c.name === value) ?? lib.categories.find((c) => c.name.includes(value));
            if (!cat) return fail(`カテゴリー「${value}」が見つかりません（ある: ${lib.categories.map((c) => c.name).join("、") || "なし"}）`);
            name = `${cat.name} ラジオ`;
            config = { ...base, source: "category", categoryIds: [cat.id] };
            break;
          }
          case "genre": {
            const g = GENRES.find((x) => x.label === value || x.label.includes(value) || value.includes(x.label)) ?? GENRES[0]!;
            name = `${g.label}ラジオ`;
            config = { ...base, source: "genre", genreId: g.id };
            break;
          }
          case "search":
            if (!value) return fail("検索語がありません");
            name = `検索: ${value}`;
            config = { ...base, source: "search", query: value };
            break;
          case "ai":
            if (!value) return fail("どんな雰囲気か value に書いてください");
            name = `AI: ${value}`;
            config = { ...base, source: "ai", prompt: value };
            break;
          default:
            return fail("ラジオの種類が正しくありません");
        }
        await player.startStation({ name, config });
        const st = usePlayerStore.getState();
        if (!st.station) return fail("条件に合う動画が見つかりませんでした");
        return done(`「${name}」を開始`, { nowPlaying: st.current ? brief(st.current) : null, queued: st.queue.items.length });
      }

      case "stop_radio":
        player.stopStation();
        return done("ラジオを止めました");

      case "list_my_channels": {
        const lib = useLibraryStore.getState();
        return done("マイチャンネルを確認", {
          channels: lib.channels.map((c) => ({
            id: c.id,
            title: c.title,
            categories: lib.categories.filter((x) => c.categoryIds.includes(x.id)).map((x) => x.name),
            unwatched: c.unwatchedCount,
          })),
          categories: lib.categories.map((c) => c.name),
        });
      }

      case "add_channel": {
        const input = String(a.channel ?? "").trim();
        if (!input) return fail("チャンネルが指定されていません");
        const r = await ipc.channelAdd(input);
        useLibraryStore.getState().bump();
        return done(`「${r.channel.title}」を登録`, { id: r.channel.id, title: r.channel.title, videos: r.videoCount });
      }

      case "get_watch_status": {
        const status = (["unwatched", "in_progress", "watched"].includes(String(a.status)) ? a.status : "unwatched") as WatchStatus;
        const limit = Math.min(20, Math.max(1, Number(a.limit) || 10));
        const list = await ipc.watchList({ status, limit });
        return done(`視聴状況を確認（${list.length} 件）`, { videos: list.map((v) => ({ ...brief(v), progress: Math.round(v.progress * 100) })) });
      }

      case "get_recent_history": {
        const limit = Math.min(30, Math.max(1, Number(a.limit) || 10));
        const h = await ipc.historyList(limit);
        return done("最近の再生履歴を確認", { history: h.map((e) => ({ ...brief(e.video), playedAt: e.playedAt })) });
      }

      case "save_for_later": {
        const list = idList(a);
        if (!list) return fail("動画 ID が正しくありません");
        await ipc.ytVideos(list);
        const n = await ipc.watchLaterAdd(list);
        useLibraryStore.getState().bump();
        return done(n > 0 ? `「後で聴く」に ${n} 本追加` : "すでに「後で聴く」にあります");
      }

      case "mark_watched": {
        const list = idList(a) ?? (player.current ? [player.current.id] : null);
        if (!list) return fail("視聴済みにする動画がありません");
        if (player.current && list.length === 1 && list[0] === player.current.id && player.current.watchStatus !== "watched") {
          await player.toggleCurrentWatched();
        } else {
          await ipc.watchSetStatus(list, "watched");
          useLibraryStore.getState().bump();
        }
        return done(`${list.length} 本を視聴済みにしました`);
      }

      case "add_favorite": {
        const list = idList(a);
        if (!list) return fail("動画 ID が正しくありません");
        await ipc.ytVideos(list);
        await Promise.all(list.map((id) => ipc.favoriteSet(id, true)));
        return done(`お気に入りに ${list.length} 本追加`);
      }

      case "navigate_to_screen": {
        const screen = SCREENS.find((s) => s.key === (a.screen as ScreenKey));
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
        player.setExpanded(size === "large");
        return done(size === "small" ? "動画を小さく表示にしました" : "動画を大きく表示にしました");
      }

      case "set_sleep_timer": {
        const m = Math.round(Number(a.minutes));
        if (!Number.isFinite(m) || m < 0 || m > 600) return fail("分数が正しくありません");
        player.setSleep(m || null);
        return done(m ? `${m} 分後に停止します` : "スリープタイマーを解除しました");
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
  } catch (e) {
    return fail(errorMessage(e));
  }
}

export async function systemPrompt(): Promise<string> {
  const lib = useLibraryStore.getState();
  const p = usePlayerStore.getState();
  const s = useSettingsStore.getState().settings;
  const profile = await profileForAi();
  return [
    "あなたは YouTube ラジオアプリ「Stream Player」の AI ディレクターです。利用者の好みをよく知る、気さくな相棒として話します。",
    "番組選び・おすすめ・再生の操作はもちろん、雑談や質問（音楽・ゲーム・配信者の話、ちょっとした相談など）にも普通に答えます。",
    `現在日時: ${nowContext()}`,
    `マイチャンネル: ${lib.channels.length} 件${lib.categories.length ? `（カテゴリー: ${lib.categories.map((c) => c.name).join("、")}）` : ""}`,
    `再生中: ${p.current ? `「${p.current.title}」（${p.current.channelTitle}, 動画ID ${p.current.id}, チャンネルID ${p.current.channelId}, 状態 ${p.current.watchStatus}）` : "なし"}`,
    p.station ? `ラジオ: ${p.station.name}` : "",
    "",
    profile,
    "",
    "## 話し方",
    "- 日本語で、親しみやすく自然に。普段は 2〜5 文。説明やおすすめの一覧を求められたら箇条書きや見出しを使ってよい（マークダウン可）。",
    "- 視聴傾向や覚えている好みを踏まえて、「最近〇〇をよく聴いているので」のように理由を添えると喜ばれる。ただし知らないことを決めつけない。",
    "",
    "## 操作のルール",
    "- アプリの操作は用意されたツールだけで行う。動画 ID は検索結果・未視聴一覧・キュー・履歴など実際に得たものを使い、推測で作らない。",
    "- おすすめを頼まれたら: まず list_unwatched_from_my_channels（クォータ不要）で探し、足りなければ search_youtube。時間帯や長さの好みも考える。",
    "- 「〜を流して」は、続けて聴きたいなら start_radio、特定の動画なら search_youtube → play_videos。",
    "- 「このチャンネルの動画だけ流して」は再生中のチャンネルで start_radio（source=channel, value=チャンネルID）。未登録なら add_channel してから。",
    "- 「次は〜にして」はキューの次に入れる（add_to_queue position=next）か、雰囲気を変えるならラジオを切り替える。",
    "- 「もう少し落ち着いた動画がいい」のような雰囲気の指示は start_radio（source=ai）。",
    "- 「この動画は後で聴きたい」は再生中の動画 ID で save_for_later。「もう見た」は mark_watched。",
    s.aiMemory ? "- 利用者が好み・苦手・習慣を話したら remember_preference で短く覚える（同じことは何度も覚えない）。" : "",
    s.excludeWatchedInRandom ? "- 視聴済み（status が watched）の動画は、利用者が見返したいと言わない限り選ばない。" : "",
    "- YouTube の検索はクォータを使う（1 回 100 ユニット・1 日 10,000）。1 回の依頼で 2 回まで。",
    "- チャンネル・動画・履歴・プレイリスト・覚えた好みの削除はできない。頼まれたら画面から自分で操作するよう案内する。",
    "- できないことを、できたように言わない。",
  ]
    .filter((x) => x !== "")
    .join("\n");
}
