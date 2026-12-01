//! AI ディレクターの接続層。
//!
//! 接続先の API 形式は 2 種類だけ:
//! - Anthropic Messages API（Claude）
//! - OpenAI 互換 Chat Completions API（Gemini / Groq / OpenRouter / OpenAI / Ollama / LM Studio / カスタム）
//!
//! フロントエンドとは共通の `ChatMessage` 形式でやり取りし、各形式への変換はここで行う。
//! API キーは Rust 内で資格情報ストアから読み、フロントエンドには渡さない。

mod anthropic;
pub mod ollama;
mod openai;
pub mod store;
pub mod stream;

use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::secrets::{self, SecretKind};
use crate::settings::AppSettings;

// ── 共通メッセージ形式 ────────────────────────────────────

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
    /// ツール実行結果
    Tool,
}

impl Role {
    pub fn as_str(self) -> &'static str {
        match self {
            Role::User => "user",
            Role::Assistant => "assistant",
            Role::Tool => "tool",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub arguments: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    pub role: Role,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<ToolCall>,
    /// role = tool のとき、対応するツール呼び出しの id
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDef {
    pub name: String,
    pub description: String,
    /// JSON Schema
    pub parameters: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatRequest {
    pub system: String,
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub tools: Vec<ToolDef>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatResponse {
    pub message: ChatMessage,
    pub provider: String,
    pub model: String,
    /// モデルがツールに対応しておらず、ツールなしで答えた
    pub tools_unsupported: bool,
    /// 利用者が途中で止めた
    #[serde(default)]
    pub cancelled: bool,
}

// ── 接続先の定義 ──────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApiKind {
    Anthropic,
    OpenAi,
}

pub struct ProviderDef {
    pub id: &'static str,
    pub kind: ApiKind,
    /// 固定の接続先（ローカル系・カスタムは設定から決まるので None）
    pub base_url: Option<&'static str>,
    pub default_model: &'static str,
    /// None ならキー不要（ローカル）
    pub secret: Option<SecretKind>,
    /// キーが無くても動く（カスタム接続先）
    pub key_optional: bool,
}

pub const PROVIDERS: &[ProviderDef] = &[
    ProviderDef { id: "ollama", kind: ApiKind::OpenAi, base_url: None, default_model: "qwen3:8b", secret: None, key_optional: true },
    ProviderDef { id: "lmstudio", kind: ApiKind::OpenAi, base_url: None, default_model: "", secret: None, key_optional: true },
    ProviderDef { id: "claude", kind: ApiKind::Anthropic, base_url: Some("https://api.anthropic.com/v1"), default_model: "claude-haiku-5-5", secret: Some(SecretKind::Claude), key_optional: false },
    ProviderDef { id: "gemini", kind: ApiKind::OpenAi, base_url: Some("https://generativelanguage.googleapis.com/v1beta/openai"), default_model: "gemini-flash-latest", secret: Some(SecretKind::Gemini), key_optional: false },
    ProviderDef { id: "groq", kind: ApiKind::OpenAi, base_url: Some("https://api.groq.com/openai/v1"), default_model: "openai/gpt-oss-120b", secret: Some(SecretKind::Groq), key_optional: false },
    ProviderDef { id: "openrouter", kind: ApiKind::OpenAi, base_url: Some("https://openrouter.ai/api/v1"), default_model: "openrouter/free", secret: Some(SecretKind::Openrouter), key_optional: false },
    ProviderDef { id: "openai", kind: ApiKind::OpenAi, base_url: Some("https://api.openai.com/v1"), default_model: "gpt-5-mini", secret: Some(SecretKind::Openai), key_optional: false },
    ProviderDef { id: "custom", kind: ApiKind::OpenAi, base_url: None, default_model: "", secret: Some(SecretKind::Custom), key_optional: true },
];

pub fn provider_def(id: &str) -> Option<&'static ProviderDef> {
    PROVIDERS.iter().find(|p| p.id == id)
}

/// 実際に接続するための情報
pub struct Resolved {
    pub def: &'static ProviderDef,
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
}

pub fn resolve(settings: &AppSettings, provider_id: Option<&str>) -> AppResult<Resolved> {
    let id = provider_id.unwrap_or(&settings.ai_provider);
    let def = provider_def(id).ok_or_else(|| AppError::Validation(format!("不明な接続先です: {id}")))?;

    let base_url = match def.id {
        "ollama" => format!("{}/v1", settings.ollama_url.trim_end_matches('/')),
        "lmstudio" => format!("{}/v1", settings.lmstudio_url.trim_end_matches('/')),
        "custom" => {
            if settings.custom_base_url.is_empty() {
                return Err(AppError::Validation("カスタム接続先のアドレスを設定してください".into()));
            }
            settings.custom_base_url.trim_end_matches('/').to_string()
        }
        _ => def.base_url.unwrap_or_default().to_string(),
    };

    let model = settings
        .ai_models
        .get(def.id)
        .filter(|m| !m.trim().is_empty())
        .cloned()
        .unwrap_or_else(|| def.default_model.to_string());

    let api_key = match def.secret {
        None => None,
        Some(kind) if def.key_optional => secrets::get(kind)?,
        Some(kind) => Some(secrets::require(kind)?),
    };

    Ok(Resolved { def, base_url, model, api_key })
}

// ── HTTP ─────────────────────────────────────────────────

pub fn http() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        // ローカル AI は初回のモデル読み込みに時間がかかる
        .timeout(Duration::from_secs(300))
        .user_agent(concat!("StreamPlayer/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))
}

/// 通信エラーを利用者向けの日本語にする
pub fn network_error(e: reqwest::Error, r: &Resolved) -> AppError {
    let local = matches!(r.def.id, "ollama" | "lmstudio");
    if e.is_connect() && local {
        let app = if r.def.id == "ollama" { "Ollama" } else { "LM Studio" };
        return AppError::Api(format!("{app} に接続できません。{app} が起動しているか確認してください"));
    }
    if e.is_timeout() {
        return AppError::Api("AI の応答がタイムアウトしました。しばらくしてからもう一度お試しください".into());
    }
    if e.is_connect() {
        return AppError::Api("AI サーバーに接続できません。インターネット接続を確認してください".into());
    }
    AppError::Api(format!("AI との通信に失敗しました: {e}"))
}

/// HTTP エラー応答を利用者向けの日本語にする
pub fn status_error(status: reqwest::StatusCode, body: &str, r: &Resolved) -> AppError {
    let detail = extract_error_message(body);
    let msg = match status.as_u16() {
        400 if detail.to_lowercase().contains("model") => format!("モデル「{}」を使えません", r.model),
        401 | 403 => "API キーが正しくないか、この機能を使う権限がありません".to_string(),
        402 => "クレジット残高が足りません".to_string(),
        404 => format!("モデル「{}」が見つかりません。モデル名を確認してください", r.model),
        429 => "利用回数の上限に達しました。しばらく待つか、別の接続先に切り替えてください".to_string(),
        500..=599 => "AI サーバー側でエラーが発生しました。しばらくしてからもう一度お試しください".to_string(),
        _ => format!("AI からエラーが返されました（{status}）"),
    };
    if detail.is_empty() {
        AppError::Api(msg)
    } else {
        AppError::Api(format!("{msg}\n詳細: {}", truncate(&detail, 300)))
    }
}

fn extract_error_message(body: &str) -> String {
    let Ok(v) = serde_json::from_str::<Value>(body) else {
        return truncate(body.trim(), 300);
    };
    let candidates = [
        v.pointer("/error/message"),
        v.pointer("/error"),
        v.pointer("/message"),
        v.pointer("/0/error/message"),
    ];
    let found = candidates.into_iter().flatten().find_map(|x| x.as_str().map(str::to_string));
    found.unwrap_or_default()
}

fn truncate(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(max).collect::<String>())
    }
}

/// モデルの「考え中」部分（<think>…</think>）を取り除く
pub fn strip_thinking(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("<think>") {
        out.push_str(&rest[..start]);
        match rest[start..].find("</think>") {
            Some(end) => rest = &rest[start + end + "</think>".len()..],
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);
    out.trim().to_string()
}

pub fn new_call_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    format!("call_{}_{}", chrono::Utc::now().timestamp_millis(), N.fetch_add(1, Ordering::Relaxed))
}

// ── 公開操作 ──────────────────────────────────────────────

pub async fn chat(r: &Resolved, req: &ChatRequest) -> AppResult<ChatResponse> {
    if r.model.trim().is_empty() {
        return Err(AppError::Validation("モデルを選んでください（設定 → AI）".into()));
    }
    let (message, tools_unsupported) = match r.def.kind {
        ApiKind::Anthropic => (anthropic::chat(r, req).await?, false),
        ApiKind::OpenAi => openai::chat(r, req).await?,
    };
    Ok(ChatResponse { message, provider: r.def.id.to_string(), model: r.model.clone(), tools_unsupported, cancelled: false })
}

pub async fn list_models(r: &Resolved) -> AppResult<Vec<String>> {
    let url = format!("{}/models", r.base_url);
    let mut req = http()?.get(&url);
    req = match r.def.kind {
        ApiKind::Anthropic => req
            .header("x-api-key", r.api_key.as_deref().unwrap_or_default())
            .header("anthropic-version", anthropic::VERSION),
        ApiKind::OpenAi => match &r.api_key {
            Some(k) => req.bearer_auth(k),
            None => req,
        },
    };
    let res = req.send().await.map_err(|e| network_error(e, r))?;
    let status = res.status();
    let body = res.text().await.map_err(|e| network_error(e, r))?;
    if !status.is_success() {
        return Err(status_error(status, &body, r));
    }
    let v: Value = serde_json::from_str(&body)?;
    let mut ids: Vec<String> = v["data"]
        .as_array()
        .map(|a| a.iter().filter_map(|m| m["id"].as_str().map(|s| s.trim_start_matches("models/").to_string())).collect())
        .unwrap_or_default();
    ids.sort();
    ids.dedup();
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_think_blocks() {
        assert_eq!(strip_thinking("<think>hmm</think>こんにちは"), "こんにちは");
        assert_eq!(strip_thinking("a<think>x</think>b<think>y</think>c"), "abc");
        assert_eq!(strip_thinking("<think>unterminated"), "");
        assert_eq!(strip_thinking("普通の文"), "普通の文");
    }

    #[test]
    fn every_provider_resolves_without_key_for_local() {
        let s = AppSettings::default();
        let r = resolve(&s, Some("ollama")).unwrap();
        assert_eq!(r.base_url, "http://localhost:11434/v1");
        assert_eq!(r.model, "qwen3:8b");
        assert!(r.api_key.is_none());
    }

    #[test]
    fn extracts_error_messages() {
        assert_eq!(extract_error_message(r#"{"error":{"message":"bad key"}}"#), "bad key");
        assert_eq!(extract_error_message(r#"{"error":"model not found"}"#), "model not found");
        assert_eq!(extract_error_message("plain"), "plain");
    }
}

/// 実サーバー（またはテスト用の偽サーバー）に対する結合テスト。
/// `MOCK_AI_URL=http://127.0.0.1:18080 cargo test -- --ignored` で実行する。
#[cfg(test)]
mod integration {
    use super::*;
    use serde_json::json;

    fn local(url: &str, model: &str) -> Resolved {
        Resolved { def: provider_def("ollama").unwrap(), base_url: format!("{url}/v1"), model: model.into(), api_key: None }
    }

    fn user(text: &str) -> ChatMessage {
        ChatMessage { role: Role::User, content: text.into(), tool_calls: vec![], tool_call_id: None, tool_name: None }
    }

    fn tools() -> Vec<ToolDef> {
        vec![ToolDef { name: "set_volume".into(), description: "音量".into(), parameters: json!({"type":"object","properties":{"volume":{"type":"integer"}}}) }]
    }

    #[tokio::test]
    #[ignore]
    async fn openai_compatible_tool_roundtrip() {
        let url = std::env::var("MOCK_AI_URL").unwrap();
        let r = local(&url, "qwen3:8b");
        let mut req = ChatRequest { system: "test".into(), messages: vec![user("音量下げて")], tools: tools() };
        let first = chat(&r, &req).await.unwrap();
        assert_eq!(first.message.content, "", "think block should be stripped");
        assert_eq!(first.message.tool_calls[0].arguments["volume"], 30);
        req.messages.push(first.message.clone());
        req.messages.push(ChatMessage {
            role: Role::Tool,
            content: "{\"ok\":true}".into(),
            tool_calls: vec![],
            tool_call_id: Some(first.message.tool_calls[0].id.clone()),
            tool_name: Some("set_volume".into()),
        });
        let second = chat(&r, &req).await.unwrap();
        assert_eq!(second.message.content, "音量を30にしました！");
        assert_eq!(list_models(&r).await.unwrap(), vec!["gemma:2b", "qwen3:8b"]);
    }

    #[tokio::test]
    #[ignore]
    async fn falls_back_when_model_has_no_tools() {
        let url = std::env::var("MOCK_AI_URL").unwrap();
        let r = local(&url, "gemma:2b");
        let res = chat(&r, &ChatRequest { system: "t".into(), messages: vec![user("hi")], tools: tools() }).await.unwrap();
        assert!(res.tools_unsupported);
        assert_eq!(res.message.content, "こんにちは！");
    }

    #[tokio::test]
    #[ignore]
    async fn anthropic_tool_roundtrip() {
        let url = std::env::var("MOCK_AI_URL").unwrap();
        let r = Resolved { def: provider_def("claude").unwrap(), base_url: url, model: "claude-haiku-5-5".into(), api_key: Some("k".into()) };
        let mut req = ChatRequest { system: "t".into(), messages: vec![user("音量")], tools: tools() };
        let first = chat(&r, &req).await.unwrap();
        assert_eq!(first.message.tool_calls[0].name, "set_volume");
        req.messages.push(first.message.clone());
        req.messages.push(ChatMessage { role: Role::Tool, content: "ok".into(), tool_calls: vec![], tool_call_id: Some("tu1".into()), tool_name: None });
        assert_eq!(chat(&r, &req).await.unwrap().message.content, "Claude: 完了");
    }

    #[tokio::test]
    #[ignore]
    async fn ollama_status_and_unreachable_error() {
        let url = std::env::var("MOCK_AI_URL").unwrap();
        let s = ollama::status(&url).await.unwrap();
        assert!(s.running);
        assert_eq!(s.models[0].name, "qwen3:8b");
        let down = ollama::status("http://127.0.0.1:1").await.unwrap();
        assert!(!down.running);
        let err = chat(&local("http://127.0.0.1:1", "x"), &ChatRequest { system: "t".into(), messages: vec![user("a")], tools: vec![] })
            .await
            .unwrap_err();
        assert!(err.to_string().contains("Ollama に接続できません"), "{err}");
    }
}
