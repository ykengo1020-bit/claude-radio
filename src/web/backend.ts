/**
 * Web 版（iPhone・iPad）のバックエンド。デスクトップ版の Rust コマンドと同じ名前・引数・戻り値で動く。
 * lib/ipc.ts が Tauri の外ではここを呼ぶ。
 */
import { AppError } from "@/lib/errors";
import type {
  ChatMessage,
  ChatRequest,
  Conversation,
  StoredMessage,
} from "@/types/ai";
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type SecretKind,
} from "@/types/settings";
import type {
  ChannelInfo,
  SearchOptions,
  StationConfig,
  Video,
  WatchFilter,
} from "@/types/youtube";
import type { SqlValue } from "sql.js";

import * as ai from "./ai";
import { flushNow, now, schemaVersion, sql, type Sql } from "./db";
import * as lib from "./library";
import { ALL_KINDS, deleteSecret, secretStatus, setSecret } from "./secrets";
import { DAILY_QUOTA, parseInput, quotaUsedToday, Yt } from "./youtube";

type Args = Record<string, unknown>;

/** Web 版の初期設定。PC の中の AI は使えないので、無料枠のある Gemini を既定にする */
const WEB_DEFAULTS: AppSettings = { ...DEFAULT_SETTINGS, aiProvider: "gemini" };

export function loadSettings(db: Sql): AppSettings {
  const raw = db.value<string>("SELECT value FROM settings WHERE key = 'app'");
  if (!raw) return WEB_DEFAULTS;
  try {
    return { ...WEB_DEFAULTS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return WEB_DEFAULTS;
  }
}

export function saveSettings(db: Sql, s: AppSettings) {
  db.run(
    `INSERT INTO settings (key, value, updated_at) VALUES ('app', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [JSON.stringify(s), now()],
  );
}

function validate(s: AppSettings) {
  const err = (m: string) => {
    throw new AppError("validation", m);
  };
  if (s.watchedThreshold < 50 || s.watchedThreshold > 100)
    err("視聴済み判定は 50〜100% の範囲で指定してください");
  if (s.fetchIntervalMin < 5 || s.fetchIntervalMin > 1440)
    err("新着動画の取得間隔は 5〜1440 分で指定してください");
  if (s.volume < 0 || s.volume > 100) err("音量は 0〜100 で指定してください");
  if (s.sleepTimerMin < 0 || s.sleepTimerMin > 600)
    err("スリープタイマーは 600 分以内で指定してください");
}

// ── AI の会話 ──────────────────────────────────────────

function conversationMessages(db: Sql, id: number): StoredMessage[] {
  return db
    .all(
      "SELECT id, content, provider, model, created_at FROM ai_messages WHERE conversation_id = ? ORDER BY id",
      [id],
    )
    .flatMap((r) => {
      try {
        const m = JSON.parse(String(r.content)) as ChatMessage;
        return [
          {
            ...m,
            id: Number(r.id),
            provider: (r.provider as string) ?? null,
            model: (r.model as string) ?? null,
            createdAt: String(r.created_at),
          },
        ];
      } catch {
        return [];
      }
    });
}

function createConversation(db: Sql): number {
  const t = now();
  db.run(
    "INSERT INTO ai_conversations (title, created_at, updated_at) VALUES ('', ?, ?)",
    [t, t],
  );
  return db.lastId();
}

/** Rust の serde と同じ形（空の配列・未設定の項目は書かない）で保存する */
function serializeMessage(m: ChatMessage): string {
  const o: Record<string, unknown> = { role: m.role, content: m.content ?? "" };
  if (m.toolCalls?.length) o.toolCalls = m.toolCalls;
  if (m.toolCallId) o.toolCallId = m.toolCallId;
  if (m.toolName) o.toolName = m.toolName;
  return JSON.stringify(o);
}

// ── チャンネルの取得 ──────────────────────────────────

async function fetchChannelVideos(
  yt: Yt,
  uploads: string | null,
): Promise<number> {
  if (!uploads) return 0;
  try {
    const { videos } = await yt.playlistPage(uploads, null);
    return videos.length;
  } catch {
    return 0;
  }
}

// ── 振り分け ──────────────────────────────────────────

export async function webInvoke<T>(cmd: string, a: Args = {}): Promise<T> {
  const db = await sql();
  return (await handle(db, cmd, a)) as T;
}

/** AI の返事を少しずつ受け取る */
export async function webChatStream(
  request: ChatRequest,
  provider: string,
  requestId: string,
  onDelta: (t: string) => void,
) {
  const db = await sql();
  return ai.chat(
    ai.resolve(loadSettings(db), provider),
    request,
    onDelta,
    requestId,
  );
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown, d: number) =>
  typeof v === "number" && isFinite(v) ? v : d;
const ids = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

async function handle(db: Sql, cmd: string, a: Args): Promise<unknown> {
  switch (cmd) {
    // 設定・キー
    case "get_app_info":
      return {
        version: `${__APP_VERSION__}（Web 版）`,
        dataDir: "このブラウザ",
        dbPath: "このブラウザの中（IndexedDB）",
        schemaVersion: await schemaVersion(),
      };
    case "get_settings":
      return loadSettings(db);
    case "update_settings": {
      const next = {
        ...loadSettings(db),
        ...(a.patch as Partial<AppSettings>),
      };
      validate(next);
      saveSettings(db, next);
      return next;
    }
    case "reset_settings":
      saveSettings(db, WEB_DEFAULTS);
      return WEB_DEFAULTS;
    case "get_api_key_status":
      return ALL_KINDS.map(secretStatus);
    case "set_api_key":
      setSecret(a.kind as SecretKind, str(a.value));
      return secretStatus(a.kind as SecretKind);
    case "delete_api_key":
      deleteSecret(a.kind as SecretKind);
      return secretStatus(a.kind as SecretKind);

    // AI
    case "ai_chat":
      return ai.chat(
        ai.resolve(loadSettings(db), a.provider as string),
        a.request as ChatRequest,
      );
    case "ai_chat_stream":
      return ai.chat(
        ai.resolve(loadSettings(db), a.provider as string),
        a.request as ChatRequest,
        null,
        str(a.requestId),
      );
    case "ai_cancel":
      ai.cancel(str(a.requestId));
      return null;
    case "ai_test": {
      const started = performance.now();
      const res = await ai.chat(
        ai.resolve(loadSettings(db), a.provider as string),
        {
          system:
            "あなたは接続テスト用のアシスタントです。日本語でごく短く答えてください。",
          messages: [
            { role: "user", content: "こんにちは。一言で返事してください。" },
          ],
          tools: [],
        },
      );
      return {
        reply: res.message.content,
        model: res.model,
        elapsedMs: Math.round(performance.now() - started),
      };
    }
    case "ai_list_models":
      return ai.listModels(ai.resolve(loadSettings(db), a.provider as string));
    case "ollama_status":
      return { running: false, version: null, models: [] };
    case "ollama_pull":
      throw new AppError(
        "validation",
        "Web 版では Ollama のモデルをダウンロードできません（PC のアプリから行ってください）",
      );
    case "ai_profile":
      return lib.buildProfile(db);
    case "ai_memory_list":
      return lib.memories(db);
    case "ai_memory_add":
      return lib.addMemory(db, str(a.content));
    case "ai_memory_delete":
      db.run("DELETE FROM ai_memories WHERE id = ?", [num(a.id, -1)]);
      return null;
    case "ai_memory_clear":
      db.run("DELETE FROM ai_memories");
      return null;
    case "ai_conversation_list":
      return db
        .all(
          `SELECT c.id, c.title, c.updated_at, (SELECT COUNT(*) FROM ai_messages m WHERE m.conversation_id = c.id) AS cnt
             FROM ai_conversations c ORDER BY c.updated_at DESC, c.id DESC LIMIT 200`,
        )
        .map((r) => ({
          id: Number(r.id),
          title: String(r.title),
          updatedAt: String(r.updated_at),
          messageCount: Number(r.cnt),
        }));
    case "ai_conversation_get": {
      const id = num(a.id, -1);
      if (
        db.value("SELECT id FROM ai_conversations WHERE id = ?", [id]) == null
      )
        throw new AppError("not_found", "会話 が見つかりません");
      db.run("UPDATE ai_conversations SET updated_at = ? WHERE id = ?", [
        now(),
        id,
      ]);
      return {
        id,
        messages: conversationMessages(db, id),
      } satisfies Conversation;
    }
    case "ai_conversation_rename":
      db.run("UPDATE ai_conversations SET title = ? WHERE id = ?", [
        [...str(a.title).trim()].slice(0, 60).join(""),
        num(a.id, -1),
      ]);
      return null;
    case "ai_conversation_delete":
      db.run("DELETE FROM ai_conversations WHERE id = ?", [num(a.id, -1)]);
      return null;
    case "ai_conversation_truncate":
      db.run("DELETE FROM ai_messages WHERE conversation_id = ? AND id >= ?", [
        num(a.id, -1),
        num(a.fromMessageId, 0),
      ]);
      return null;
    case "ai_get_conversation": {
      const id =
        db.value<number>(
          "SELECT id FROM ai_conversations ORDER BY updated_at DESC, id DESC LIMIT 1",
        ) ?? createConversation(db);
      return { id: Number(id), messages: conversationMessages(db, Number(id)) };
    }
    case "ai_new_conversation":
      return { id: createConversation(db), messages: [] };
    case "ai_append_messages": {
      const cid = num(a.conversationId, -1);
      const msgs = (a.messages as ChatMessage[]) ?? [];
      const t = now();
      return db.tx(() => {
        const out = msgs.map((m) => {
          db.run(
            "INSERT INTO ai_messages (conversation_id, role, content, provider, model, created_at) VALUES (?, ?, ?, ?, ?, ?)",
            [
              cid,
              m.role,
              serializeMessage(m),
              (a.provider as string) ?? null,
              (a.model as string) ?? null,
              t,
            ],
          );
          return db.lastId();
        });
        const first = msgs.find((m) => m.role === "user");
        if (first)
          db.run(
            "UPDATE ai_conversations SET title = ? WHERE id = ? AND title = ''",
            [[...first.content].slice(0, 40).join(""), cid],
          );
        db.run("UPDATE ai_conversations SET updated_at = ? WHERE id = ?", [
          t,
          cid,
        ]);
        return out;
      });
    }

    // YouTube
    case "yt_search":
      return Yt.create(db).search(
        str(a.query),
        (a.options as SearchOptions) ?? {},
      );
    case "yt_videos": {
      const list = ids(a.ids);
      if (list.length > 200)
        throw new AppError("validation", "一度に取得できるのは 200 件までです");
      return Yt.create(db).ensureVideos(list);
    }
    case "yt_chart":
      return Yt.create(db).chart(
        a.categoryId as string | undefined,
        num(a.max, 24),
      );
    case "yt_playlist": {
      const yt = Yt.create(db);
      const id = str(a.id);
      const info = a.pageToken ? null : await yt.playlistInfo(id);
      const page = await yt.playlistPage(id, a.pageToken as string | null);
      return { info, ...page };
    }
    case "yt_quota":
      return { usedToday: quotaUsedToday(db), dailyLimit: DAILY_QUOTA };
    case "yt_resolve": {
      const p = parseInput(str(a.input));
      if (p.kind === "search") return { kind: "search", query: p.query };
      const yt = Yt.create(db);
      if (p.kind === "video") {
        const video = (await yt.videos([p.id]))[0];
        if (!video)
          throw new AppError(
            "api",
            "動画が見つかりません（削除・非公開の可能性があります）",
          );
        return { kind: "video", video, playlistId: p.playlist };
      }
      if (p.kind === "playlist")
        return { kind: "playlist", info: await yt.playlistInfo(p.id) };
      const channel = await resolveChannel(yt, p);
      if (!channel) throw new AppError("api", "チャンネルが見つかりません");
      return {
        kind: "channel",
        channel,
        registered: lib.isRegistered(db, channel.id),
      };
    }
    case "yt_channel_info": {
      const c = (await Yt.create(db).channels([str(a.id)]))[0];
      if (!c) throw new AppError("api", "チャンネルが見つかりません");
      return c;
    }

    // チャンネル
    case "channel_add": {
      const yt = Yt.create(db);
      const p = parseInput(str(a.input));
      let info: ChannelInfo | null;
      if (p.kind === "video") {
        const v = (await yt.videos([p.id]))[0];
        if (!v) throw new AppError("api", "動画が見つかりません");
        info = (await yt.channels([v.channelId]))[0] ?? null;
      } else if (
        p.kind === "channel" ||
        p.kind === "handle" ||
        p.kind === "custom"
      ) {
        info = await resolveChannel(yt, p);
      } else
        throw new AppError(
          "validation",
          "チャンネルの URL・ID・@ハンドルを入力してください",
        );
      if (!info) throw new AppError("api", "チャンネルが見つかりません");
      lib.channelAdd(db, info);
      const count = await fetchChannelVideos(yt, info.uploadsPlaylistId);
      lib.markChecked(db, info.id);
      return { channel: info, videoCount: count };
    }
    case "channel_refresh": {
      const due = lib.dueForCheck(
        db,
        loadSettings(db).fetchIntervalMin,
        !!a.force,
      );
      if (!due.length) return { checked: 0, newVideos: 0, failed: 0 };
      const yt = Yt.create(db);
      let newVideos = 0;
      let failed = 0;
      for (const [id, uploads] of due) {
        const u = uploads ?? `UU${id.replace(/^UC/, "")}`;
        const before = Number(
          db.value("SELECT COUNT(*) FROM videos WHERE channel_id = ?", [id]),
        );
        try {
          await yt.playlistPage(u, null);
          newVideos += Math.max(
            0,
            Number(
              db.value("SELECT COUNT(*) FROM videos WHERE channel_id = ?", [
                id,
              ]),
            ) - before,
          );
          lib.markChecked(db, id);
        } catch (e) {
          if (e instanceof AppError && e.message.includes("上限")) throw e;
          failed++;
        }
      }
      return { checked: due.length, newVideos, failed };
    }
    case "channel_fetch_more": {
      const id = str(a.id);
      if (!lib.isRegistered(db, id))
        throw new AppError("not_found", "チャンネル が見つかりません");
      const uploads =
        db.value<string>(
          "SELECT uploads_playlist_id FROM channels WHERE id = ?",
          [id],
        ) ?? `UU${id.replace(/^UC/, "")}`;
      return Yt.create(db).playlistPage(uploads, a.pageToken as string | null);
    }
    case "channel_list":
      return lib.channelList(db);
    case "channel_update":
      lib.channelUpdate(
        db,
        str(a.id),
        (a.patch as Parameters<typeof lib.channelUpdate>[2]) ?? {},
      );
      return null;
    case "channel_remove":
      db.run("DELETE FROM channels WHERE id = ?", [str(a.id)]);
      return null;
    case "channel_videos":
      return lib.queryVideos(
        db,
        "WHERE v.channel_id = ? ORDER BY v.published_at DESC LIMIT ? OFFSET ?",
        [
          str(a.id),
          Math.min(Math.max(num(a.limit, 60), 1), 200),
          Math.max(num(a.offset, 0), 0),
        ],
      );
    case "category_list":
      return lib.categories(db);
    case "category_create":
      return lib.categoryCreate(db, str(a.name), (a.color as string) ?? null);
    case "category_rename":
      lib.categoryRename(db, num(a.id, -1), str(a.name));
      return null;
    case "category_delete":
      db.run("DELETE FROM categories WHERE id = ?", [num(a.id, -1)]);
      return null;

    // 視聴状態・履歴
    case "watch_progress": {
      const videoId = str(a.videoId);
      const position = num(a.position, 0);
      const duration = num(a.duration, 0);
      const r = lib.saveProgress(
        db,
        videoId,
        position,
        duration,
        loadSettings(db).watchedThreshold / 100,
      );
      let historyId = (a.historyId as number | null) ?? null;
      if (historyId != null) lib.updateListened(db, historyId, position);
      else if (position >= lib.MIN_PROGRESS_SEC || duration <= 0) {
        const src = ["manual", "radio", "ai", "queue"].includes(str(a.source))
          ? str(a.source)
          : "manual";
        historyId = lib.recordPlay(db, videoId, src);
      }
      return { ...r, historyId };
    }
    case "watch_ended":
      lib.markEnded(db, str(a.videoId));
      return null;
    case "watch_set_status":
      return lib.setStatus(db, ids(a.ids), str(a.status));
    case "watch_list":
      return lib.watchList(db, (a.filter as WatchFilter) ?? {});
    case "watch_counts":
      return lib.watchCounts(db, (a.filter as WatchFilter) ?? {});
    case "history_list":
      return lib.history(db, num(a.limit, 100), num(a.offset, 0));
    case "history_clear":
      db.run("DELETE FROM play_history");
      return null;
    case "history_remove_entry":
      db.run("DELETE FROM play_history WHERE id = ?", [num(a.id, -1)]);
      return null;
    case "history_forget_video":
      return lib.forgetVideo(db, str(a.videoId));
    case "home_feed":
      return lib.home(db);
    case "videos_get":
      return lib.videosByIds(db, ids(a.ids));

    // ライブラリ
    case "favorite_set":
      lib.setFavorite(db, str(a.videoId), !!a.on);
      return null;
    case "favorites_list":
      return lib.queryVideos(
        db,
        "WHERE f.video_id IS NOT NULL ORDER BY f.added_at DESC",
      );
    case "playlist_list":
      return lib.playlistList(db);
    case "playlist_items":
      return lib.playlistItems(db, num(a.id, -1));
    case "playlist_create": {
      const id = lib.playlistCreate(db, str(a.name), null, "");
      lib.playlistAddVideos(db, id, ids(a.videoIds));
      return id;
    }
    case "playlist_add_videos":
      return lib.playlistAddVideos(db, num(a.id, -1), ids(a.videoIds));
    case "watch_later_add":
      return lib.playlistAddVideos(
        db,
        lib.ensureWatchLater(db),
        ids(a.videoIds),
      );
    case "playlist_remove_video":
      db.run(
        "DELETE FROM playlist_items WHERE playlist_id = ? AND video_id = ?",
        [num(a.id, -1), str(a.videoId)],
      );
      return null;
    case "playlist_delete":
      db.run("DELETE FROM playlists WHERE id = ? AND system_key IS NULL", [
        num(a.id, -1),
      ]);
      return null;
    case "playlist_import": {
      const yt = Yt.create(db);
      const yid = str(a.youtubeId);
      const info = await yt.playlistInfo(yid);
      const all: string[] = [];
      let token: string | null = null;
      for (let i = 0; i < 10; i++) {
        const page: { videos: Video[]; nextPageToken: string | null } =
          await yt.playlistPage(yid, token);
        all.push(...page.videos.map((v) => v.id));
        if (!page.nextPageToken) break;
        token = page.nextPageToken;
      }
      const id = lib.playlistCreate(db, info.title, yid, info.description);
      lib.playlistAddVideos(db, id, all);
      return id;
    }

    // キュー
    case "queue_get":
      return lib.queueGet(db);
    case "queue_add": {
      const list = ids(a.videoIds);
      const have = new Set(lib.videosByIds(db, list).map((v) => v.id));
      const missing = list.filter((id) => !have.has(id));
      if (missing.length) await Yt.create(db).videos(missing);
      const found = lib.videosByIds(db, list).map((v) => v.id);
      if (!found.length)
        throw new AppError("api", "追加できる動画が見つかりませんでした");
      return lib.queueAdd(
        db,
        found,
        str(a.mode) || "end",
        str(a.addedBy) || "user",
      );
    }
    case "queue_remove":
      return lib.queueRemove(db, num(a.itemId, -1));
    case "queue_move":
      return lib.queueMove(db, num(a.itemId, -1), num(a.toIndex, 0));
    case "queue_set_current":
      return lib.queueSetCurrent(db, (a.itemId as number | null) ?? null);
    case "queue_set_mode":
      return lib.queueSetMode(
        db,
        a.shuffle as boolean | undefined,
        a.repeat as string | undefined,
      );
    case "queue_clear":
      return lib.queueClear(db, str(a.mode));

    // ラジオ局
    case "station_list":
      return lib.stationList(db);
    case "station_save":
      return lib.stationSave(
        db,
        (a.id as number | null) ?? null,
        str(a.name),
        a.config as StationConfig,
      );
    case "station_touch":
      db.run("UPDATE radio_stations SET last_played_at = ? WHERE id = ?", [
        now(),
        num(a.id, -1),
      ]);
      return null;
    case "station_delete":
      db.run("DELETE FROM radio_stations WHERE id = ?", [num(a.id, -1)]);
      return null;
    case "radio_local_candidates": {
      const c = a.config as StationConfig;
      lib.validateStation(c);
      return lib.localCandidates(db, c, ids(a.excludeIds), num(a.limit, 20));
    }

    // 同期（まとめ方は src/features/sync で決める）
    case "sync_query":
      return db.all(str(a.sql), (a.params as SqlValue[]) ?? []);
    case "sync_execute": {
      const list =
        (a.statements as { sql: string; params: SqlValue[] }[]) ?? [];
      return db.tx(() =>
        list.reduce((n, st) => n + db.run(st.sql, st.params ?? []), 0),
      );
    }

    default:
      throw new AppError("internal", `Web 版では未対応の操作です: ${cmd}`);
  }
}

async function resolveChannel(
  yt: Yt,
  p: ReturnType<typeof parseInput>,
): Promise<ChannelInfo | null> {
  if (p.kind === "channel") return (await yt.channels([p.id]))[0] ?? null;
  if (p.kind === "handle") return yt.channelByHandle(p.handle);
  if (p.kind === "custom") {
    const r = await yt.search(p.name, { kind: "channel", maxResults: 1 });
    if (!r.channels[0])
      throw new AppError(
        "api",
        `「${p.name}」というチャンネルが見つかりません`,
      );
    return r.channels[0];
  }
  return null;
}

export { flushNow };
