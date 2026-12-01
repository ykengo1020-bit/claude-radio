# Claude Radio

「YouTubeを、自分だけのラジオ局に。」— Windows 向け YouTube ラジオアプリ（Tauri 2 + React + TypeScript + SQLite）

設計・DB・実装計画は [docs/DESIGN.md](docs/DESIGN.md) を参照してください。

## 現在の状態: v0.2.0（Phase 1 ＋ AI ディレクター）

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
