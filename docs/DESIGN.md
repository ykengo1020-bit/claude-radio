# Claude Radio — 全体設計書

> 「YouTubeを、自分だけのラジオ局に。」

最終更新: 2026-12-01 / 対象: Phase 1〜7

---

## 1. アーキテクチャ概要

```
┌─────────────────────────── Tauri ウィンドウ (WebView2) ───────────────────────────┐
│  React + TypeScript (Vite)                                                         │
│  ┌──────────┐ ┌────────────────────────────────────┐                               │
│  │ Sidebar  │ │  画面 (Home / Discover / Radio …)   │                               │
│  └──────────┘ └────────────────────────────────────┘                               │
│  ┌──────────────────────── MiniPlayer (常時表示) ─────────────────────────┐        │
│  │  YouTube IFrame Player API（公式埋め込みプレイヤー・1インスタンスのみ）     │        │
│  └─────────────────────────────────────────────────────────────────────────┘       │
│        │  invoke()（型付きラッパー lib/ipc.ts 経由のみ）                              │
└────────┼───────────────────────────────────────────────────────────────────────────┘
         ▼
┌────────────────────────────── Rust (Tauri backend) ───────────────────────────────┐
│ commands/   … フロントに公開するAPI（入力検証・エラー整形）                          │
│ services/   … youtube（Data API v3 / RSS / キャッシュ / クォータ管理）               │
│               claude（Messages API プロキシ / Tool Use 定義）                        │
│               scheduler（新着動画の定期取得）                                       │
│ db/         … SQLite（rusqlite, WAL, PRAGMA user_version でマイグレーション）        │
│ secrets.rs  … APIキーは Windows 資格情報マネージャー（keyring）に保存                │
└───────────────────────────────────────────────────────────────────────────────────┘
```

### 設計方針

| 項目 | 方針 |
|---|---|
| 秘密情報 | Claude / YouTube APIキーは **Rust側だけ** が保持。OS資格情報ストアに保存し、SQLiteにもフロントにも平文で出さない。フロントは「設定済み / 末尾4文字」だけ受け取る。 |
| 外部API通信 | YouTube Data API・Claude API の呼び出しはすべて Rust で行う（キー漏洩防止・CORS回避・キャッシュ一元化）。 |
| 再生 | YouTube IFrame Player API の公式埋め込みのみ。音声抽出・広告回避は一切しない。プレイヤーは AppShell に1つだけ常駐させ、画面遷移しても破棄しない（＝再生が途切れない）。 |
| 状態管理 | UI状態は Zustand。永続データは必ず SQLite（Rust コマンド経由）。 |
| AI操作 | Claude には **許可リスト方式のツール** だけを渡す。削除系ツールは定義しない。ツール実行はフロント側の executor が検証してから実行。 |
| 軽量化 | UIライブラリは使わず CSS Modules + デザイントークン。アイコンは lucide-react（tree-shake）。 |

---

## 2. ディレクトリ構成

```
claude-radio/
├─ docs/DESIGN.md                本書
├─ index.html
├─ package.json / vite.config.ts / tsconfig*.json
├─ src/                          ── フロントエンド
│  ├─ main.tsx                   エントリ
│  ├─ App.tsx                    起動処理（設定ロード→初期画面へ）
│  ├─ app/
│  │  ├─ routes.tsx              画面定義（パス・名前・アイコン）
│  │  └─ router.tsx              HashRouter 構成
│  ├─ components/
│  │  ├─ layout/                 AppShell, Sidebar, MiniPlayer, PageHeader
│  │  └─ ui/                     Button, Toggle, Slider, Select, Tabs, EmptyState, Toast …
│  ├─ features/                  画面・ドメインごと（UI＋そのドメインのAPI呼び出し）
│  │  ├─ home/  discover/  radio/  channels/  library/
│  │  ├─ watch-status/  ai-director/  history/  settings/
│  │  └─ player/                 IFrame API ラッパー・再生ストア・キュー（Phase 2/5）
│  ├─ lib/
│  │  ├─ ipc.ts                  invoke の型付きラッパー（唯一の Tauri 接点）
│  │  ├─ errors.ts               AppError 型・メッセージ整形
│  │  └─ format.ts               時間・日付・数値の日本語整形
│  ├─ stores/                    settingsStore, toastStore …
│  ├─ styles/                    tokens.css（色・余白・角丸）, global.css
│  └─ types/                     Rust と共有する型定義
└─ src-tauri/                    ── バックエンド
   ├─ Cargo.toml / build.rs / tauri.conf.json
   ├─ capabilities/default.json  権限（最小限）
   ├─ icons/
   └─ src/
      ├─ main.rs / lib.rs        起動・プラグイン・コマンド登録
      ├─ error.rs                AppError（フロントへは {code, message} で返す）
      ├─ state.rs                AppState（DB接続など）
      ├─ secrets.rs              APIキー保存（keyring）
      ├─ settings.rs             AppSettings 型と既定値
      ├─ db/
      │  ├─ mod.rs               接続・PRAGMA
      │  └─ migrations/0001_init.sql
      ├─ commands/               app.rs, settings.rs（Phase 2以降 youtube.rs, channels.rs, watch.rs, queue.rs, ai.rs …）
      └─ services/               youtube/, claude/, scheduler.rs（Phase 2以降）
```

---

## 3. データベース設計（SQLite）

- 配置: `%APPDATA%\com.clauderadio.app\claude_radio.db`
- `journal_mode=WAL`, `foreign_keys=ON`
- マイグレーション: `PRAGMA user_version` で管理。起動時に未適用分をトランザクション内で順に適用。
- 日時はすべて ISO 8601（UTC）文字列。

### テーブル一覧

| テーブル | 用途 | Phase |
|---|---|---|
| `settings` | アプリ設定（key/value JSON） | 1 |
| `channels` | アプリ独自の登録チャンネル | 3 |
| `categories` / `channel_categories` | ユーザー定義カテゴリー（多対多） | 3 |
| `videos` | 動画メタデータのキャッシュ（全画面共通） | 2 |
| `watch_status` | 視聴状態・再生位置 | 4 |
| `play_history` | 再生履歴 | 4 |
| `favorites` | お気に入り動画 | 5 |
| `playlists` / `playlist_items` | 保存したプレイリスト | 5 |
| `queue_items` | 再生キュー（終了後も保持） | 5 |
| `radio_stations` | カスタムラジオ局の定義 | 5 |
| `ai_conversations` / `ai_messages` | AI Director の会話 | 6 |
| `api_cache` | YouTube API 応答キャッシュ（TTL付き） | 2 |
| `api_quota_log` | YouTube API クォータ消費の記録 | 2 |

### 主要テーブル定義

```sql
channels (
  id TEXT PRIMARY KEY,            -- UCxxxx
  title TEXT NOT NULL,
  handle TEXT,                    -- @handle
  thumbnail_url TEXT,
  url TEXT NOT NULL,
  uploads_playlist_id TEXT,       -- UUxxxx（新着取得用）
  note TEXT NOT NULL DEFAULT '',
  latest_video_id TEXT,
  added_at TEXT NOT NULL,
  last_checked_at TEXT,
  exclude_from_radio INTEGER NOT NULL DEFAULT 0
)

categories (id INTEGER PK, name TEXT UNIQUE, color TEXT, sort_order INTEGER, created_at TEXT)
channel_categories (channel_id → channels ON DELETE CASCADE, category_id → categories ON DELETE CASCADE, PK(channel_id, category_id))

videos (
  id TEXT PRIMARY KEY, channel_id TEXT, channel_title TEXT, title TEXT,
  thumbnail_url TEXT, duration_sec INTEGER, published_at TEXT,
  live_status TEXT CHECK (live_status IN ('none','live','upcoming','completed')),
  is_short INTEGER, fetched_at TEXT
)

watch_status (
  video_id TEXT PRIMARY KEY → videos,
  status TEXT CHECK (status IN ('unwatched','in_progress','watched')),
  position_sec REAL, duration_sec REAL, progress REAL,   -- progress = 0.0〜1.0（視聴率）
  last_played_at TEXT, watched_at TEXT, updated_at TEXT
)

queue_items (
  id INTEGER PK, video_id TEXT → videos, position INTEGER,
  added_by TEXT CHECK (added_by IN ('user','auto','ai')),
  played INTEGER, played_at TEXT, added_at TEXT
)
```

全DDLは `src-tauri/src/db/migrations/0001_init.sql` を参照（Phase 1 で全テーブルを作成済み。後のPhaseで列追加が必要な場合は 0002 以降を追加）。

### 視聴状態のルール
- **未視聴**: 登録チャンネルの動画で `watch_status` が無い、または `unwatched`。
- **視聴途中**: 再生位置が **10秒以上** かつ 視聴率 < 判定割合。→ 開いただけでは状態が変わらない。
- **視聴済み**: 視聴率 ≥ 判定割合（既定 90%、設定で変更可）、または `ENDED` イベント。
- 再生位置は再生中 **10秒ごと**＋一時停止・動画切替・アプリ終了時に保存。
- ライブ配信は再生位置を保存しない（視聴率の概念がないため）。

---

## 4. YouTube API クォータ戦略（1日 10,000ユニット）

| 処理 | 方法 | コスト |
|---|---|---|
| 登録チャンネルの新着 | **チャンネルRSS**（`/feeds/videos.xml?channel_id=`）で新着IDを取得 | 0 |
| 動画詳細（長さ・ライブ判定） | `videos.list` を最大50件まとめて | 1 / 50件 |
| チャンネル情報 | `channels.list` | 1 |
| 過去動画の取得 | `playlistItems.list`（uploads プレイリスト） | 1 / 50件 |
| キーワード検索 | `search.list` | **100** → 結果を 6時間キャッシュ |

- `api_cache` に TTL 付きで保存し、同一リクエストはキャッシュから返す。
- `api_quota_log` に日次消費量を記録し、Settings に表示。80% 超で検索を確認制にする。
- 新着取得間隔は設定値（既定 30分）。起動直後は前回確認時刻から間隔を過ぎたチャンネルのみ。
- ショート判定: 長さ ≤ 180秒 を候補とし、`/shorts/{id}` の応答で確定（クォータ消費なし）。

---

## 5. AI ディレクター設計（v0.2.0 で接続層を先行実装）

- 接続先は 2 形式に集約: **Anthropic Messages API**（Claude）と **OpenAI 互換 Chat Completions**（Gemini / Groq / OpenRouter / OpenAI / Ollama / LM Studio / カスタム）。`src-tauri/src/ai/`
- フロントとは共通の `ChatMessage`（role: user / assistant / tool）でやり取りし、形式変換は Rust 側で行う。
- ツール非対応モデル（Ollama の一部など）はエラーを検知してツールなしで再送し、画面に注意を表示する。
- `<think>` ブロックは除去して表示する。
- 既定の接続先は Ollama（qwen3:8b）。API キー不要・回数制限なし・会話が PC 外に出ない。

### 以下は当初の Claude 前提の設計（Phase 6 で検索・再生系ツールを追加）

- Rust の `ai_chat` コマンドが Messages API を呼ぶ（キーはRust内のみ）。
- **ツール（許可リスト）**: `search_videos`, `search_channels`, `list_my_channels`, `get_queue`, `add_to_queue`, `reorder_queue`, `play_video`, `skip`, `start_radio`, `set_watch_later`, `get_watch_status`。
  - 削除系（チャンネル削除・履歴削除・キュー全消去）は **定義しない**。キューからの除去も「ユーザー確認後のみ」。
- ツール実行はフロントの `toolExecutor` が引数を検証して既存のストア／コマンドを呼ぶ。未知のツール名は拒否。
- 自動選局: 履歴・視聴状態・カテゴリーから候補を絞り（ローカル）、Claude には候補一覧から選ばせる（クォータとトークンの節約）。

---

## 6. 主要な技術リスクと対策

1. **YouTube 埋め込みのエラー153（Referer 必須化）**
   2025年以降、埋め込みプレイヤーは HTTP Referer を要求する。Tauri 本番ビルド（Windowsでは `http://tauri.localhost`）で Referer が送られるか Phase 2 で最初に検証する。
   - 対策A: iframe に `referrerpolicy="strict-origin-when-cross-origin"` を明示。
   - 対策B: だめなら `tauri-plugin-localhost` で `http://localhost:<port>` から配信する。
2. **バックグラウンド再生**: WebView2 は最小化時にタイマーを間引くことがある。再生位置保存は `onStateChange` 起点＋間引かれても問題ない設計にする。最小化時の音声停止が起きる場合は WebView2 の `--disable-background-timer-throttling` 引数で対処。
3. **クォータ枯渇**: 上記のRSS＋キャッシュで検索以外ほぼ消費しない設計。

---

## 7. 実装計画

| Phase | 内容 | 完了条件（動作確認） |
|---|---|---|
| **1 基本環境** | プロジェクト構築、Tauri↔React連携、DB作成とマイグレーション、デザイントークン、サイドバー、全画面の遷移、Settings（DB保存・APIキーの安全な保存）、ミニプレイヤーの枠 | 起動→各画面へ遷移できる／設定を変えて再起動しても保持／APIキーが資格情報マネージャーに入る |
| **2 YouTube** | Data API クライアント（Rust）、キャッシュ・クォータ記録、動画/チャンネル/ライブ/プレイリスト検索、IFrame Player 統合、エラー153検証 | Discoverで検索→クリックで再生できる |
| **3 チャンネル管理** | URL/ID/@handle/検索結果/再生中動画から登録、カテゴリーCRUD、メモ、RSS新着取得、チャンネル限定ラジオ（対象・除外・シャッフル） | 登録→再起動後も残る／カテゴリー指定ラジオが連続再生される |
| **4 視聴管理** | 再生位置の定期保存、状態自動判定、Watch Status 3タブ、フィルター、一括操作、続きから再生 | 途中で閉じて再起動→続きから再生 |
| **5 ラジオ** | 永続キュー（追加・削除・並べ替え・シャッフル・自動追加）、ミニプレイヤー全機能、リピート、表示サイズ切替、スリープタイマー、Library、History、Home | キューが再起動後も残り、自動で次へ進む |
| **6 Claude AI** | AI Director チャット、Tool Use、自然言語検索、自動選局 | 「落ち着いたラジオを流して」でキューが組まれて再生 |
| **7 仕上げ** | エラー処理の総点検、UI磨き込み、単体テスト（Rust: DB/判定ロジック、TS: ストア）、Windows インストーラー（NSIS/MSI） | `npm run tauri build` で .msi / .exe が生成される |

---

## 8. 開発・ビルド手順（Windows）

前提: Node.js 20+、Rust（stable, MSVC）、Visual Studio Build Tools（C++）、WebView2（Windows 11 は標準搭載）

```powershell
npm install
npm run tauri dev      # 開発起動
npm run tauri build    # インストーラー作成 → src-tauri/target/release/bundle/
```
