/** src-tauri/src/library・youtube と対応する型 */

export type WatchStatus = "unwatched" | "in_progress" | "watched";
export type LiveStatus = "none" | "live" | "upcoming" | "completed";

export interface Video {
  id: string;
  channelId: string;
  channelTitle: string;
  title: string;
  thumbnailUrl: string | null;
  durationSec: number | null;
  publishedAt: string | null;
  liveStatus: LiveStatus;
  isShort: boolean;
  viewCount: number | null;
  watchStatus: WatchStatus;
  positionSec: number;
  progress: number;
  lastPlayedAt: string | null;
  favorite: boolean;
}

export interface ChannelInfo {
  id: string;
  title: string;
  handle: string | null;
  thumbnailUrl: string | null;
  uploadsPlaylistId: string | null;
  description: string;
  subscriberCount: number | null;
}

export interface Channel {
  id: string;
  title: string;
  handle: string | null;
  thumbnailUrl: string | null;
  url: string;
  uploadsPlaylistId: string | null;
  description: string;
  note: string;
  addedAt: string;
  lastCheckedAt: string | null;
  excludeFromRadio: boolean;
  categoryIds: number[];
  videoCount: number;
  unwatchedCount: number;
  latestVideo: Video | null;
}

export interface Category {
  id: number;
  name: string;
  color: string | null;
  channelCount: number;
}

export interface PlaylistInfo {
  id: string;
  title: string;
  channelTitle: string;
  thumbnailUrl: string | null;
  itemCount: number | null;
  description: string;
}

export interface Playlist {
  id: number;
  name: string;
  description: string;
  youtubePlaylistId: string | null;
  systemKey: string | null;
  itemCount: number;
  thumbnailUrl: string | null;
  updatedAt: string;
}

export type SearchKind = "video" | "live" | "channel" | "playlist";

export interface SearchOptions {
  kind?: SearchKind;
  duration?: "any" | "short" | "medium" | "long";
  order?: "relevance" | "date" | "viewCount";
  pageToken?: string;
  maxResults?: number;
  categoryId?: string;
}

export interface SearchResults {
  videos: Video[];
  channels: ChannelInfo[];
  playlists: PlaylistInfo[];
  nextPageToken: string | null;
}

export type ResolveResult =
  | { kind: "video"; video: Video; playlistId: string | null }
  | { kind: "playlist"; info: PlaylistInfo }
  | { kind: "channel"; channel: ChannelInfo; registered: boolean }
  | { kind: "search"; query: string };

export interface QueueItem {
  id: number;
  addedBy: "user" | "auto" | "ai";
  played: boolean;
  video: Video;
}

export type RepeatMode = "off" | "all" | "one";

export interface QueueView {
  items: QueueItem[];
  currentId: number | null;
  shuffle: boolean;
  repeat: RepeatMode;
}

export type StationSource = "all_channels" | "channels" | "category" | "search" | "genre" | "ai";

export interface StationConfig {
  source: StationSource;
  channelIds?: string[];
  categoryIds?: number[];
  query?: string | null;
  genreId?: string | null;
  prompt?: string | null;
  excludeWatched?: boolean;
  excludeLive?: boolean;
  excludeShorts?: boolean;
  shuffle?: boolean;
  excludedChannelIds?: string[];
  minDuration?: number | null;
  maxDuration?: number | null;
}

export interface Station {
  id: number;
  name: string;
  config: StationConfig;
  createdAt: string;
  lastPlayedAt: string | null;
}

export interface WatchFilter {
  status?: WatchStatus;
  channelId?: string;
  categoryId?: number;
  minDuration?: number;
  maxDuration?: number;
  publishedAfter?: string;
  sort?: "last_played" | "published" | "duration";
  limit?: number;
  offset?: number;
}

export interface WatchCounts {
  unwatched: number;
  inProgress: number;
  watched: number;
}

export interface HistoryEntry {
  id: number;
  playedAt: string;
  listenedSec: number;
  source: string;
  video: Video;
}

export interface HomeFeed {
  continueWatching: Video[];
  newFromChannels: Video[];
  unwatched: Video[];
  recent: Video[];
  favorites: Video[];
}

export interface QuotaInfo {
  usedToday: number;
  dailyLimit: number;
}

export interface RefreshResult {
  checked: number;
  newVideos: number;
  failed: number;
}

export type PlaySource = "manual" | "radio" | "ai" | "queue";
