# Stream Player

好きなチャンネルと AI のおすすめを、途切れず流し続けるプレイヤー（Windows・iPhone・iPad）。

（旧名: Claude Radio）

「YouTubeを、自分だけのラジオ局に。」— Windows 向け YouTube ラジオアプリ（Tauri 2 + React + TypeScript + SQLite）

設計・DB・実装計画は [docs/DESIGN.md](docs/DESIGN.md) を参照してください。

## 現在の状態: v0.7.0

### v0.7.0（iPhone・iPad 対応と Google アカウントでの同期）
- 名前を「Stream Player」に変更（PC のデータや API キーはそのまま引き継ぎ）
- iPhone・iPad 用の Web 版（GitHub Pages）。Safari で開いて「ホーム画面に追加」するとアプリのように使える
  - スマホは下タブ・小さなプレイヤー、iPad 縦はアイコンだけのサイドバー
  - データは端末のブラウザの中（IndexedDB）に保存。API キーも端末の中だけ
- Google アカウントで PC・iPhone・iPad の間を同期（マイチャンネル・カテゴリー・視聴済み・途中の位置・履歴・お気に入り・プレイリスト・ラジオ局・AI の好みと会話・設定）
  - 保存先は Google ドライブのアプリ専用の見えない場所（drive.appdata）。API キーは同期しない
  - 消したものは「消した記録」で伝えるので、ほかの端末からよみがえらない

### 同期のしくみ（開発者向け）
- `src-tauri/src/db/migrations/0005_sync.sql`: uid・updated_at・削除の記録（トリガー）
- `src/features/sync/snapshot.ts`: 書き出し・まとめ・書き込み（PC と Web で共通）
- PC: `commands/sync.rs`（決まった表だけ読み書きできる窓口）、`commands/google.rs`（ブラウザでログイン・PKCE）
  - ビルド時に GitHub Secrets の `GOOGLE_DESKTOP_CLIENT_ID` / `GOOGLE_DESKTOP_CLIENT_SECRET` を組み込む
- Web: `src/web/`（Rust のコマンドと同じものを sql.js で実装）、ログインは Google Identity Services

## v0.6.0

### v0.6.0（AI がもっと賢く・ChatGPT 風の会話）
- AI があなたの視聴データ（再生履歴・聴いた長さ・時間帯・よく聴く／飛ばすチャンネル・カテゴリー・メモ・お気に入り）をまとめて理解
- 会話で話した好みを覚える（設定から確認・追加・削除できる）
- ホームの「AI のおすすめ」が理由つきに（例:「最近よく聴くチャンネルの新作です」）
- AI ディレクターを ChatGPT 風に: 会話の履歴一覧、返事が少しずつ表示、途中で停止、作り直し、書き直し、コピー、Markdown 表示
- AI に渡すデータはすべて設定でオン・オフでき、実際に渡している内容も確認できる

## v0.3.0

### v0.3.0 の追加（Phase 2〜5 ＋ AI ツール拡張）
- **見つける**: 動画・ライブ配信・チャンネル・プレイリスト検索、長さ・並び順の絞り込み、URL / @ハンドル / 動画 ID の貼り付けで直接開く、ジャンル別の急上昇、AI に聞く検索
- **再生**: 公式の埋め込みプレイヤー、ミニプレイヤーの全操作（シーク・シャッフル・リピート・速度・音量）、大きな表示 / 小さな表示、スリープタイマー、スペースキー・キーボードのメディアキー対応
- **再生キュー**: 追加・次に再生・削除・ドラッグで並べ替え・シャッフル・再生済みの管理（再起動後も保持）
- **視聴状態**: 10 秒ごとに再生位置を保存、続きから再生、視聴済みの自動判定（既定 90%）、3 タブ表示・フィルター・一括操作
- **マイチャンネル**: URL・ID・@ハンドル・検索結果・動画から登録、カテゴリー、メモ、ラジオ除外、新着の自動確認（RSS でクォータ節約）、過去動画の取得
- **ラジオ**: 登録チャンネル / カテゴリー / チャンネル / ジャンル / 検索 / AI 選局、カスタムラジオ局の保存、キューが減ると自動で補充、AI 自動選局（設定）
- **ライブラリ・履歴**: お気に入り、プレイリスト（YouTube から保存・自作・後で聴く）、日付ごとの再生履歴
- **ホーム**: 続きから再生・新着・未視聴・最近再生・お気に入り・AI のおすすめ
- **AI ディレクター**: YouTube 検索・再生・キュー追加・ラジオ開始・後で聴く・チャンネル登録などのツール（削除系は無し）

## v0.2.0（Phase 1 ＋ AI ディレクター）

### v0.2.0 の追加
- AI ディレクター: チャットでアプリを操作（音量・再生速度・表示サイズ・テーマ・画面切り替え）
- 対応する AI: **Ollama / LM Studio（PC 内で動作・無料）**、Claude、Gemini、Groq、OpenRouter、OpenAI、OpenAI 互換のカスタム接続先
- 設定画面から Ollama のモデルをダウンロード・切り替え、接続テスト
- AI が実行できる操作は許可リスト方式（削除系の操作は存在しない）
- 会話は SQLite に保存され、再起動後も続きから話せる

### Phase 1

- Tauri ⇄ React 連携、SQLite（全テーブル作成済み、マイグレーション機構あり）
- ダークテーマ中心のデザインシステム（ライト / システム追従も対応）
- サイドバーと全9画面の遷移（Ctrl + 1〜9 で切り替え）
- 設定画面: すべての設定項目が SQLite に保存され、再起動後も保持
- API キーは Windows の資格情報マネージャーに保存（DB・画面には平文を残さない）
- 常時表示のミニプレイヤー（音量・速度・表示サイズは設定と連動。再生は Phase 2）

## 必要なもの（Windows）

1. [Node.js](https://nodejs.org/) 20 以上
2. [Rust](https://www.rust-lang.org/tools/install)（`rustup` で stable / MSVC）
3. Visual Studio Build Tools の「C++ によるデスクトップ開発」
4. WebView2（Windows 10/11 は通常インストール済み）

## 起動とビルド

```powershell
npm install
npm run tauri dev      # 開発モードで起動（初回は Rust のビルドに数分かかります）
npm run tauri build    # インストーラー作成 → src-tauri\target\release\bundle\
```

`npm run dev` だけを実行してブラウザで開くと、UI 確認用のプレビューモードで動きます（データは保存されません）。

## データの場所

- データベース: `%APPDATA%\com.clauderadio.app\claude_radio.db`
- API キー: Windows 資格情報マネージャー →「Windows 資格情報」→ `com.clauderadio.app`

## テスト

```powershell
cd src-tauri
cargo test
```
