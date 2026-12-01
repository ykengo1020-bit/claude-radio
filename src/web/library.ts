/**
 * src-tauri/src/library の TypeScript 版（Web 版用）。SQL はデスクトップ版とそろえている。
 */
import type { SqlValue } from "sql.js";

import { AppError } from "@/lib/errors";
import type { Memory, TasteProfile, ChannelStat } from "@/types/ai";
import type {
  Category,
  Channel,
  ChannelInfo,
  HistoryEntry,
  HomeFeed,
  Playlist,
  QueueView,
  Station,
  StationConfig,
  Video,
  WatchCounts,
  WatchFilter,
} from "@/types/youtube";
import { now, ph, type Row, type Sql } from "./db";

export const MIN_PROGRESS_SEC = 10;

const VIDEO_SELECT = `SELECT v.id, v.channel_id, v.channel_title, v.title, v.thumbnail_url, v.duration_sec,
        v.published_at, v.live_status, v.is_short, v.view_count,
        COALESCE(w.status, 'unwatched') AS w_status, COALESCE(w.position_sec, 0) AS w_pos, COALESCE(w.progress, 0) AS w_prog,
        w.last_played_at AS w_last, (f.video_id IS NOT NULL) AS fav
   FROM videos v
   LEFT JOIN watch_status w ON w.video_id = v.id
   LEFT JOIN favorites f ON f.video_id = v.id`;

const n = (x: SqlValue | undefined): number | null =>
  x == null ? null : Number(x);
const s = (x: SqlValue | undefined): string | null =>
  x == null ? null : String(x);

function toVideo(r: Row): Video {
  return {
    id: String(r.id),
    channelId: String(r.channel_id),
    channelTitle: String(r.channel_title ?? ""),
    title: String(r.title),
    thumbnailUrl: s(r.thumbnail_url),
    durationSec: n(r.duration_sec),
    publishedAt: s(r.published_at),
    liveStatus: String(r.live_status) as Video["liveStatus"],
    isShort: Number(r.is_short) !== 0,
    viewCount: n(r.view_count),
    watchStatus: String(r.w_status) as Video["watchStatus"],
    positionSec: Number(r.w_pos),
    progress: Number(r.w_prog),
    lastPlayedAt: s(r.w_last),
    favorite: Number(r.fav) !== 0,
  };
}

export function queryVideos(
  db: Sql,
  tail: string,
  params: SqlValue[] = [],
): Video[] {
  return db.all(`${VIDEO_SELECT} ${tail}`, params).map(toVideo);
}

export function upsertVideos(db: Sql, videos: Video[], withDetails: boolean) {
  const t = now();
  db.tx(() => {
    for (const v of videos) {
      db.run(
        `INSERT INTO videos (id, channel_id, channel_title, title, thumbnail_url, duration_sec, published_at,
                             live_status, is_short, view_count, fetched_at, details_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           channel_id    = excluded.channel_id,
           channel_title = CASE WHEN excluded.channel_title <> '' THEN excluded.channel_title ELSE videos.channel_title END,
           title         = excluded.title,
           thumbnail_url = COALESCE(excluded.thumbnail_url, videos.thumbnail_url),
           duration_sec  = CASE WHEN excluded.details_at IS NOT NULL THEN excluded.duration_sec ELSE videos.duration_sec END,
           published_at  = COALESCE(excluded.published_at, videos.published_at),
           live_status   = CASE WHEN excluded.details_at IS NOT NULL THEN excluded.live_status ELSE videos.live_status END,
           is_short      = CASE WHEN excluded.details_at IS NOT NULL THEN excluded.is_short ELSE videos.is_short END,
           view_count    = COALESCE(excluded.view_count, videos.view_count),
           fetched_at    = excluded.fetched_at,
           details_at    = COALESCE(excluded.details_at, videos.details_at)`,
        [
          v.id,
          v.channelId,
          v.channelTitle,
          v.title,
          v.thumbnailUrl,
          v.durationSec,
          v.publishedAt,
          v.liveStatus,
          v.isShort ? 1 : 0,
          v.viewCount,
          t,
          withDetails ? t : null,
        ],
      );
    }
  });
}

export function videosByIds(db: Sql, ids: string[]): Video[] {
  if (!ids.length) return [];
  const found = new Map(
    queryVideos(db, `WHERE v.id IN (${ph(ids.length)})`, ids).map((v) => [
      v.id,
      v,
    ]),
  );
  return ids.map((id) => found.get(id)).filter((v): v is Video => !!v);
}

export function idsMissingDetails(db: Sql, ids: string[]): string[] {
  if (!ids.length) return [];
  const have = new Set(
    db
      .rows(
        `SELECT id FROM videos WHERE id IN (${ph(ids.length)}) AND details_at IS NOT NULL`,
        ids,
      )
      .map((r) => String(r[0])),
  );
  return ids.filter((id) => !have.has(id));
}

// ── 視聴状態 ──────────────────────────────────────────

export function saveProgress(
  db: Sql,
  videoId: string,
  position: number,
  duration: number,
  threshold: number,
) {
  const live = db.value<string>("SELECT live_status FROM videos WHERE id = ?", [
    videoId,
  ]);
  if (live == null)
    throw new AppError("not_found", `動画 ${videoId} が見つかりません`);
  const current = db.value<string>(
    "SELECT status FROM watch_status WHERE video_id = ?",
    [videoId],
  );
  const t = now();
  if (current == null && position < MIN_PROGRESS_SEC)
    return { status: "unwatched", progress: 0 };
  if (live === "live" || live === "upcoming" || duration <= 0) {
    db.run(
      `INSERT INTO watch_status (video_id, status, last_played_at, updated_at) VALUES (?1, 'unwatched', ?2, ?2)
       ON CONFLICT(video_id) DO UPDATE SET last_played_at = ?2, updated_at = ?2`,
      [videoId, t],
    );
    return { status: current ?? "unwatched", progress: 0 };
  }
  const pos = Math.min(Math.max(position, 0), duration);
  const progress = Math.min(Math.max(pos / duration, 0), 1);
  const status =
    current === "watched" || progress >= threshold
      ? "watched"
      : pos >= MIN_PROGRESS_SEC
        ? "in_progress"
        : (current ?? "unwatched");
  db.run(
    `INSERT INTO watch_status (video_id, status, position_sec, duration_sec, progress, last_played_at, watched_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, CASE WHEN ?2 = 'watched' THEN ?6 END, ?6)
     ON CONFLICT(video_id) DO UPDATE SET
       status = ?2, position_sec = ?3, duration_sec = ?4,
       progress = MAX(?5, CASE WHEN watch_status.status = 'watched' THEN watch_status.progress ELSE 0 END),
       last_played_at = ?6,
       watched_at = CASE WHEN ?2 = 'watched' THEN COALESCE(watch_status.watched_at, ?6) ELSE watch_status.watched_at END,
       updated_at = ?6`,
    [videoId, status, pos, duration, progress, t],
  );
  return { status, progress };
}

export function markEnded(db: Sql, videoId: string) {
  db.run(
    `INSERT INTO watch_status (video_id, status, progress, last_played_at, watched_at, updated_at)
     VALUES (?1, 'watched', 1, ?2, ?2, ?2)
     ON CONFLICT(video_id) DO UPDATE SET status = 'watched', progress = 1, position_sec = 0,
       last_played_at = ?2, watched_at = COALESCE(watch_status.watched_at, ?2), updated_at = ?2`,
    [videoId, now()],
  );
}

export function setStatus(db: Sql, ids: string[], status: string): number {
  if (status !== "watched" && status !== "unwatched")
    throw new AppError("validation", "状態が正しくありません");
  const t = now();
  db.tx(() => {
    for (const id of ids) {
      if (status === "watched") {
        db.run(
          `INSERT INTO watch_status (video_id, status, progress, watched_at, updated_at) VALUES (?1, 'watched', 1, ?2, ?2)
           ON CONFLICT(video_id) DO UPDATE SET status='watched', progress=1, position_sec=0,
             watched_at=COALESCE(watch_status.watched_at, ?2), updated_at=?2`,
          [id, t],
        );
      } else {
        db.run(
          `INSERT INTO watch_status (video_id, status, updated_at) VALUES (?1, 'unwatched', ?2)
           ON CONFLICT(video_id) DO UPDATE SET status='unwatched', progress=0, position_sec=0, watched_at=NULL, updated_at=?2`,
          [id, t],
        );
      }
    }
  });
  return ids.length;
}

const TRACKED =
  "(v.channel_id IN (SELECT id FROM channels) OR w.video_id IS NOT NULL)";

function filterSql(f: WatchFilter, args: SqlValue[]): string {
  const w = [TRACKED, "v.live_status <> 'upcoming'"];
  if (f.status) {
    w.push("COALESCE(w.status, 'unwatched') = ?");
    args.push(f.status);
    if (f.status === "unwatched") w.push("v.live_status <> 'live'");
  }
  if (f.channelId) {
    w.push("v.channel_id = ?");
    args.push(f.channelId);
  }
  if (f.categoryId != null) {
    w.push(
      "v.channel_id IN (SELECT channel_id FROM channel_categories WHERE category_id = ?)",
    );
    args.push(f.categoryId);
  }
  if (f.minDuration != null) {
    w.push("v.duration_sec >= ?");
    args.push(f.minDuration);
  }
  if (f.maxDuration != null) {
    w.push("v.duration_sec <= ?");
    args.push(f.maxDuration);
  }
  if (f.publishedAfter) {
    w.push("v.published_at >= ?");
    args.push(f.publishedAfter);
  }
  return `WHERE ${w.join(" AND ")}`;
}

const clamp = (x: number, lo: number, hi: number) =>
  Math.min(Math.max(x, lo), hi);

export function watchList(db: Sql, f: WatchFilter): Video[] {
  const args: SqlValue[] = [];
  const where = filterSql(f, args);
  const order =
    f.sort === "published"
      ? "v.published_at DESC"
      : f.sort === "duration"
        ? "v.duration_sec DESC"
        : f.sort === "last_played"
          ? "w.last_played_at DESC NULLS LAST, v.published_at DESC"
          : f.status === "unwatched"
            ? "v.published_at DESC"
            : "w.last_played_at DESC NULLS LAST, v.published_at DESC";
  args.push(clamp(f.limit ?? 60, 1, 500), Math.max(f.offset ?? 0, 0));
  return queryVideos(db, `${where} ORDER BY ${order} LIMIT ? OFFSET ?`, args);
}

export function watchCounts(db: Sql, f: WatchFilter): WatchCounts {
  const out: WatchCounts = { unwatched: 0, inProgress: 0, watched: 0 };
  for (const st of ["unwatched", "in_progress", "watched"] as const) {
    const args: SqlValue[] = [];
    const where = filterSql(
      {
        ...f,
        status: st,
        sort: undefined,
        limit: undefined,
        offset: undefined,
      },
      args,
    );
    const c = Number(
      db.value(
        `SELECT COUNT(*) FROM videos v LEFT JOIN watch_status w ON w.video_id = v.id ${where}`,
        args,
      ),
    );
    if (st === "unwatched") out.unwatched = c;
    else if (st === "in_progress") out.inProgress = c;
    else out.watched = c;
  }
  return out;
}

export function recordPlay(db: Sql, videoId: string, source: string): number {
  db.run(
    "INSERT INTO play_history (video_id, played_at, listened_sec, source) VALUES (?, ?, 0, ?)",
    [videoId, now(), source],
  );
  return db.lastId();
}

export function updateListened(db: Sql, historyId: number, sec: number) {
  db.run(
    "UPDATE play_history SET listened_sec = MAX(listened_sec, ?) WHERE id = ?",
    [sec, historyId],
  );
}

export function history(
  db: Sql,
  limit: number,
  offset: number,
): HistoryEntry[] {
  return db
    .all(
      `SELECT h.id AS h_id, h.played_at AS h_at, h.listened_sec AS h_sec, h.source AS h_src, x.* FROM play_history h
       JOIN (${VIDEO_SELECT}) x ON x.id = h.video_id
       ORDER BY h.played_at DESC LIMIT ? OFFSET ?`,
      [clamp(limit, 1, 500), Math.max(offset, 0)],
    )
    .map((r) => ({
      id: Number(r.h_id),
      playedAt: String(r.h_at),
      listenedSec: Number(r.h_sec),
      source: String(r.h_src) as HistoryEntry["source"],
      video: toVideo(r),
    }));
}

export function recentVideos(db: Sql, limit: number): Video[] {
  return queryVideos(
    db,
    `WHERE v.id IN (SELECT video_id FROM play_history GROUP BY video_id ORDER BY MAX(played_at) DESC LIMIT ?)
     ORDER BY (SELECT MAX(played_at) FROM play_history h WHERE h.video_id = v.id) DESC`,
    [limit],
  );
}

export function forgetVideo(db: Sql, videoId: string): number {
  return db.tx(() => {
    const c = db.run("DELETE FROM play_history WHERE video_id = ?", [videoId]);
    db.run(
      "DELETE FROM watch_status WHERE video_id = ? AND status <> 'watched'",
      [videoId],
    );
    db.run("UPDATE watch_status SET last_played_at = NULL WHERE video_id = ?", [
      videoId,
    ]);
    return c;
  });
}

export function home(db: Sql): HomeFeed {
  return {
    continueWatching: watchList(db, { status: "in_progress", limit: 12 }),
    newFromChannels: queryVideos(
      db,
      `WHERE v.channel_id IN (SELECT id FROM channels) AND v.live_status <> 'upcoming' AND v.is_short = 0
       ORDER BY v.published_at DESC LIMIT 16`,
    ),
    unwatched: watchList(db, {
      status: "unwatched",
      sort: "published",
      limit: 16,
    }).filter((v) => !v.isShort),
    recent: recentVideos(db, 16),
    favorites: queryVideos(
      db,
      "WHERE f.video_id IS NOT NULL ORDER BY f.added_at DESC LIMIT 16",
    ),
  };
}

// ── チャンネル・カテゴリー ─────────────────────────────

export function channelUrl(id: string, handle: string | null) {
  return handle
    ? `https://www.youtube.com/@${handle.replace(/^@/, "")}`
    : `https://www.youtube.com/channel/${id}`;
}

export const isRegistered = (db: Sql, id: string) =>
  db.value("SELECT 1 FROM channels WHERE id = ?", [id]) != null;

export function channelAdd(db: Sql, c: ChannelInfo) {
  db.run(
    `INSERT INTO channels (id, title, handle, thumbnail_url, url, uploads_playlist_id, description, added_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET title=excluded.title, handle=excluded.handle,
       thumbnail_url=excluded.thumbnail_url, url=excluded.url,
       uploads_playlist_id=COALESCE(excluded.uploads_playlist_id, channels.uploads_playlist_id),
       description=excluded.description`,
    [
      c.id,
      c.title,
      c.handle,
      c.thumbnailUrl,
      channelUrl(c.id, c.handle),
      c.uploadsPlaylistId,
      c.description,
      now(),
    ],
  );
}

export function channelList(db: Sql): Channel[] {
  return db
    .all(
      `SELECT c.id, c.title, c.handle, c.thumbnail_url, c.url, c.uploads_playlist_id, c.description, c.note,
              c.added_at, c.last_checked_at, c.exclude_from_radio,
              (SELECT COUNT(*) FROM videos v WHERE v.channel_id = c.id) AS vc,
              (SELECT COUNT(*) FROM videos v LEFT JOIN watch_status w ON w.video_id = v.id
                WHERE v.channel_id = c.id AND COALESCE(w.status,'unwatched') = 'unwatched'
                  AND v.live_status NOT IN ('live','upcoming')) AS uc
         FROM channels c ORDER BY c.title COLLATE NOCASE`,
    )
    .map((r) => {
      const id = String(r.id);
      return {
        id,
        title: String(r.title),
        handle: s(r.handle),
        thumbnailUrl: s(r.thumbnail_url),
        url: String(r.url),
        uploadsPlaylistId: s(r.uploads_playlist_id),
        description: String(r.description ?? ""),
        note: String(r.note ?? ""),
        addedAt: String(r.added_at),
        lastCheckedAt: s(r.last_checked_at),
        excludeFromRadio: Number(r.exclude_from_radio) !== 0,
        categoryIds: db
          .rows(
            "SELECT category_id FROM channel_categories WHERE channel_id = ? ORDER BY category_id",
            [id],
          )
          .map((x) => Number(x[0])),
        videoCount: Number(r.vc),
        unwatchedCount: Number(r.uc),
        latestVideo:
          queryVideos(
            db,
            "WHERE v.channel_id = ? AND v.live_status <> 'upcoming' ORDER BY v.published_at DESC LIMIT 1",
            [id],
          )[0] ?? null,
      };
    });
}

export function channelUpdate(
  db: Sql,
  id: string,
  p: { note?: string; excludeFromRadio?: boolean; categoryIds?: number[] },
) {
  if (!isRegistered(db, id))
    throw new AppError("not_found", "チャンネル が見つかりません");
  if (p.note != null && [...p.note].length > 2000)
    throw new AppError("validation", "メモは 2000 文字以内にしてください");
  db.tx(() => {
    if (p.note != null)
      db.run("UPDATE channels SET note = ? WHERE id = ?", [p.note, id]);
    if (p.excludeFromRadio != null)
      db.run("UPDATE channels SET exclude_from_radio = ? WHERE id = ?", [
        p.excludeFromRadio ? 1 : 0,
        id,
      ]);
    if (p.categoryIds) {
      db.run("DELETE FROM channel_categories WHERE channel_id = ?", [id]);
      for (const c of p.categoryIds) {
        db.run(
          "INSERT OR IGNORE INTO channel_categories (channel_id, category_id) SELECT ?, id FROM categories WHERE id = ?",
          [id, c],
        );
      }
    }
  });
}

export function dueForCheck(
  db: Sql,
  intervalMin: number,
  force: boolean,
): [string, string | null][] {
  const threshold = new Date(Date.now() - intervalMin * 60_000).toISOString();
  const rows = force
    ? db.rows("SELECT id, uploads_playlist_id FROM channels")
    : db.rows(
        "SELECT id, uploads_playlist_id FROM channels WHERE last_checked_at IS NULL OR last_checked_at < ?",
        [threshold],
      );
  return rows.map((r) => [String(r[0]), s(r[1])]);
}

export function markChecked(db: Sql, id: string) {
  const latest = db.rows(
    "SELECT id, published_at FROM videos WHERE channel_id = ? ORDER BY published_at DESC LIMIT 1",
    [id],
  )[0];
  db.run(
    "UPDATE channels SET last_checked_at = ?, latest_video_id = ?, latest_video_at = ? WHERE id = ?",
    [now(), latest?.[0] ?? null, latest?.[1] ?? null, id],
  );
}

export function categories(db: Sql): Category[] {
  return db
    .all(
      `SELECT c.id, c.name, c.color, (SELECT COUNT(*) FROM channel_categories cc WHERE cc.category_id = c.id) AS cnt
         FROM categories c ORDER BY c.sort_order, c.id`,
    )
    .map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      color: s(r.color),
      channelCount: Number(r.cnt),
    }));
}

function cleanName(name: string) {
  const v = name.trim();
  if (!v || [...v].length > 30)
    throw new AppError(
      "validation",
      "カテゴリー名は 1〜30 文字で入力してください",
    );
  return v;
}

export function categoryCreate(
  db: Sql,
  name: string,
  color: string | null,
): number {
  const v = cleanName(name);
  if (db.value("SELECT 1 FROM categories WHERE name = ?", [v]) != null)
    throw new AppError("validation", `「${v}」は既にあります`);
  const order = Number(
    db.value("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM categories"),
  );
  db.run(
    "INSERT INTO categories (name, color, sort_order, created_at) VALUES (?, ?, ?, ?)",
    [v, color, order, now()],
  );
  return db.lastId();
}

export function categoryRename(db: Sql, id: number, name: string) {
  db.run("UPDATE categories SET name = ? WHERE id = ?", [cleanName(name), id]);
}

// ── お気に入り・プレイリスト ──────────────────────────

export function setFavorite(db: Sql, videoId: string, on: boolean) {
  if (on)
    db.run(
      "INSERT OR IGNORE INTO favorites (video_id, added_at) VALUES (?, ?)",
      [videoId, now()],
    );
  else db.run("DELETE FROM favorites WHERE video_id = ?", [videoId]);
}

export function ensureWatchLater(db: Sql): number {
  const id = db.value(
    "SELECT id FROM playlists WHERE system_key = 'watch_later'",
  );
  if (id != null) return Number(id);
  const t = now();
  db.run(
    "INSERT INTO playlists (name, description, system_key, created_at, updated_at) VALUES ('後で聴く', '', 'watch_later', ?, ?)",
    [t, t],
  );
  return db.lastId();
}

export function playlistList(db: Sql): Playlist[] {
  ensureWatchLater(db);
  return db
    .all(
      `SELECT p.id, p.name, p.description, p.youtube_playlist_id, p.system_key,
              (SELECT COUNT(*) FROM playlist_items i WHERE i.playlist_id = p.id) AS cnt,
              (SELECT v.thumbnail_url FROM playlist_items i JOIN videos v ON v.id = i.video_id
                WHERE i.playlist_id = p.id ORDER BY i.position LIMIT 1) AS thumb,
              p.updated_at
         FROM playlists p ORDER BY (p.system_key IS NULL), p.updated_at DESC`,
    )
    .map((r) => ({
      id: Number(r.id),
      name: String(r.name),
      description: String(r.description ?? ""),
      youtubePlaylistId: s(r.youtube_playlist_id),
      systemKey: s(r.system_key),
      itemCount: Number(r.cnt),
      thumbnailUrl: s(r.thumb),
      updatedAt: String(r.updated_at),
    }));
}

export function playlistCreate(
  db: Sql,
  name: string,
  youtubeId: string | null,
  description: string,
): number {
  const v = name.trim();
  if (!v || [...v].length > 100)
    throw new AppError(
      "validation",
      "プレイリスト名は 1〜100 文字で入力してください",
    );
  if (youtubeId) {
    const id = db.value(
      "SELECT id FROM playlists WHERE youtube_playlist_id = ?",
      [youtubeId],
    );
    if (id != null) return Number(id);
  }
  const t = now();
  db.run(
    "INSERT INTO playlists (name, description, youtube_playlist_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [v, description, youtubeId, t, t],
  );
  return db.lastId();
}

export function playlistItems(db: Sql, id: number): Video[] {
  return queryVideos(
    db,
    "JOIN playlist_items i ON i.video_id = v.id WHERE i.playlist_id = ? ORDER BY i.position",
    [id],
  );
}

export function playlistAddVideos(
  db: Sql,
  id: number,
  videoIds: string[],
): number {
  return db.tx(() => {
    let pos = Number(
      db.value(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM playlist_items WHERE playlist_id = ?",
        [id],
      ),
    );
    const t = now();
    let added = 0;
    for (const v of videoIds) {
      added += db.run(
        "INSERT OR IGNORE INTO playlist_items (playlist_id, video_id, position, added_at) VALUES (?, ?, ?, ?)",
        [id, v, pos++, t],
      );
    }
    db.run("UPDATE playlists SET updated_at = ? WHERE id = ?", [t, id]);
    return added;
  });
}

// ── キュー ────────────────────────────────────────────

const MAX_QUEUE = 1000;
interface QueueState {
  currentId: number | null;
  shuffle: boolean;
  repeat: "off" | "all" | "one";
}

function qState(db: Sql): QueueState {
  const raw = db.value<string>(
    "SELECT value FROM settings WHERE key = 'queue_state'",
  );
  let st: Partial<QueueState> = {};
  try {
    st = raw ? (JSON.parse(raw) as Partial<QueueState>) : {};
  } catch {
    /* 壊れていれば初期値 */
  }
  return {
    currentId: st.currentId ?? null,
    shuffle: !!st.shuffle,
    repeat: st.repeat === "all" || st.repeat === "one" ? st.repeat : "off",
  };
}

function qSave(db: Sql, st: QueueState) {
  db.run(
    `INSERT INTO settings (key, value, updated_at) VALUES ('queue_state', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [JSON.stringify(st), now()],
  );
}

const qOrder = (db: Sql) =>
  db
    .rows("SELECT id FROM queue_items ORDER BY position, id")
    .map((r) => Number(r[0]));
function renumber(db: Sql, ids: number[]) {
  ids.forEach((id, i) =>
    db.run("UPDATE queue_items SET position = ? WHERE id = ?", [i, id]),
  );
}

export function queueGet(db: Sql): QueueView {
  const st = qState(db);
  const rows = db.rows(
    "SELECT id, video_id, added_by, played FROM queue_items ORDER BY position, id",
  );
  const videos = new Map(
    videosByIds(db, [...new Set(rows.map((r) => String(r[1])))]).map((v) => [
      v.id,
      v,
    ]),
  );
  const items = rows.flatMap((r) => {
    const video = videos.get(String(r[1]));
    return video
      ? [
          {
            id: Number(r[0]),
            addedBy: String(r[2]) as "user",
            played: Number(r[3]) !== 0,
            video,
          },
        ]
      : [];
  });
  const currentId =
    st.currentId != null && items.some((i) => i.id === st.currentId)
      ? st.currentId
      : null;
  return { items, currentId, shuffle: st.shuffle, repeat: st.repeat };
}

export function queueAdd(
  db: Sql,
  videoIds: string[],
  mode: string,
  addedBy: string,
): QueueView {
  if (!["user", "auto", "ai"].includes(addedBy))
    throw new AppError("validation", "追加元が正しくありません");
  if (!videoIds.length) return queueGet(db);
  db.tx(() => {
    const st = qState(db);
    const order = qOrder(db);
    if (order.length + videoIds.length > MAX_QUEUE)
      throw new AppError(
        "validation",
        `キューに入れられるのは ${MAX_QUEUE} 件までです`,
      );
    let at: number;
    if (mode === "end") at = order.length;
    else if (mode === "next" || mode === "now") {
      const i = st.currentId != null ? order.indexOf(st.currentId) : -1;
      at = i >= 0 ? i + 1 : order.length;
    } else throw new AppError("validation", "追加方法が正しくありません");
    const t = now();
    const newIds = videoIds.map((v) => {
      db.run(
        "INSERT INTO queue_items (video_id, position, added_by, played, added_at) VALUES (?, 0, ?, 0, ?)",
        [v, addedBy, t],
      );
      return db.lastId();
    });
    order.splice(at, 0, ...newIds);
    renumber(db, order);
    if (mode === "now" || st.currentId == null) {
      if (mode === "now" && st.currentId != null)
        db.run(
          "UPDATE queue_items SET played = 1, played_at = ? WHERE id = ?",
          [t, st.currentId],
        );
      st.currentId = newIds[0] ?? st.currentId;
      qSave(db, st);
    }
  });
  return queueGet(db);
}

export function queueRemove(db: Sql, itemId: number): QueueView {
  db.tx(() => {
    const st = qState(db);
    const order = qOrder(db);
    if (st.currentId === itemId) {
      const i = order.indexOf(itemId);
      st.currentId = i < 0 ? null : (order[i + 1] ?? order[i - 1] ?? null);
      qSave(db, st);
    }
    db.run("DELETE FROM queue_items WHERE id = ?", [itemId]);
    renumber(
      db,
      order.filter((x) => x !== itemId),
    );
  });
  return queueGet(db);
}

export function queueMove(db: Sql, itemId: number, toIndex: number): QueueView {
  db.tx(() => {
    const order = qOrder(db);
    const from = order.indexOf(itemId);
    if (from < 0)
      throw new AppError("not_found", "キューの項目 が見つかりません");
    order.splice(from, 1);
    order.splice(Math.min(toIndex, order.length), 0, itemId);
    renumber(db, order);
  });
  return queueGet(db);
}

export function queueSetCurrent(db: Sql, itemId: number | null) {
  const st = qState(db);
  if (st.currentId != null && st.currentId !== itemId) {
    db.run("UPDATE queue_items SET played = 1, played_at = ? WHERE id = ?", [
      now(),
      st.currentId,
    ]);
  }
  if (itemId != null)
    db.run("UPDATE queue_items SET played = 0 WHERE id = ?", [itemId]);
  st.currentId = itemId;
  qSave(db, st);
  return st;
}

function shuffleUpcoming(db: Sql, current: number | null) {
  const order = qOrder(db);
  const i = current != null ? order.indexOf(current) : -1;
  const head = order.slice(0, i + 1);
  const tail = order.slice(i + 1);
  if (tail.length < 2) return;
  for (let k = tail.length - 1; k > 0; k--) {
    const j = Math.floor(Math.random() * (k + 1));
    [tail[k], tail[j]] = [tail[j]!, tail[k]!];
  }
  renumber(db, [...head, ...tail]);
}

export function queueSetMode(
  db: Sql,
  shuffle?: boolean,
  repeat?: string,
): QueueView {
  db.tx(() => {
    const st = qState(db);
    if (repeat != null) {
      if (repeat !== "off" && repeat !== "all" && repeat !== "one")
        throw new AppError("validation", "リピートの設定が正しくありません");
      st.repeat = repeat;
    }
    if (shuffle != null) {
      if (shuffle) shuffleUpcoming(db, st.currentId);
      st.shuffle = shuffle;
    }
    qSave(db, st);
  });
  return queueGet(db);
}

export function queueClear(db: Sql, mode: string): QueueView {
  db.tx(() => {
    const st = qState(db);
    const order = qOrder(db);
    const cur = st.currentId != null ? order.indexOf(st.currentId) : -1;
    let doomed: number[];
    if (mode === "all") doomed = order;
    else if (mode === "played")
      doomed =
        cur >= 0
          ? order.slice(0, cur)
          : db
              .rows("SELECT id FROM queue_items WHERE played = 1")
              .map((r) => Number(r[0]));
    else if (mode === "upcoming")
      doomed = cur >= 0 ? order.slice(cur + 1) : order;
    else throw new AppError("validation", "消去方法が正しくありません");
    const set = new Set(doomed);
    for (const id of doomed)
      db.run("DELETE FROM queue_items WHERE id = ?", [id]);
    if (st.currentId != null && set.has(st.currentId)) {
      st.currentId = null;
      qSave(db, st);
    }
    renumber(
      db,
      order.filter((x) => !set.has(x)),
    );
  });
  return queueGet(db);
}

// ── ラジオ局 ──────────────────────────────────────────

function withDefaults(
  c: StationConfig,
): Required<
  Pick<
    StationConfig,
    "excludeWatched" | "excludeLive" | "excludeShorts" | "shuffle"
  >
> &
  StationConfig {
  return {
    excludeWatched: true,
    excludeLive: true,
    excludeShorts: true,
    shuffle: true,
    ...c,
  };
}

export function validateStation(c: StationConfig) {
  const ok =
    c.source === "all_channels" ||
    (c.source === "channels" && !!c.channelIds?.length) ||
    (c.source === "category" && !!c.categoryIds?.length) ||
    (c.source === "search" && !!c.query?.trim()) ||
    (c.source === "genre" && c.genreId != null) ||
    (c.source === "ai" && !!c.prompt?.trim());
  if (!ok) throw new AppError("validation", "ラジオの条件が正しくありません");
}

export function localCandidates(
  db: Sql,
  cfg: StationConfig,
  excludeIds: string[],
  limit: number,
): Video[] {
  const c = withDefaults(cfg);
  const w: string[] = ["c.exclude_from_radio = 0"];
  const args: SqlValue[] = [];
  if (c.source === "channels") {
    w.length = 0;
    w.push(`v.channel_id IN (${ph(c.channelIds!.length)})`);
    args.push(...c.channelIds!);
  } else if (c.source === "category") {
    w.push(
      `v.channel_id IN (SELECT channel_id FROM channel_categories WHERE category_id IN (${ph(c.categoryIds!.length)}))`,
    );
    args.push(...c.categoryIds!);
  } else if (c.source !== "all_channels") {
    throw new AppError(
      "validation",
      "このラジオは登録チャンネルから選曲しません",
    );
  }
  if (c.excludeWatched) w.push("COALESCE(ws.status, 'unwatched') <> 'watched'");
  w.push(
    c.excludeLive
      ? "v.live_status IN ('none', 'completed')"
      : "v.live_status <> 'upcoming'",
  );
  if (c.excludeShorts) w.push("v.is_short = 0");
  if (c.excludedChannelIds?.length) {
    w.push(`v.channel_id NOT IN (${ph(c.excludedChannelIds.length)})`);
    args.push(...c.excludedChannelIds);
  }
  if (c.minDuration != null) {
    w.push("v.duration_sec >= ?");
    args.push(c.minDuration);
  }
  if (c.maxDuration != null) {
    w.push("v.duration_sec <= ?");
    args.push(c.maxDuration);
  }
  if (excludeIds.length) {
    w.push(`v.id NOT IN (${ph(excludeIds.length)})`);
    args.push(...excludeIds);
  }
  args.push(clamp(limit, 1, 200));
  return queryVideos(
    db,
    `JOIN channels c ON c.id = v.channel_id LEFT JOIN watch_status ws ON ws.video_id = v.id
     WHERE ${w.join(" AND ")} ORDER BY ${c.shuffle ? "RANDOM()" : "v.published_at DESC"} LIMIT ?`,
    args,
  );
}

export function stationList(db: Sql): Station[] {
  return db
    .all(
      "SELECT id, name, config, created_at, last_played_at FROM radio_stations ORDER BY COALESCE(last_played_at, created_at) DESC",
    )
    .flatMap((r) => {
      try {
        return [
          {
            id: Number(r.id),
            name: String(r.name),
            config: JSON.parse(String(r.config)) as StationConfig,
            createdAt: String(r.created_at),
            lastPlayedAt: s(r.last_played_at),
          },
        ];
      } catch {
        return [];
      }
    });
}

export function stationSave(
  db: Sql,
  id: number | null,
  name: string,
  c: StationConfig,
): number {
  validateStation(c);
  const v = name.trim();
  if (!v || [...v].length > 50)
    throw new AppError(
      "validation",
      "ラジオ局の名前は 1〜50 文字で入力してください",
    );
  const kind = ["all_channels", "channels", "category", "genre", "ai"].includes(
    c.source,
  )
    ? c.source
    : "custom";
  const cfg = JSON.stringify(withDefaults(c));
  if (id != null) {
    db.run(
      "UPDATE radio_stations SET name = ?, kind = ?, config = ? WHERE id = ?",
      [v, kind, cfg, id],
    );
    return id;
  }
  db.run(
    "INSERT INTO radio_stations (name, kind, config, created_at) VALUES (?, ?, ?, ?)",
    [v, kind, cfg, now()],
  );
  return db.lastId();
}

// ── 好みのまとめ・AI の記憶 ───────────────────────────

const strings = (db: Sql, q: string) => db.rows(q).map((r) => String(r[0]));

export function memories(db: Sql): Memory[] {
  return db
    .all("SELECT id, content, created_at FROM ai_memories ORDER BY id")
    .map((r) => ({
      id: Number(r.id),
      content: String(r.content),
      createdAt: String(r.created_at),
    }));
}

export function addMemory(db: Sql, content: string): number {
  const c = content.trim();
  if (!c || [...c].length > 300)
    throw new AppError("validation", "覚える内容は 1〜300 文字にしてください");
  if (Number(db.value("SELECT COUNT(*) FROM ai_memories")) >= 100)
    throw new AppError(
      "validation",
      "覚えられるのは 100 件までです。設定画面で整理してください",
    );
  if (
    Number(
      db.value("SELECT COUNT(*) FROM ai_memories WHERE content = ?", [c]),
    ) > 0
  )
    return 0;
  db.run("INSERT INTO ai_memories (content, created_at) VALUES (?, ?)", [
    c,
    now(),
  ]);
  return db.lastId();
}

export function buildProfile(db: Sql): TasteProfile {
  const since = new Date(Date.now() - 180 * 86400_000).toISOString();
  const [plays, listenSec] = db.rows(
    "SELECT COUNT(*), COALESCE(SUM(listened_sec), 0) FROM play_history",
  )[0] ?? [0, 0];
  const stats: ChannelStat[] = db
    .rows(
      `SELECT v.channel_id, MAX(v.channel_title), COUNT(*), COALESCE(SUM(h.listened_sec), 0),
              AVG(CASE WHEN w.status = 'watched' THEN 1.0 ELSE 0.0 END),
              AVG(CASE WHEN h.listened_sec < 60 THEN 1.0 ELSE 0.0 END),
              EXISTS(SELECT 1 FROM channels c WHERE c.id = v.channel_id)
         FROM play_history h JOIN videos v ON v.id = h.video_id LEFT JOIN watch_status w ON w.video_id = v.id
        WHERE h.played_at >= ? GROUP BY v.channel_id`,
      [since],
    )
    .map((r) => ({
      channelId: String(r[0]),
      title: String(r[1] ?? ""),
      plays: Number(r[2]),
      listenMinutes: Math.round(Number(r[3]) / 60),
      completionRate: Math.round(Number(r[4]) * 100) / 100,
      skipRate: Math.round(Number(r[5]) * 100) / 100,
      registered: Number(r[6]) !== 0,
    }));
  stats.sort((a, b) => b.listenMinutes - a.listenMinutes || b.plays - a.plays);
  const skipped = stats
    .filter((c) => c.plays >= 3 && c.skipRate >= 0.6)
    .slice(0, 8);

  const playsByTime: [number, number, number, number] = [0, 0, 0, 0];
  const engagedByLength: [number, number, number] = [0, 0, 0];
  for (const [at, listened, dur] of db.rows(
    "SELECT h.played_at, h.listened_sec, v.duration_sec FROM play_history h JOIN videos v ON v.id = h.video_id WHERE h.played_at >= ?",
    [since],
  )) {
    const t = new Date(String(at));
    if (!isNaN(t.getTime())) {
      const h = t.getHours();
      playsByTime[
        h >= 5 && h <= 10
          ? 0
          : h >= 11 && h <= 16
            ? 1
            : h >= 17 && h <= 21
              ? 2
              : 3
      ]++;
    }
    const d = Number(dur);
    if (dur != null && d > 0 && Number(listened) >= d * 0.5)
      engagedByLength[d < 600 ? 0 : d < 1800 ? 1 : 2]++;
  }

  const cats = db
    .rows("SELECT id, name FROM categories ORDER BY sort_order, id")
    .map(([id, name]) => ({
      name: String(name),
      channels: db
        .rows(
          "SELECT c.title FROM channels c JOIN channel_categories cc ON cc.channel_id = c.id WHERE cc.category_id = ? ORDER BY c.title",
          [id ?? null],
        )
        .map((x) => String(x[0])),
    }));

  return {
    totalPlays: Number(plays),
    totalListenHours: Math.round((Number(listenSec) / 3600) * 10) / 10,
    topChannels: stats.slice(0, 12),
    skippedChannels: skipped,
    playsByTime,
    engagedByLength,
    recentTitles: strings(
      db,
      "SELECT v.title FROM play_history h JOIN videos v ON v.id = h.video_id GROUP BY h.video_id ORDER BY MAX(h.played_at) DESC LIMIT 25",
    ),
    favoriteTitles: strings(
      db,
      "SELECT v.title FROM favorites f JOIN videos v ON v.id = f.video_id ORDER BY f.added_at DESC LIMIT 15",
    ),
    watchLaterTitles: strings(
      db,
      `SELECT v.title FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id JOIN videos v ON v.id = i.video_id
        WHERE p.system_key = 'watch_later' ORDER BY i.added_at DESC LIMIT 10`,
    ),
    inProgressTitles: strings(
      db,
      "SELECT v.title FROM watch_status w JOIN videos v ON v.id = w.video_id WHERE w.status = 'in_progress' ORDER BY w.last_played_at DESC LIMIT 10",
    ),
    categories: cats,
    channelNotes: db
      .rows(
        "SELECT title, note FROM channels WHERE note <> '' ORDER BY title LIMIT 30",
      )
      .map((r) => ({
        title: String(r[0]),
        note: [...String(r[1])].slice(0, 200).join(""),
      })),
    registeredChannelCount: Number(db.value("SELECT COUNT(*) FROM channels")),
    unwatchedCount: Number(
      db.value(
        `SELECT COUNT(*) FROM videos v LEFT JOIN watch_status w ON w.video_id = v.id
          WHERE v.channel_id IN (SELECT id FROM channels) AND COALESCE(w.status,'unwatched') = 'unwatched'
            AND v.live_status IN ('none','completed') AND v.is_short = 0`,
      ),
    ),
    memories: memories(db),
  };
}
