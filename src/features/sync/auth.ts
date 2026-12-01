/**
 * Google アカウントとの連携。
 * - デスクトップ版: Rust 側が既定のブラウザでログインし、更新用トークンを資格情報ストアに保存する
 * - Web 版: Google のログイン画面（Google Identity Services）で 1 時間有効なアクセストークンをもらう
 */
import { AppError } from "@/lib/errors";
import { ipc, isTauri, type GoogleStatus } from "@/lib/ipc";
import { GOOGLE_SCOPES, GOOGLE_WEB_CLIENT_ID } from "./config";

const WEB_KEY = "stream-player-google";

interface WebState {
  email: string | null;
  token: string | null;
  expiresAt: number;
}

function webState(): WebState | null {
  try {
    const raw = localStorage.getItem(WEB_KEY);
    return raw ? (JSON.parse(raw) as WebState) : null;
  } catch {
    return null;
  }
}

function saveWebState(s: WebState | null) {
  try {
    if (s) localStorage.setItem(WEB_KEY, JSON.stringify(s));
    else localStorage.removeItem(WEB_KEY);
  } catch {
    /* プライベートブラウズなど */
  }
}

// ── Google Identity Services（Web 版） ─────────────────

interface TokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}
interface TokenClient {
  requestAccessToken: (o?: { prompt?: string; login_hint?: string }) => void;
}
interface Gis {
  accounts: {
    oauth2: {
      initTokenClient: (o: {
        client_id: string;
        scope: string;
        callback: (r: TokenResponse) => void;
        error_callback?: (e: { type: string; message?: string }) => void;
      }) => TokenClient;
      revoke: (token: string, done?: () => void) => void;
    };
  };
}

let gisPromise: Promise<Gis> | null = null;
function loadGis(): Promise<Gis> {
  const w = window as unknown as { google?: Gis };
  if (w.google?.accounts?.oauth2) return Promise.resolve(w.google);
  gisPromise ??= new Promise<Gis>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () =>
      w.google
        ? resolve(w.google)
        : reject(
            new AppError("api", "Google のログイン画面を読み込めませんでした"),
          );
    s.onerror = () => {
      gisPromise = null;
      reject(
        new AppError(
          "api",
          "Google のログイン画面を読み込めませんでした。インターネット接続を確認してください",
        ),
      );
    };
    document.head.appendChild(s);
  });
  return gisPromise;
}

/** Google の画面を出してトークンをもらう（ボタンを押したときなど、利用者の操作から呼ぶ） */
async function webRequestToken(prompt: "consent" | ""): Promise<WebState> {
  if (!GOOGLE_WEB_CLIENT_ID)
    throw new AppError(
      "validation",
      "この Web 版では Google 連携の準備ができていません",
    );
  const gis = await loadGis();
  const res = await new Promise<TokenResponse>((resolve, reject) => {
    const client = gis.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_WEB_CLIENT_ID,
      scope: GOOGLE_SCOPES,
      callback: resolve,
      error_callback: (e) =>
        reject(
          new AppError(
            "auth",
            e.type === "popup_closed"
              ? "Google の画面が閉じられました"
              : e.type === "popup_failed_to_open"
                ? "Google の画面を開けませんでした（ポップアップを許可してください）"
                : "Google と連携できませんでした",
          ),
        ),
    });
    const prev = webState();
    client.requestAccessToken({ prompt, login_hint: prev?.email ?? undefined });
  });
  if (!res.access_token)
    throw new AppError(
      "auth",
      res.error === "access_denied"
        ? "Google との連携が許可されませんでした"
        : "Google と連携できませんでした",
    );
  let email = webState()?.email ?? null;
  try {
    const u = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { authorization: `Bearer ${res.access_token}` },
    });
    if (u.ok) email = ((await u.json()) as { email?: string }).email ?? email;
  } catch {
    /* メールアドレスが分からなくても同期はできる */
  }
  const st: WebState = {
    email,
    token: res.access_token,
    expiresAt: Date.now() + ((res.expires_in ?? 3600) - 120) * 1000,
  };
  saveWebState(st);
  return st;
}

// ── 共通の入口 ────────────────────────────────────────

export class NeedsTapError extends AppError {
  constructor() {
    super(
      "needs_tap",
      "同期するには「今すぐ同期」を押してください（Google の確認が必要です）",
    );
  }
}

export async function status(): Promise<GoogleStatus> {
  if (isTauri()) return ipc.googleStatus();
  const s = webState();
  return {
    available: !!GOOGLE_WEB_CLIENT_ID,
    connected: !!s,
    email: s?.email ?? null,
  };
}

export async function signIn(): Promise<GoogleStatus> {
  if (isTauri()) return ipc.googleSignIn();
  const s = await webRequestToken("consent");
  return { available: true, connected: true, email: s.email };
}

/**
 * 同期に使うアクセストークン。
 * Web 版で期限が切れているときは、interactive（利用者が押した）なら Google に聞き直し、そうでなければ NeedsTapError
 */
export async function accessToken(interactive: boolean): Promise<string> {
  if (isTauri()) return ipc.googleAccessToken();
  const s = webState();
  if (!s)
    throw new AppError("validation", "Google アカウントと連携していません");
  if (s.token && Date.now() < s.expiresAt) return s.token;
  if (!interactive) throw new NeedsTapError();
  return (await webRequestToken("")).token!;
}

/** トークンが使えなかったとき（取り消されたなど）に捨てる */
export function dropToken() {
  if (isTauri()) return;
  const s = webState();
  if (s) saveWebState({ ...s, token: null, expiresAt: 0 });
}

export async function signOut(): Promise<void> {
  if (isTauri()) return ipc.googleSignOut();
  const s = webState();
  saveWebState(null);
  if (s?.token) {
    try {
      (await loadGis()).accounts.oauth2.revoke(s.token);
    } catch {
      /* 取り消しに失敗しても、この端末からは消えている */
    }
  }
}
