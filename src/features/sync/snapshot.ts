/**
 * 端末間の同期データ（スナップショット）の書き出し・まとめ・書き込み。
 * デスクトップ版・Web 版で共通。データベースへは ipc.syncQuery / ipc.syncExecute だけで触る。
 *
 * まとめ方:
 * - 同じものは「新しく変えた方」を残す（updated_at などで比べる）
 * - 消したものは sync_tombstones（消した日時）で伝え、それより古い記録は消す
 * - 再生履歴・会話のメッセージは両方を合わせる
 */
import { ipc } from "@/lib/ipc";
import type { AppSettings } from "@/types/settings";

type Row = Record<string, unknown>;
export interface SyncStatement {
  sql: string;
  params?: unknown[];
}

export const SNAPSHOT_VERSION = 1;
/** これより古い「消した記録」は捨てる */
const TOMBSTONE_KEEP_DAYS = 120;
/** 端末ごとに違ってよい設定（同期しない） */
const DEVICE_SETTINGS: (keyof AppSettings)[] = [
  "aiProvider",
  "aiModels",
  "ollamaUrl",
  "lmstudioUrl",
  "customBaseUrl",
  "volume",
  "videoSize",
];

export interface Snapshot {
  version: number;
  exportedAt: string;
  channels: Row[];
  categories: Row[];
  videos: Row[];
  watch: Row[];
  history: Row[];
  favorites: Row[];
  playlists: Row[];
  stations: Row[];
  memories: Row[];
  conversations: Row[];
  settings: { value: Partial<AppSettings>; updatedAt: string } | null;
  tombstones: { kind: string; key: string; deletedAt: string }[];
}

const q = (sql: string, params: unknown[] = []) => ipc.syncQuery(sql, params);
const time = (v: unknown) => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return isNaN(t) ? 0 : t;
};
const latest = (...v: unknown[]) =>
  v.reduce<unknown>((a, b) => (time(b) > time(a) ? b : a), null);
/** 項目の順番に関係なく比べる（デスクトップ版は項目名の順で返すため） */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Row)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((v as Row)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

// ── 書き出し ──────────────────────────────────────────

export async function exportLocal(): Promise<Snapshot> {
  const channels = await q(
    `SELECT c.id, c.title, c.handle, c.thumbnail_url, c.url, c.uploads_playlist_id, c.description, c.note, c.added_at,
            c.exclude_from_radio, c.updated_at,
            (SELECT json_group_array(g.name) FROM (SELECT cat.name FROM channel_categories cc JOIN categories cat ON cat.id = cc.category_id
               WHERE cc.channel_id = c.id ORDER BY cat.name) g) AS categories
       FROM channels c ORDER BY c.id`,
  );
  for (const c of channels)
    c.categories = JSON.parse(String(c.categories ?? "[]")) as string[];

  const playlists = await q(
    `SELECT p.uid, p.name, p.description, p.youtube_playlist_id, p.system_key, p.created_at, p.updated_at,
            (SELECT json_group_array(json_object('video_id', i.video_id, 'position', i.position, 'added_at', i.added_at))
               FROM (SELECT * FROM playlist_items WHERE playlist_id = p.id ORDER BY position) i) AS items
       FROM playlists p WHERE p.uid IS NOT NULL ORDER BY p.uid`,
  );
  for (const p of playlists)
    p.items = JSON.parse(String(p.items ?? "[]")) as Row[];

  const conversations = await q(
    `SELECT c.uid, c.title, c.created_at, c.updated_at,
            (SELECT json_group_array(json_object('uid', m.uid, 'role', m.role, 'content', m.content, 'provider', m.provider,
                                                 'model', m.model, 'created_at', m.created_at))
               FROM (SELECT * FROM ai_messages WHERE conversation_id = c.id AND uid IS NOT NULL ORDER BY id) m) AS messages
       FROM ai_conversations c WHERE c.uid IS NOT NULL ORDER BY c.uid`,
  );
  for (const c of conversations)
    c.messages = JSON.parse(String(c.messages ?? "[]")) as Row[];

  const settingsRow = (
    await q("SELECT value, updated_at FROM settings WHERE key = 'app'")
  )[0];
  let settings: Snapshot["settings"] = null;
  if (settingsRow) {
    try {
      const all = JSON.parse(String(settingsRow.value)) as Partial<AppSettings>;
      for (const k of DEVICE_SETTINGS) delete all[k];
      settings = { value: all, updatedAt: String(settingsRow.updated_at) };
    } catch {
      settings = null;
    }
  }

  return {
    version: SNAPSHOT_VERSION,
    exportedAt: new Date().toISOString(),
    channels,
    categories: await q(
      "SELECT name, color, sort_order, created_at, updated_at FROM categories ORDER BY name",
    ),
    // 履歴・お気に入り・プレイリスト・視聴状態から参照される動画だけ（登録チャンネルの動画は各端末で取得する）
    videos: await q(
      `SELECT id, channel_id, channel_title, title, thumbnail_url, duration_sec, published_at, live_status, is_short, view_count,
              fetched_at, details_at
         FROM videos WHERE id IN (SELECT video_id FROM watch_status UNION SELECT video_id FROM play_history
                                  UNION SELECT video_id FROM favorites UNION SELECT video_id FROM playlist_items)
        ORDER BY id`,
    ),
    watch: await q(
      "SELECT video_id, status, position_sec, duration_sec, progress, last_played_at, watched_at, updated_at FROM watch_status ORDER BY video_id",
    ),
    history: await q(
      "SELECT video_id, played_at, listened_sec, source FROM play_history ORDER BY played_at",
    ),
    favorites: await q(
      "SELECT video_id, added_at FROM favorites ORDER BY video_id",
    ),
    playlists,
    stations: await q(
      "SELECT uid, name, kind, config, created_at, last_played_at, updated_at FROM radio_stations WHERE uid IS NOT NULL ORDER BY uid",
    ),
    memories: await q(
      "SELECT content, created_at FROM ai_memories ORDER BY content",
    ),
    conversations,
    settings,
    tombstones: (
      await q("SELECT kind, key, deleted_at FROM sync_tombstones")
    ).map((t) => ({
      kind: String(t.kind),
      key: String(t.key),
      deletedAt: String(t.deleted_at),
    })),
  };
}

// ── まとめる ──────────────────────────────────────────

type Tombs = Map<string, string>;
const tk = (kind: string, key: string) => `${kind}\u0000${key}`;
const deadAfter = (tombs: Tombs, kind: string, key: string, ts: unknown) => {
  const d = tombs.get(tk(kind, key));
  return d != null && time(d) >= time(ts);
};

function mergeBy(
  a: Row[],
  b: Row[],
  key: (r: Row) => string,
  ts: (r: Row) => unknown,
  combine?: (winner: Row, other: Row) => Row,
): Map<string, Row> {
  const out = new Map<string, Row>();
  for (const r of a) out.set(key(r), r);
  for (const r of b) {
    const k = key(r);
    const cur = out.get(k);
    if (!cur) out.set(k, r);
    else {
      const [win, lose] = time(ts(r)) > time(ts(cur)) ? [r, cur] : [cur, r];
      out.set(k, combine ? combine(win, lose) : win);
    }
  }
  return out;
}

function alive(
  m: Map<string, Row>,
  tombs: Tombs,
  kind: string,
  ts: (r: Row) => unknown,
): Row[] {
  return [...m.entries()]
    .filter(([k, r]) => !deadAfter(tombs, kind, k, ts(r)))
    .map(([, r]) => r);
}

export function merge(local: Snapshot, remote: Snapshot | null): Snapshot {
  if (!remote) return local;
  const tombs: Tombs = new Map();
  const cutoff = Date.now() - TOMBSTONE_KEEP_DAYS * 86400_000;
  for (const t of [...local.tombstones, ...remote.tombstones]) {
    if (time(t.deletedAt) < cutoff) continue;
    const k = tk(t.kind, t.key);
    const cur = tombs.get(k);
    if (!cur || time(t.deletedAt) > time(cur)) tombs.set(k, t.deletedAt);
  }

  const channels = alive(
    mergeBy(
      local.channels,
      remote.channels,
      (r) => String(r.id),
      (r) => r.updated_at,
    ),
    tombs,
    "channel",
    (r) => r.updated_at,
  );
  const categories = alive(
    mergeBy(
      local.categories,
      remote.categories,
      (r) => String(r.name),
      (r) => r.updated_at,
    ),
    tombs,
    "category",
    (r) => r.updated_at,
  );
  const watch = alive(
    mergeBy(
      local.watch,
      remote.watch,
      (r) => String(r.video_id),
      (r) => r.updated_at,
    ),
    tombs,
    "watch",
    (r) => r.updated_at,
  );
  const history = alive(
    mergeBy(
      local.history,
      remote.history,
      (r) => `${String(r.video_id)}|${String(r.played_at)}`,
      (r) => r.played_at,
      (w, o) => ({
        ...w,
        listened_sec: Math.max(
          Number(w.listened_sec) || 0,
          Number(o.listened_sec) || 0,
        ),
      }),
    ),
    tombs,
    "history",
    (r) => r.played_at,
  );
  const favorites = alive(
    mergeBy(
      local.favorites,
      remote.favorites,
      (r) => String(r.video_id),
      (r) => r.added_at,
    ),
    tombs,
    "favorite",
    (r) => r.added_at,
  );
  const memories = alive(
    mergeBy(
      local.memories,
      remote.memories,
      (r) => String(r.content),
      (r) => r.created_at,
    ),
    tombs,
    "memory",
    (r) => r.created_at,
  );
  const stations = alive(
    mergeBy(
      local.stations,
      remote.stations,
      (r) => String(r.uid),
      (r) => r.updated_at ?? r.created_at,
      (w, o) => ({
        ...w,
        last_played_at: latest(w.last_played_at, o.last_played_at),
      }),
    ),
    tombs,
    "station",
    (r) => r.updated_at ?? r.created_at,
  );

  // プレイリストは中身を合わせる（消した曲は除く）
  const playlists = alive(
    mergeBy(
      local.playlists,
      remote.playlists,
      (r) => String(r.uid),
      (r) => r.updated_at,
      (w, o) => {
        const items = new Map<string, Row>();
        for (const it of [...(w.items as Row[]), ...(o.items as Row[])]) {
          const vid = String(it.video_id);
          if (!items.has(vid)) items.set(vid, it);
        }
        return { ...w, items: [...items.values()] };
      },
    ),
    tombs,
    "playlist",
    (r) => r.updated_at,
  ).map((p) => {
    const items = (p.items as Row[])
      .filter(
        (it) =>
          !deadAfter(
            tombs,
            "playlist_item",
            `${String(p.uid)}|${String(it.video_id)}`,
            it.added_at,
          ),
      )
      .map((it, i) => ({ ...it, position: i }));
    return { ...p, items };
  });

  // 会話はメッセージを合わせる
  const conversations = alive(
    mergeBy(
      local.conversations,
      remote.conversations,
      (r) => String(r.uid),
      (r) => r.updated_at,
      (w, o) => {
        const msgs = new Map<string, Row>();
        for (const m of [...(w.messages as Row[]), ...(o.messages as Row[])])
          if (!msgs.has(String(m.uid))) msgs.set(String(m.uid), m);
        const list = [...msgs.values()].sort(
          (x, y) => time(x.created_at) - time(y.created_at),
        );
        return { ...w, messages: list };
      },
    ),
    tombs,
    "conversation",
    (r) => r.updated_at,
  ).map((c) => ({
    ...c,
    messages: (c.messages as Row[]).filter(
      (m) => !deadAfter(tombs, "message", String(m.uid), m.created_at),
    ),
  }));

  const settings =
    local.settings && remote.settings
      ? time(remote.settings.updatedAt) > time(local.settings.updatedAt)
        ? remote.settings
        : local.settings
      : (local.settings ?? remote.settings);

  // 使われている動画だけ残す
  const used = new Set<string>();
  for (const r of [...watch, ...history, ...favorites])
    used.add(String(r.video_id));
  for (const p of playlists)
    for (const it of p.items as Row[]) used.add(String(it.video_id));
  const videos = [
    ...mergeBy(
      local.videos,
      remote.videos,
      (r) => String(r.id),
      (r) => r.fetched_at,
    ).values(),
  ].filter((v) => used.has(String(v.id)));

  return {
    version: SNAPSHOT_VERSION,
    exportedAt: new Date().toISOString(),
    channels,
    categories,
    videos,
    watch,
    history,
    favorites,
    playlists,
    stations,
    memories,
    conversations,
    settings,
    tombstones: [...tombs.entries()].map(([k, deletedAt]) => {
      const [kind, key] = k.split("\u0000") as [string, string];
      return { kind, key, deletedAt };
    }),
  };
}

// ── 書き込む（まとめた結果と今の端末の差分だけ） ────────

export interface ApplyStats {
  changed: number;
  removed: number;
}

function diff(local: Row[], merged: Row[], key: (r: Row) => string) {
  const l = new Map(local.map((r) => [key(r), r]));
  const m = new Map(merged.map((r) => [key(r), r]));
  const upserts = merged.filter((r) => !same(l.get(key(r)), r));
  const removed = [...l.keys()].filter((k) => !m.has(k));
  return { upserts, removed, local: l };
}

export async function applyMerged(
  local: Snapshot,
  merged: Snapshot,
): Promise<ApplyStats> {
  const st: SyncStatement[] = [];
  let changed = 0;
  let removed = 0;
  const v = (r: Row, k: string) => (r[k] === undefined ? null : r[k]);

  // 動画（ほかの表から参照されるので最初に）
  const videos = diff(local.videos, merged.videos, (r) => String(r.id));
  for (const r of videos.upserts) {
    st.push({
      sql: `INSERT INTO videos (id, channel_id, channel_title, title, thumbnail_url, duration_sec, published_at, live_status, is_short,
                                view_count, fetched_at, details_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET channel_id = excluded.channel_id, channel_title = excluded.channel_title, title = excluded.title,
              thumbnail_url = COALESCE(excluded.thumbnail_url, videos.thumbnail_url),
              duration_sec = COALESCE(excluded.duration_sec, videos.duration_sec), published_at = COALESCE(excluded.published_at, videos.published_at),
              live_status = excluded.live_status, is_short = excluded.is_short, view_count = COALESCE(excluded.view_count, videos.view_count),
              fetched_at = MAX(excluded.fetched_at, videos.fetched_at), details_at = COALESCE(excluded.details_at, videos.details_at)`,
      params: [
        "id",
        "channel_id",
        "channel_title",
        "title",
        "thumbnail_url",
        "duration_sec",
        "published_at",
        "live_status",
        "is_short",
        "view_count",
        "fetched_at",
        "details_at",
      ].map((k) => v(r, k)),
    });
  }

  // カテゴリー
  const cats = diff(local.categories, merged.categories, (r) => String(r.name));
  for (const r of cats.upserts) {
    st.push({
      sql: `INSERT INTO categories (name, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(name) DO UPDATE SET color = excluded.color, sort_order = excluded.sort_order, updated_at = excluded.updated_at`,
      params: [
        v(r, "name"),
        v(r, "color"),
        v(r, "sort_order"),
        v(r, "created_at"),
        v(r, "updated_at"),
      ],
    });
  }
  for (const k of cats.removed)
    st.push({ sql: "DELETE FROM categories WHERE name = ?", params: [k] });

  // チャンネル（カテゴリーの付け替え → 本体の順。付け替えで updated_at が進むので最後に戻す）
  const chans = diff(local.channels, merged.channels, (r) => String(r.id));
  for (const r of chans.upserts) {
    const cols = [
      "id",
      "title",
      "handle",
      "thumbnail_url",
      "url",
      "uploads_playlist_id",
      "description",
      "note",
      "added_at",
      "exclude_from_radio",
      "updated_at",
    ];
    st.push({
      sql: `INSERT INTO channels (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
            ON CONFLICT(id) DO UPDATE SET title = excluded.title, handle = excluded.handle, thumbnail_url = excluded.thumbnail_url,
              url = excluded.url, uploads_playlist_id = COALESCE(excluded.uploads_playlist_id, channels.uploads_playlist_id),
              description = excluded.description, note = excluded.note, exclude_from_radio = excluded.exclude_from_radio`,
      params: cols.map((k) => v(r, k)),
    });
    const prev = chans.local.get(String(r.id));
    if (!prev || !same(prev.categories, r.categories)) {
      st.push({
        sql: "DELETE FROM channel_categories WHERE channel_id = ?",
        params: [r.id],
      });
      for (const name of r.categories as string[]) {
        st.push({
          sql: "INSERT OR IGNORE INTO channel_categories (channel_id, category_id) SELECT ?, id FROM categories WHERE name = ?",
          params: [r.id, name],
        });
      }
    }
    st.push({
      sql: "UPDATE channels SET updated_at = ? WHERE id = ?",
      params: [v(r, "updated_at"), r.id],
    });
  }
  for (const k of chans.removed)
    st.push({ sql: "DELETE FROM channels WHERE id = ?", params: [k] });

  // 視聴状態
  const watch = diff(local.watch, merged.watch, (r) => String(r.video_id));
  for (const r of watch.upserts) {
    const cols = [
      "video_id",
      "status",
      "position_sec",
      "duration_sec",
      "progress",
      "last_played_at",
      "watched_at",
      "updated_at",
    ];
    st.push({
      sql: `INSERT INTO watch_status (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
            ON CONFLICT(video_id) DO UPDATE SET ${cols
              .slice(1)
              .map((c) => `${c} = excluded.${c}`)
              .join(", ")}`,
      params: cols.map((k) => v(r, k)),
    });
  }
  for (const k of watch.removed)
    st.push({
      sql: "DELETE FROM watch_status WHERE video_id = ?",
      params: [k],
    });

  // 再生履歴
  const hist = diff(
    local.history,
    merged.history,
    (r) => `${String(r.video_id)}|${String(r.played_at)}`,
  );
  for (const r of hist.upserts) {
    st.push({
      sql: `INSERT INTO play_history (video_id, played_at, listened_sec, source) VALUES (?, ?, ?, ?)
            ON CONFLICT(video_id, played_at) DO UPDATE SET listened_sec = MAX(play_history.listened_sec, excluded.listened_sec)`,
      params: [
        v(r, "video_id"),
        v(r, "played_at"),
        v(r, "listened_sec"),
        v(r, "source"),
      ],
    });
  }
  for (const k of hist.removed) {
    const i = k.indexOf("|");
    st.push({
      sql: "DELETE FROM play_history WHERE video_id = ? AND played_at = ?",
      params: [k.slice(0, i), k.slice(i + 1)],
    });
  }

  // お気に入り
  const fav = diff(local.favorites, merged.favorites, (r) =>
    String(r.video_id),
  );
  for (const r of fav.upserts) {
    st.push({
      sql: "INSERT INTO favorites (video_id, added_at) VALUES (?, ?) ON CONFLICT(video_id) DO UPDATE SET added_at = excluded.added_at",
      params: [v(r, "video_id"), v(r, "added_at")],
    });
  }
  for (const k of fav.removed)
    st.push({ sql: "DELETE FROM favorites WHERE video_id = ?", params: [k] });

  // プレイリスト
  const pls = diff(local.playlists, merged.playlists, (r) => String(r.uid));
  for (const r of pls.upserts) {
    // 「後で聴く」は uid が全端末で "watch_later" なので、下の ON CONFLICT で 1 つにまとまる
    const prev = pls.local.get(String(r.uid));
    st.push({
      sql: `INSERT INTO playlists (uid, name, description, youtube_playlist_id, system_key, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(uid) DO UPDATE SET name = excluded.name, description = excluded.description,
              youtube_playlist_id = excluded.youtube_playlist_id, updated_at = excluded.updated_at`,
      params: [
        v(r, "uid"),
        v(r, "name"),
        v(r, "description"),
        v(r, "youtube_playlist_id"),
        v(r, "system_key"),
        v(r, "created_at"),
        v(r, "updated_at"),
      ],
    });
    const want = new Map(
      (r.items as Row[]).map((it) => [String(it.video_id), it]),
    );
    const have = new Map(
      ((prev?.items as Row[] | undefined) ?? []).map((it) => [
        String(it.video_id),
        it,
      ]),
    );
    for (const vid of have.keys()) {
      if (!want.has(vid)) {
        st.push({
          sql: "DELETE FROM playlist_items WHERE playlist_id = (SELECT id FROM playlists WHERE uid = ?) AND video_id = ?",
          params: [r.uid, vid],
        });
      }
    }
    for (const it of want.values()) {
      st.push({
        sql: `INSERT INTO playlist_items (playlist_id, video_id, position, added_at) SELECT id, ?, ?, ? FROM playlists WHERE uid = ?
              ON CONFLICT(playlist_id, video_id) DO UPDATE SET position = excluded.position`,
        params: [
          v(it, "video_id"),
          v(it, "position"),
          v(it, "added_at"),
          r.uid,
        ],
      });
    }
  }
  for (const k of pls.removed)
    st.push({
      sql: "DELETE FROM playlists WHERE uid = ? AND system_key IS NULL",
      params: [k],
    });

  // ラジオ局
  const sta = diff(local.stations, merged.stations, (r) => String(r.uid));
  for (const r of sta.upserts) {
    st.push({
      sql: `INSERT INTO radio_stations (uid, name, kind, config, created_at, last_played_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(uid) DO UPDATE SET name = excluded.name, kind = excluded.kind, config = excluded.config,
              last_played_at = excluded.last_played_at, updated_at = excluded.updated_at`,
      params: [
        v(r, "uid"),
        v(r, "name"),
        v(r, "kind"),
        v(r, "config"),
        v(r, "created_at"),
        v(r, "last_played_at"),
        v(r, "updated_at"),
      ],
    });
  }
  for (const k of sta.removed)
    st.push({ sql: "DELETE FROM radio_stations WHERE uid = ?", params: [k] });

  // 覚えた好み
  const mem = diff(local.memories, merged.memories, (r) => String(r.content));
  for (const r of mem.upserts) {
    st.push({
      sql: "INSERT OR IGNORE INTO ai_memories (content, created_at) VALUES (?, ?)",
      params: [v(r, "content"), v(r, "created_at")],
    });
  }
  for (const k of mem.removed)
    st.push({ sql: "DELETE FROM ai_memories WHERE content = ?", params: [k] });

  // 会話
  const conv = diff(local.conversations, merged.conversations, (r) =>
    String(r.uid),
  );
  for (const r of conv.upserts) {
    st.push({
      sql: `INSERT INTO ai_conversations (uid, title, created_at, updated_at) VALUES (?, ?, ?, ?)
            ON CONFLICT(uid) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`,
      params: [
        v(r, "uid"),
        v(r, "title"),
        v(r, "created_at"),
        v(r, "updated_at"),
      ],
    });
    const prev = conv.local.get(String(r.uid));
    const want = new Set((r.messages as Row[]).map((m) => String(m.uid)));
    const have = new Set(
      ((prev?.messages as Row[] | undefined) ?? []).map((m) => String(m.uid)),
    );
    for (const uid of have)
      if (!want.has(uid))
        st.push({
          sql: "DELETE FROM ai_messages WHERE uid = ?",
          params: [uid],
        });
    for (const m of r.messages as Row[]) {
      if (have.has(String(m.uid))) continue;
      st.push({
        sql: `INSERT OR IGNORE INTO ai_messages (uid, conversation_id, role, content, provider, model, created_at)
              SELECT ?, id, ?, ?, ?, ?, ? FROM ai_conversations WHERE uid = ?`,
        params: [
          v(m, "uid"),
          v(m, "role"),
          v(m, "content"),
          v(m, "provider"),
          v(m, "model"),
          v(m, "created_at"),
          r.uid,
        ],
      });
    }
  }
  for (const k of conv.removed)
    st.push({ sql: "DELETE FROM ai_conversations WHERE uid = ?", params: [k] });

  // 設定（端末ごとの項目は今のまま）
  if (merged.settings && !same(merged.settings, local.settings)) {
    const row = (await q("SELECT value FROM settings WHERE key = 'app'"))[0];
    let cur: Partial<AppSettings> = {};
    try {
      cur = row ? (JSON.parse(String(row.value)) as Partial<AppSettings>) : {};
    } catch {
      cur = {};
    }
    const keep = Object.fromEntries(
      DEVICE_SETTINGS.filter((k) => k in cur).map((k) => [k, cur[k]]),
    );
    st.push({
      sql: `INSERT INTO settings (key, value, updated_at) VALUES ('app', ?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      params: [
        JSON.stringify({ ...cur, ...merged.settings.value, ...keep }),
        merged.settings.updatedAt,
      ],
    });
  }

  // 消した記録をまとめた内容にそろえる（上の削除で付いた「今」の日時を上書きする）
  st.push({ sql: "DELETE FROM sync_tombstones WHERE 1 = 1" });
  for (const t of merged.tombstones) {
    st.push({
      sql: "INSERT OR REPLACE INTO sync_tombstones (kind, key, deleted_at) VALUES (?, ?, ?)",
      params: [t.kind, t.key, t.deletedAt],
    });
  }

  for (const d of [
    videos,
    cats,
    chans,
    watch,
    hist,
    fav,
    pls,
    sta,
    mem,
    conv,
  ]) {
    changed += d.upserts.length;
    removed += d.removed.length;
  }
  await ipc.syncExecute(st);
  return { changed, removed };
}
