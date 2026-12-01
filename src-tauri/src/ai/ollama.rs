//! Ollama 専用の補助機能（起動確認・インストール済みモデル一覧・モデルのダウンロード）

use futures_util::StreamExt;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};

use super::http;
use crate::error::{AppError, AppResult};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaModel {
    pub name: String,
    pub size_bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OllamaStatus {
    pub running: bool,
    pub version: Option<String>,
    pub models: Vec<OllamaModel>,
}

pub async fn status(base: &str) -> AppResult<OllamaStatus> {
    let base = base.trim_end_matches('/');
    let client = http()?;
    let version = match client.get(format!("{base}/api/version")).send().await {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.ok().and_then(|v| v["version"].as_str().map(String::from)),
        _ => return Ok(OllamaStatus { running: false, version: None, models: vec![] }),
    };
    let tags: Value = client
        .get(format!("{base}/api/tags"))
        .send()
        .await
        .map_err(|e| AppError::Api(format!("Ollama からモデル一覧を取得できません: {e}")))?
        .json()
        .await
        .map_err(|e| AppError::Api(format!("Ollama の応答を読めません: {e}")))?;
    let models = tags["models"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| Some(OllamaModel { name: m["name"].as_str()?.to_string(), size_bytes: m["size"].as_u64().unwrap_or(0) }))
        .collect();
    Ok(OllamaStatus { running: true, version, models })
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PullProgress {
    pub model: String,
    pub status: String,
    pub completed: Option<u64>,
    pub total: Option<u64>,
    pub done: bool,
}

pub const PULL_EVENT: &str = "ollama-pull-progress";

/// モデルをダウンロードし、進捗を PULL_EVENT で通知する
pub async fn pull(app: &AppHandle, base: &str, model: &str) -> AppResult<()> {
    let model = model.trim();
    if model.is_empty() || model.len() > 200 || model.chars().any(char::is_whitespace) {
        return Err(AppError::Validation("モデル名が正しくありません".into()));
    }
    let res = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(10))
        .build()
        .map_err(|e| AppError::Internal(e.to_string()))?
        .post(format!("{}/api/pull", base.trim_end_matches('/')))
        .json(&json!({ "model": model, "stream": true }))
        .send()
        .await
        .map_err(|_| AppError::Api("Ollama に接続できません。Ollama が起動しているか確認してください".into()))?;
    if !res.status().is_success() {
        return Err(AppError::Api(format!("モデルのダウンロードを開始できません（{}）", res.status())));
    }

    let emit = |status: &str, completed, total, done| {
        let _ = app.emit(
            PULL_EVENT,
            PullProgress { model: model.to_string(), status: status.to_string(), completed, total, done },
        );
    };

    let mut stream = res.bytes_stream();
    let mut buf = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| AppError::Api(format!("ダウンロード中に接続が切れました: {e}")))?;
        buf.extend_from_slice(&chunk);
        while let Some(pos) = buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = buf.drain(..=pos).collect();
            let Ok(v) = serde_json::from_slice::<Value>(&line) else { continue };
            if let Some(err) = v["error"].as_str() {
                emit(err, None, None, true);
                return Err(AppError::Api(format!("モデルをダウンロードできません: {err}")));
            }
            emit(
                v["status"].as_str().unwrap_or_default(),
                v["completed"].as_u64(),
                v["total"].as_u64(),
                false,
            );
        }
    }
    emit("success", None, None, true);
    Ok(())
}
