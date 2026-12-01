/**
 * src-tauri/src/youtube の TypeScript 版（Web 版用）。
 * ブラウザからは YouTube の RSS とショート判定（/shorts/ の確認）が使えないため、
 * 新着は「アップロード一覧」（1 ユニット）で、ショートは長さとタイトルで判定する。
 */
import { AppError } from "@/lib/errors";
import type {
  ChannelInfo,
  PlaylistInfo,
  SearchOptions,
  SearchResults,
  Video,
} from "@/types/youtube";
import { now, type Sql } from "./db";
import { idsMissingDetails, upsertVideos, videosByIds } from "./library";
import { getSecret } from "./secrets";

const BASE = "https://www.googleapis.com/youtube/v3";
export const DAILY_QUOTA = 10_000;
const TTL = {
  search: 6 * 3600,
  videos: 3600,
  chart: 3600,
  channel: 24 * 3600,
  playlist: 3600,
};

type J = Record<string, unknown>;
const at = (v: unknown, ...path: (string | number)[]): unknown =>
  path.reduce<unknown>(
    (o, k) =>
      o && typeof o === "object"
        ? (o as Record<string | number, unknown>)[k]
        : undefined,
    v,
  );
const str = (v: unknown) => (typeof v === "string" ? v : "");
const optStr = (v: unknown) => (typeof v === "string" ? v : null);

const ID_CHAR = /^[A-Za-z0-9_-]+$/;
export const isVideoId = (s: string) => s.length === 11 && ID_CHAR.test(s);
export const isChannelId = (s: string) =>
  s.length === 24 && s.startsWith("UC") && ID_CHAR.test(s);
const isPlaylistId = (s: string) =>
  s.length >= 13 &&
  ID_CHAR.test(s) &&
  ["PL", "OL", "UU", "FL", "RD", "LL"].some((p) => s.startsWith(p));

export function quotaDate(): string {
  return new Date(Date.now() - 8 * 3600_000).toISOString().slice(0, 10);
}

export function quotaUsedToday(db: Sql): number {
  return Number(
    db.value(
      "SELECT COALESCE(SUM(units), 0) FROM api_quota_log WHERE quota_date = ?",
      [quotaDate()],
    ),
  );
}

function apiErr(status: number, body: string): AppError {
  let reason = "";
  let message = "";
  try {
    const v = JSON.parse(body) as J;
    reason = str(at(v, "error", "errors", 0, "reason"));
    message = str(at(v, "error", "message"));
  } catch {
    /* 本文が JSON でない */
  }
  let msg: string;
  switch (reason) {
    case "quotaExceeded":
    case "dailyLimitExceeded":
      msg =
        "今日の YouTube API の利用上限に達しました。日本時間の 17 時ごろにリセットされます（登録チャンネルの再生はそのまま使えます）";
      break;
    case "keyInvalid":
      msg = "YouTube API キーが正しくありません。設定画面で確認してください";
      break;
    case "accessNotConfigured":
    case "SERVICE_DISABLED":
      msg =
        "YouTube Data API v3 が有効になっていません。Google Cloud で有効にしてください";
      break;
    case "ipRefererBlocked":
    case "forbidden":
      msg =
        "この API キーでは YouTube を利用できません（キーの「ウェブサイトの制限」にこのアプリのアドレスを追加してください）";
      break;
    case "rateLimitExceeded":
    case "userRateLimitExceeded":
      msg = "短時間にリクエストしすぎました。少し待ってからお試しください";
      break;
    default:
      if (message.toLowerCase().includes("api key"))
        msg = "YouTube API キーが正しくありません。設定画面で確認してください";
      else if (status === 404) msg = "見つかりませんでした";
      else
        msg = `YouTube からエラーが返されました（${status}）${message ? `: ${message}` : ""}`;
  }
  return new AppError("api", msg);
}

function thumb(snippet: unknown): string | null {
  for (const k of ["medium", "high", "standard", "default"]) {
    const u = optStr(at(snippet, "thumbnails", k, "url"));
    if (u) return u;
  }
  return null;
}

export function isoDurationSecs(s: string): number | null {
  const m =
    /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      s,
    );
  if (!m) return null;
  const [w = 0, d = 0, h = 0, mi = 0, se = 0] = m
    .slice(1)
    .map((x) => (x ? Number(x) : 0));
  const total = Math.floor(w * 7 * 86400 + d * 86400 + h * 3600 + mi * 60 + se);
  return total > 0 ? total : null;
}

function videoFromItem(item: J): Video | null {
  const id = optStr(item.id);
  if (!id) return null;
  const sn = item.snippet;
  const lbc = str(at(sn, "liveBroadcastContent"));
  let liveStatus: Video["liveStatus"] =
    lbc === "live" ? "live" : lbc === "upcoming" ? "upcoming" : "none";
  if (
    liveStatus === "none" &&
    at(item, "liveStreamingDetails", "actualEndTime") != null
  )
    liveStatus = "completed";
  const durationSec = isoDurationSecs(
    str(at(item, "contentDetails", "duration")),
  );
  const title = str(at(sn, "title"));
  const views = optStr(at(item, "statistics", "viewCount"));
  return {
    id,
    channelId: str(at(sn, "channelId")),
    channelTitle: str(at(sn, "channelTitle")),
    title,
    thumbnailUrl: thumb(sn),
    durationSec,
    publishedAt: optStr(at(sn, "publishedAt")),
    liveStatus,
    // ブラウザでは /shorts/ を確認できないので、長さとタイトルで判定する
    isShort:
      liveStatus === "none" &&
      durationSec != null &&
      (durationSec <= 60 || (durationSec <= 180 && /#shorts?\b/i.test(title))),
    viewCount: views ? Number(views) : null,
    watchStatus: "unwatched",
    positionSec: 0,
    progress: 0,
    lastPlayedAt: null,
    favorite: false,
  };
}

function channelFromItem(item: J): ChannelInfo | null {
  const id = optStr(item.id);
  if (!id) return null;
  const sn = item.snippet;
  const custom = str(at(sn, "customUrl"));
  const subs = optStr(at(item, "statistics", "subscriberCount"));
  return {
    id,
    title: str(at(sn, "title")),
    handle: custom.startsWith("@") ? custom.slice(1) : null,
    thumbnailUrl: thumb(sn),
    uploadsPlaylistId: optStr(
      at(item, "contentDetails", "relatedPlaylists", "uploads"),
    ),
    description: [...str(at(sn, "description"))].slice(0, 500).join(""),
    subscriberCount: subs ? Number(subs) : null,
  };
}

export class Yt {
  private constructor(
    private db: Sql,
    private key: string,
  ) {}

  static create(db: Sql): Yt {
    const key = getSecret("youtube");
    if (!key)
      throw new AppError(
        "validation",
        "YouTube API キーが未設定です。設定画面から登録してください",
      );
    return new Yt(db, key);
  }

  private async get(
    endpoint: string,
    params: [string, string][],
    cost: number,
    ttl: number,
  ): Promise<J> {
    const cacheKey = `${endpoint}?${params
      .map(([k, v]) => `${k}=${v}`)
      .sort()
      .join("&")}`;
    const t = now();
    const hit = this.db.value<string>(
      "SELECT response FROM api_cache WHERE cache_key = ? AND expires_at > ?",
      [cacheKey, t],
    );
    if (hit) {
      try {
        return JSON.parse(hit) as J;
      } catch {
        /* 壊れていれば取り直す */
      }
    }
    const url = new URL(`${BASE}/${endpoint}`);
    for (const [k, v] of params) url.searchParams.set(k, v);
    url.searchParams.set("key", this.key);
    let res: Response;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      throw new AppError(
        "api",
        e instanceof DOMException && e.name === "TimeoutError"
          ? "YouTube の応答がタイムアウトしました"
          : "YouTube に接続できません。インターネット接続を確認してください",
      );
    }
    const body = await res.text();
    this.db.run(
      "INSERT INTO api_quota_log (quota_date, endpoint, units, at) VALUES (?, ?, ?, ?)",
      [quotaDate(), endpoint, cost, t],
    );
    if (!res.ok) throw apiErr(res.status, body);
    const v = JSON.parse(body) as J;
    this.db.run(
      `INSERT INTO api_cache (cache_key, response, fetched_at, expires_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET response=excluded.response, fetched_at=excluded.fetched_at, expires_at=excluded.expires_at`,
      [cacheKey, body, t, new Date(Date.now() + ttl * 1000).toISOString()],
    );
    return v;
  }

  async videos(ids: string[]): Promise<Video[]> {
    const valid = ids.filter(isVideoId);
    for (let i = 0; i < valid.length; i += 50) {
      const chunk = valid.slice(i, i + 50);
      const v = await this.get(
        "videos",
        [
          ["part", "snippet,contentDetails,liveStreamingDetails,statistics"],
          ["id", chunk.join(",")],
          ["hl", "ja"],
        ],
        1,
        TTL.videos,
      );
      const list = ((v.items as J[] | undefined) ?? [])
        .map(videoFromItem)
        .filter((x): x is Video => !!x);
      upsertVideos(this.db, list, true);
    }
    return videosByIds(this.db, valid);
  }

  async ensureVideos(ids: string[]): Promise<Video[]> {
    const missing = idsMissingDetails(this.db, ids);
    if (missing.length) await this.videos(missing);
    return videosByIds(this.db, ids);
  }

  async search(query: string, o: SearchOptions = {}): Promise<SearchResults> {
    const q = query.trim();
    if (!q) throw new AppError("validation", "検索する言葉を入力してください");
    const kind = o.kind ?? "video";
    const p: [string, string][] = [
      ["part", "snippet"],
      ["q", [...q].slice(0, 200).join("")],
      ["maxResults", String(Math.min(Math.max(o.maxResults ?? 20, 1), 50))],
      ["regionCode", "JP"],
      ["relevanceLanguage", "ja"],
    ];
    if (kind === "live") p.push(["type", "video"], ["eventType", "live"]);
    else if (kind === "channel" || kind === "playlist" || kind === "video")
      p.push(["type", kind]);
    else throw new AppError("validation", "検索の種類が正しくありません");
    if (kind === "video" || kind === "live") {
      if (
        o.duration === "short" ||
        o.duration === "medium" ||
        o.duration === "long"
      )
        p.push(["videoDuration", o.duration]);
      if (o.categoryId) p.push(["videoCategoryId", o.categoryId]);
    }
    if (
      o.order === "relevance" ||
      o.order === "date" ||
      o.order === "viewCount"
    )
      p.push(["order", o.order]);
    if (o.pageToken) p.push(["pageToken", o.pageToken]);
    const v = await this.get("search", p, 100, TTL.search);
    const items = (v.items as J[] | undefined) ?? [];
    const out: SearchResults = {
      videos: [],
      channels: [],
      playlists: [],
      nextPageToken: optStr(v.nextPageToken),
    };
    if (kind === "channel") {
      out.channels = await this.channels(
        items.map((i) => str(at(i, "id", "channelId"))).filter(Boolean),
      );
    } else if (kind === "playlist") {
      out.playlists = items.flatMap((i) => {
        const id = str(at(i, "id", "playlistId"));
        return id
          ? [
              {
                id,
                title: str(at(i, "snippet", "title")),
                channelTitle: str(at(i, "snippet", "channelTitle")),
                thumbnailUrl: thumb(i.snippet),
                itemCount: null,
                description: str(at(i, "snippet", "description")),
              },
            ]
          : [];
      });
    } else {
      out.videos = await this.videos(
        items.map((i) => str(at(i, "id", "videoId"))).filter(Boolean),
      );
    }
    return out;
  }

  async chart(categoryId: string | undefined, max: number): Promise<Video[]> {
    const p: [string, string][] = [
      ["part", "snippet,contentDetails,liveStreamingDetails,statistics"],
      ["chart", "mostPopular"],
      ["regionCode", "JP"],
      ["hl", "ja"],
      ["maxResults", String(Math.min(Math.max(max, 1), 50))],
    ];
    if (categoryId) p.push(["videoCategoryId", categoryId]);
    let v: J;
    try {
      v = await this.get("videos", p, 1, TTL.chart);
    } catch (e) {
      if (e instanceof AppError && e.message === "見つかりませんでした")
        return [];
      throw e;
    }
    const list = ((v.items as J[] | undefined) ?? [])
      .map(videoFromItem)
      .filter((x): x is Video => !!x);
    upsertVideos(this.db, list, true);
    return videosByIds(
      this.db,
      list.map((x) => x.id),
    );
  }

  async channels(ids: string[]): Promise<ChannelInfo[]> {
    const out: ChannelInfo[] = [];
    for (let i = 0; i < ids.length; i += 50) {
      const chunk = ids.slice(i, i + 50);
      const v = await this.get(
        "channels",
        [
          ["part", "snippet,contentDetails,statistics"],
          ["id", chunk.join(",")],
        ],
        1,
        TTL.channel,
      );
      const found = ((v.items as J[] | undefined) ?? [])
        .map(channelFromItem)
        .filter((x): x is ChannelInfo => !!x);
      found.sort((a, b) => chunk.indexOf(a.id) - chunk.indexOf(b.id));
      out.push(...found);
    }
    return out;
  }

  async channelByHandle(handle: string): Promise<ChannelInfo> {
    const h = handle.replace(/^@+/, "");
    const v = await this.get(
      "channels",
      [
        ["part", "snippet,contentDetails,statistics"],
        ["forHandle", `@${h}`],
      ],
      1,
      TTL.channel,
    );
    const c = ((v.items as J[] | undefined) ?? []).map(channelFromItem)[0];
    if (!c) throw new AppError("api", `@${h} というチャンネルが見つかりません`);
    return c;
  }

  async playlistInfo(id: string): Promise<PlaylistInfo> {
    const v = await this.get(
      "playlists",
      [
        ["part", "snippet,contentDetails"],
        ["id", id],
      ],
      1,
      TTL.playlist,
    );
    const item = (v.items as J[] | undefined)?.[0];
    if (!item)
      throw new AppError(
        "api",
        "プレイリストが見つかりません（非公開の可能性があります）",
      );
    const count = at(item, "contentDetails", "itemCount");
    return {
      id,
      title: str(at(item, "snippet", "title")),
      channelTitle: str(at(item, "snippet", "channelTitle")),
      thumbnailUrl: thumb(item.snippet),
      itemCount: typeof count === "number" ? count : null,
      description: [...str(at(item, "snippet", "description"))]
        .slice(0, 500)
        .join(""),
    };
  }

  async playlistPage(
    id: string,
    pageToken?: string | null,
  ): Promise<{ videos: Video[]; nextPageToken: string | null }> {
    const p: [string, string][] = [
      ["part", "contentDetails"],
      ["playlistId", id],
      ["maxResults", "50"],
    ];
    if (pageToken) p.push(["pageToken", pageToken]);
    const v = await this.get("playlistItems", p, 1, TTL.playlist);
    const ids = ((v.items as J[] | undefined) ?? [])
      .map((i) => str(at(i, "contentDetails", "videoId")))
      .filter(Boolean);
    return {
      videos: await this.ensureVideos(ids),
      nextPageToken: optStr(v.nextPageToken),
    };
  }
}

// ── URL・ID の判定（src-tauri/src/youtube/parse.rs と同じ） ──

export type Parsed =
  | { kind: "video"; id: string; playlist: string | null }
  | { kind: "playlist"; id: string }
  | { kind: "channel"; id: string }
  | { kind: "handle"; handle: string }
  | { kind: "custom"; name: string }
  | { kind: "search"; query: string };

export function parseInput(input: string): Parsed {
  const s = input.trim();
  if (!s) return { kind: "search", query: "" };
  if (s.startsWith("@") && /^[A-Za-z0-9_.-]+$/.test(s.slice(1)))
    return { kind: "handle", handle: s.slice(1) };
  if (isChannelId(s)) return { kind: "channel", id: s };
  if (isVideoId(s) && /[0-9_A-Z-]/.test(s))
    return { kind: "video", id: s, playlist: null };
  if (isPlaylistId(s) && s.length > 16) return { kind: "playlist", id: s };

  let url: URL | null = null;
  try {
    url = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    url = null;
  }
  if (url) {
    const host = url.hostname.toLowerCase().replace(/^(www|m)\./, "");
    const segs = url.pathname.split("/").filter(Boolean);
    const qp = (k: string) => url.searchParams.get(k) || null;
    if (host === "youtu.be" && segs[0] && isVideoId(segs[0]))
      return { kind: "video", id: segs[0], playlist: qp("list") };
    if (
      ["youtube.com", "music.youtube.com", "youtube-nocookie.com"].includes(
        host,
      )
    ) {
      const l = qp("list");
      const list = l && isPlaylistId(l) ? l : null;
      const [first, second] = segs;
      if (first === "watch") {
        const v = qp("v");
        if (v && isVideoId(v)) return { kind: "video", id: v, playlist: list };
      } else if (
        ["shorts", "live", "embed", "v"].includes(first ?? "") &&
        second &&
        isVideoId(second)
      ) {
        return { kind: "video", id: second, playlist: list };
      } else if (first === "playlist" && list)
        return { kind: "playlist", id: list };
      else if (first === "channel" && second && isChannelId(second))
        return { kind: "channel", id: second };
      else if ((first === "c" || first === "user") && second)
        return { kind: "custom", name: decodeURIComponent(second) };
      else if (first?.startsWith("@") && first.length > 1)
        return { kind: "handle", handle: decodeURIComponent(first.slice(1)) };
    }
  }
  return { kind: "search", query: s };
}
