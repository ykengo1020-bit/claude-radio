use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::ai::{self, ollama, store, ChatMessage, ChatRequest, ChatResponse};
use crate::error::AppResult;
use crate::settings;
use crate::state::AppState;

fn current_settings(state: &AppState) -> AppResult<settings::AppSettings> {
    settings::load(&*state.db()?)
}

/// 1 往復分の応答を返す。ツール実行はフロントエンドが許可リストに従って行う。
#[tauri::command]
pub async fn ai_chat(
    state: State<'_, AppState>,
    request: ChatRequest,
    provider: Option<String>,
) -> AppResult<ChatResponse> {
    let s = current_settings(&state)?;
    let r = ai::resolve(&s, provider.as_deref())?;
    ai::chat(&r, &request).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub reply: String,
    pub model: String,
    pub elapsed_ms: u128,
}

#[tauri::command]
pub async fn ai_test(state: State<'_, AppState>, provider: Option<String>) -> AppResult<TestResult> {
    let s = current_settings(&state)?;
    let r = ai::resolve(&s, provider.as_deref())?;
    let started = Instant::now();
    let res = ai::chat(
        &r,
        &ChatRequest {
            system: "あなたは接続テスト用のアシスタントです。日本語でごく短く答えてください。".into(),
            messages: vec![ChatMessage {
                role: ai::Role::User,
                content: "こんにちは。一言で返事してください。".into(),
                tool_calls: vec![],
                tool_call_id: None,
                tool_name: None,
            }],
            tools: vec![],
        },
    )
    .await?;
    Ok(TestResult { reply: res.message.content, model: res.model, elapsed_ms: started.elapsed().as_millis() })
}

#[tauri::command]
pub async fn ai_list_models(state: State<'_, AppState>, provider: Option<String>) -> AppResult<Vec<String>> {
    let s = current_settings(&state)?;
    let r = ai::resolve(&s, provider.as_deref())?;
    ai::list_models(&r).await
}

#[tauri::command]
pub async fn ollama_status(state: State<'_, AppState>) -> AppResult<ollama::OllamaStatus> {
    let url = current_settings(&state)?.ollama_url;
    ollama::status(&url).await
}

#[tauri::command]
pub async fn ollama_pull(app: AppHandle, state: State<'_, AppState>, model: String) -> AppResult<()> {
    let url = current_settings(&state)?.ollama_url;
    ollama::pull(&app, &url, &model).await
}

#[tauri::command]
pub fn ai_get_conversation(state: State<'_, AppState>) -> AppResult<store::Conversation> {
    store::active(&*state.db()?)
}

#[tauri::command]
pub fn ai_new_conversation(state: State<'_, AppState>) -> AppResult<store::Conversation> {
    let conn = state.db()?;
    let id = store::create(&conn)?;
    Ok(store::Conversation { id, messages: vec![] })
}

#[tauri::command]
pub fn ai_append_messages(
    state: State<'_, AppState>,
    conversation_id: i64,
    messages: Vec<ChatMessage>,
    provider: Option<String>,
    model: Option<String>,
) -> AppResult<()> {
    let mut conn = state.db()?;
    store::append(&mut conn, conversation_id, &messages, provider.as_deref(), model.as_deref())
}
