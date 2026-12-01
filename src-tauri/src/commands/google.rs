//! Google アカウントとの連携（デスクトップ版）。
//! 端末間の同期のために、Google ドライブの「アプリ専用の見えないフォルダ」（drive.appdata）だけを使う。
//! ログインは既定のブラウザで行い（PKCE + ループバック）、更新用トークンは OS の資格情報ストアに保存する。
//! フロントエンドに渡すのは 1 時間で切れるアクセストークンだけ。

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::error::{AppError, AppResult};

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";
const SCOPES: &str = "openid email https://www.googleapis.com/auth/drive.appdata";
const KEYRING_SERVICE: &str = "com.clauderadio.app";
const KEYRING_ACCOUNT: &str = "google_sync";

/// ビルド時に GitHub Actions の Secrets から埋め込む（デスクトップアプリ用の OAuth クライアント）
const CLIENT_ID: Option<&str> = option_env!("GOOGLE_DESKTOP_CLIENT_ID");
const CLIENT_SECRET: Option<&str> = option_env!("GOOGLE_DESKTOP_CLIENT_SECRET");

static TOKEN: Mutex<Option<(String, Instant)>> = Mutex::new(None);

#[derive(Serialize, Deserialize)]
struct Stored {
    refresh_token: String,
    email: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GoogleStatus {
    pub available: bool,
    pub connected: bool,
    pub email: Option<String>,
}

fn client() -> AppResult<(&'static str, &'static str)> {
    match (CLIENT_ID, CLIENT_SECRET) {
        (Some(id), Some(secret)) if !id.is_empty() => Ok((id, secret)),
        _ => Err(AppError::Validation("このビルドでは Google 連携が使えません（ログイン用の ID が組み込まれていません）".into())),
    }
}

fn entry() -> AppResult<keyring::Entry> {
    Ok(keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT)?)
}

fn load() -> AppResult<Option<Stored>> {
    match entry()?.get_password() {
        Ok(v) => Ok(serde_json::from_str(&v).ok()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

fn save(s: &Stored) -> AppResult<()> {
    entry()?.set_password(&serde_json::to_string(s)?)?;
    Ok(())
}

fn forget() {
    if let Ok(e) = entry() {
        let _ = e.delete_credential();
    }
    if let Ok(mut t) = TOKEN.lock() {
        *t = None;
    }
}

fn random_b64(n: usize) -> AppResult<String> {
    let mut buf = vec![0u8; n];
    getrandom::fill(&mut buf).map_err(|e| AppError::Internal(e.to_string()))?;
    Ok(URL_SAFE_NO_PAD.encode(buf))
}

fn email_from_id_token(id_token: &str) -> Option<String> {
    let payload = id_token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let v: Value = serde_json::from_slice(&bytes).ok()?;
    v["email"].as_str().map(String::from)
}

fn http() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))
}

fn token_error(body: &str) -> AppError {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    match v["error"].as_str() {
        Some("invalid_grant") => AppError::Api("Google との連携が切れました。設定画面からもう一度連携してください".into()),
        Some(e) => AppError::Api(format!("Google にログインできませんでした（{e}）")),
        None => AppError::Api("Google にログインできませんでした".into()),
    }
}

/// ブラウザで Google にログインしてもらい、連携する（最大 5 分待つ）
#[tauri::command]
pub async fn google_sign_in(app: AppHandle) -> AppResult<GoogleStatus> {
    let (client_id, client_secret) = client()?;
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let redirect = format!("http://127.0.0.1:{port}");
    let verifier = random_b64(48)?;
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let state = random_b64(16)?;

    let mut url = reqwest::Url::parse(AUTH_URL).map_err(|e| AppError::Internal(e.to_string()))?;
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("redirect_uri", &redirect)
        .append_pair("response_type", "code")
        .append_pair("scope", SCOPES)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "S256")
        .append_pair("state", &state)
        .append_pair("access_type", "offline")
        .append_pair("prompt", "consent");
    app.opener().open_url(url.as_str(), None::<&str>).map_err(|e| AppError::Internal(e.to_string()))?;

    let expected = state.clone();
    let code = tauri::async_runtime::spawn_blocking(move || wait_for_code(listener, &expected))
        .await
        .map_err(|e| AppError::Internal(e.to_string()))??;

    let res = http()?
        .post(TOKEN_URL)
        .form(&[
            ("code", code.as_str()),
            ("client_id", client_id),
            ("client_secret", client_secret),
            ("redirect_uri", redirect.as_str()),
            ("grant_type", "authorization_code"),
            ("code_verifier", verifier.as_str()),
        ])
        .send()
        .await
        .map_err(|e| AppError::Api(format!("Google に接続できません: {e}")))?;
    let status = res.status();
    let body = res.text().await.map_err(|e| AppError::Api(e.to_string()))?;
    if !status.is_success() {
        return Err(token_error(&body));
    }
    let v: Value = serde_json::from_str(&body)?;
    let refresh = v["refresh_token"]
        .as_str()
        .ok_or_else(|| AppError::Api("Google から更新用のトークンが返されませんでした。もう一度お試しください".into()))?;
    let email = v["id_token"].as_str().and_then(email_from_id_token);
    save(&Stored { refresh_token: refresh.to_string(), email: email.clone() })?;
    if let (Some(at), Some(exp)) = (v["access_token"].as_str(), v["expires_in"].as_u64()) {
        if let Ok(mut t) = TOKEN.lock() {
            *t = Some((at.to_string(), Instant::now() + Duration::from_secs(exp.saturating_sub(60))));
        }
    }
    Ok(GoogleStatus { available: true, connected: true, email })
}

fn wait_for_code(listener: TcpListener, expected_state: &str) -> AppResult<String> {
    listener.set_nonblocking(true)?;
    let deadline = Instant::now() + Duration::from_secs(300);
    loop {
        match listener.accept() {
            Ok((mut stream, _)) => {
                stream.set_nonblocking(false)?;
                stream.set_read_timeout(Some(Duration::from_secs(10)))?;
                let mut line = String::new();
                BufReader::new(&stream).read_line(&mut line)?;
                let path = line.split_whitespace().nth(1).unwrap_or("/");
                let url = reqwest::Url::parse(&format!("http://127.0.0.1{path}")).map_err(|e| AppError::Internal(e.to_string()))?;
                let get = |k: &str| url.query_pairs().find(|(n, _)| n == k).map(|(_, v)| v.into_owned());
                let (ok, message) = match (get("code"), get("state"), get("error")) {
                    (Some(c), Some(s), _) if s == expected_state => (Some(c), "連携できました。このタブを閉じて Stream Player に戻ってください。"),
                    (_, _, Some(_)) => (None, "連携がキャンセルされました。このタブを閉じてください。"),
                    _ => (None, "正しくない応答です。このタブを閉じて、アプリからもう一度お試しください。"),
                };
                let html = format!(
                    "<!doctype html><meta charset=utf-8><title>Stream Player</title><body style=\"font-family:sans-serif;background:#0b0b0e;color:#eee;display:grid;place-items:center;height:100vh\"><p>{message}</p></body>"
                );
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{html}",
                    html.len()
                );
                if path.starts_with("/favicon") {
                    continue;
                }
                return ok.ok_or_else(|| AppError::Validation("Google との連携がキャンセルされました".into()));
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                if Instant::now() > deadline {
                    return Err(AppError::Validation("時間内にログインが完了しませんでした".into()));
                }
                std::thread::sleep(Duration::from_millis(200));
            }
            Err(e) => return Err(e.into()),
        }
    }
}

#[tauri::command]
pub fn google_status() -> GoogleStatus {
    let available = client().is_ok();
    match load() {
        Ok(Some(s)) => GoogleStatus { available, connected: true, email: s.email },
        _ => GoogleStatus { available, connected: false, email: None },
    }
}

/// 同期のための短期間のアクセストークン（drive.appdata と email だけ）
#[tauri::command]
pub async fn google_access_token() -> AppResult<String> {
    if let Ok(t) = TOKEN.lock() {
        if let Some((tok, exp)) = t.as_ref() {
            if Instant::now() < *exp {
                return Ok(tok.clone());
            }
        }
    }
    let (client_id, client_secret) = client()?;
    let stored = load()?.ok_or_else(|| AppError::Validation("Google アカウントと連携していません".into()))?;
    let res = http()?
        .post(TOKEN_URL)
        .form(&[
            ("client_id", client_id),
            ("client_secret", client_secret),
            ("refresh_token", stored.refresh_token.as_str()),
            ("grant_type", "refresh_token"),
        ])
        .send()
        .await
        .map_err(|e| AppError::Api(format!("Google に接続できません: {e}")))?;
    let status = res.status();
    let body = res.text().await.map_err(|e| AppError::Api(e.to_string()))?;
    if !status.is_success() {
        let err = token_error(&body);
        if body.contains("invalid_grant") {
            forget();
        }
        return Err(err);
    }
    let v: Value = serde_json::from_str(&body)?;
    let tok = v["access_token"].as_str().ok_or_else(|| AppError::Api("Google から空の応答が返されました".into()))?.to_string();
    let exp = v["expires_in"].as_u64().unwrap_or(3600);
    if let Ok(mut t) = TOKEN.lock() {
        *t = Some((tok.clone(), Instant::now() + Duration::from_secs(exp.saturating_sub(60))));
    }
    Ok(tok)
}

/// 連携を解除する（Google 側の許可も取り消す）。ドライブ上の同期データは残る
#[tauri::command]
pub async fn google_sign_out() -> AppResult<()> {
    if let Ok(Some(s)) = load() {
        let _ = http()?.post(REVOKE_URL).form(&[("token", s.refresh_token.as_str())]).send().await;
    }
    forget();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_email_from_id_token() {
        let payload = URL_SAFE_NO_PAD.encode(br#"{"email":"a@example.com"}"#);
        assert_eq!(email_from_id_token(&format!("x.{payload}.y")).as_deref(), Some("a@example.com"));
        assert_eq!(email_from_id_token("garbage"), None);
    }
}
