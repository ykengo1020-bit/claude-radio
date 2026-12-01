/**
 * Google 連携の設定。
 * Web 版の OAuth クライアント ID は公開してよい値（ブラウザに渡すもの）なのでここに置く。
 * デスクトップ版の ID は src-tauri 側でビルド時に組み込む。
 */
export const GOOGLE_WEB_CLIENT_ID: string =
  (import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID as string | undefined) ??
  "723412915486-b50voqjvkc4mal859logb6iknu861bh0.apps.googleusercontent.com";

export const GOOGLE_SCOPES =
  "openid email https://www.googleapis.com/auth/drive.appdata";

/** Google ドライブの「アプリ専用の見えないフォルダ」に置くファイル名 */
export const SYNC_FILE_NAME = "stream-player-sync.json.gz";

/** 自動で同期する間隔 */
export const AUTO_SYNC_INTERVAL_MS = 10 * 60_000;
