use std::time::Instant;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::ai::{self, ollama, store, ChatMessage, ChatRequest, ChatResponse};
use crate::library::profile;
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

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct StreamDelta<'a> {
    request_id: &'a str,
    text: &'a str,
}

pub const STREAM_EVENT: &str = "ai-stream";

/// 返事を少しずつ "ai-stream" イベントで送り、最後に全体を返す
#[tauri::command]
pub async fn ai_chat_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    request: ChatRequest,
    provider: Option<String>,
    request_id: String,
) -> AppResult<ChatResponse> {
    let s = current_settings(&state)?;
    let r = ai::resolve(&s, provider.as_deref())?;
    let st: &AppState = &state;
    let rid = request_id.clone();
    let mut emit = |t: &str| {
        let _ = app.emit(STREAM_EVENT, StreamDelta { request_id: &rid, text: t });
    };
    let cancelled = || st.is_cancelled(&request_id);
    let res = ai::stream::chat_stream(&r, &request, &mut emit, &cancelled).await;
    st.clear_cancel(&request_id);
    res
}

#[tauri::command]
pub fn ai_cancel(state: State<'_, AppState>, request_id: String) {
    state.cancel(&request_id);
}

#[tauri::command]
pub fn ai_profile(state: State<'_, AppState>) -> AppResult<profile::TasteProfile> {
    profile::build(&*state.db()?)
}

#[tauri::command]
pub fn ai_memory_list(state: State<'_, AppState>) -> AppResult<Vec<profile::Memory>> {
    profile::memories(&*state.db()?)
}

/// AI のツール・利用者のどちらからも呼べる（追加のみ）
#[tauri::command]
pub fn ai_memory_add(state: State<'_, AppState>, content: String) -> AppResult<i64> {
    profile::add_memory(&*state.db()?, &content)
}

/// 利用者の操作のみ
#[tauri::command]
pub fn ai_memory_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    profile::delete_memory(&*state.db()?, id)
}

/// 利用者の操作のみ
#[tauri::command]
pub fn ai_memory_clear(state: State<'_, AppState>) -> AppResult<()> {
    profile::clear_memories(&*state.db()?)
}

#[tauri::command]
pub fn ai_conversation_list(state: State<'_, AppState>) -> AppResult<Vec<store::ConversationSummary>> {
    store::list(&*state.db()?)
}

#[tauri::command]
pub fn ai_conversation_get(state: State<'_, AppState>, id: i64) -> AppResult<store::Conversation> {
    store::get(&*state.db()?, id)
}

#[tauri::command]
pub fn ai_conversation_rename(state: State<'_, AppState>, id: i64, title: String) -> AppResult<()> {
    store::rename(&*state.db()?, id, &title)
}

/// 利用者の操作のみ
#[tauri::command]
pub fn ai_conversation_delete(state: State<'_, AppState>, id: i64) -> AppResult<()> {
    store::delete(&*state.db()?, id)
}

/// 作り直し・編集: 指定したメッセージ以降を消す（利用者の操作のみ）
#[tauri::command]
pub fn ai_conversation_truncate(state: State<'_, AppState>, id: i64, from_message_id: i64) -> AppResult<()> {
    store::truncate_from(&*state.db()?, id, from_message_id)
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
) -> AppResult<Vec<i64>> {
    let mut conn = state.db()?;
    store::append(&mut conn, conversation_id, &messages, provider.as_deref(), model.as_deref())
}
