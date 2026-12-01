//! AI の返事を少しずつ受け取る（ストリーミング）。
//! OpenAI 互換と Anthropic の Server-Sent Events を読み、文字が届くたびに `on_delta` を呼ぶ。
//! ツール呼び出しは断片を組み立ててから返す。`is_cancelled` が true になったら途中で止める。

use futures_util::StreamExt;
use serde_json::{json, Value};

use super::{
    anthropic, http, network_error, new_call_id, openai, status_error, strip_thinking, ApiKind, ChatMessage, ChatRequest,
    ChatResponse, Resolved, Role, ToolCall,
};
use crate::error::{AppError, AppResult};

/// `<think>…</think>`（考え中の文章）を、チャンクの境目をまたいでも取り除く
#[derive(Default)]
pub struct ThinkFilter {
    in_think: bool,
    pending: String,
}

const OPEN: &str = "<think>";
const CLOSE: &str = "</think>";

fn partial_suffix(s: &str, tag: &str) -> usize {
    (1..tag.len()).rev().find(|n| s.len() >= *n && s.is_char_boundary(s.len() - n) && tag.starts_with(&s[s.len() - n..])).unwrap_or(0)
}

impl ThinkFilter {
    pub fn push(&mut self, chunk: &str) -> String {
        let mut buf = std::mem::take(&mut self.pending);
        buf.push_str(chunk);
        let mut out = String::new();
        loop {
            if self.in_think {
                match buf.find(CLOSE) {
                    Some(i) => {
                        buf = buf[i + CLOSE.len()..].to_string();
                        self.in_think = false;
                    }
                    None => {
                        let keep = partial_suffix(&buf, CLOSE);
                        self.pending = buf[buf.len() - keep..].to_string();
                        return out;
                    }
                }
            } else {
                match buf.find(OPEN) {
                    Some(i) => {
                        out.push_str(&buf[..i]);
                        buf = buf[i + OPEN.len()..].to_string();
                        self.in_think = true;
                    }
                    None => {
                        let keep = partial_suffix(&buf, OPEN);
                        out.push_str(&buf[..buf.len() - keep]);
                        self.pending = buf[buf.len() - keep..].to_string();
                        return out;
                    }
                }
            }
        }
    }
}

pub async fn chat_stream(
    r: &Resolved,
    req: &ChatRequest,
    on_delta: &mut (dyn FnMut(&str) + Send),
    is_cancelled: &(dyn Fn() -> bool + Sync),
) -> AppResult<ChatResponse> {
    if r.model.trim().is_empty() {
        return Err(AppError::Validation("モデルを選んでください（設定 → AI）".into()));
    }
    let with_tools = !req.tools.is_empty();
    let first = match r.def.kind {
        ApiKind::OpenAi => openai_stream(r, req, with_tools, on_delta, is_cancelled).await,
        ApiKind::Anthropic => anthropic_stream(r, req, on_delta, is_cancelled).await,
    };
    let (message, cancelled, tools_unsupported) = match first {
        Err(AppError::Api(msg)) if with_tools && r.def.kind == ApiKind::OpenAi && openai::looks_like_no_tool_support(&msg) => {
            let (m, c) = openai_stream(r, req, false, on_delta, is_cancelled).await?;
            (m, c, true)
        }
        other => {
            let (m, c) = other?;
            (m, c, false)
        }
    };
    Ok(ChatResponse { message, provider: r.def.id.to_string(), model: r.model.clone(), tools_unsupported, cancelled })
}

/// SSE の 1 行ずつ（"data: ..." の中身）を取り出す
struct SseLines {
    buf: Vec<u8>,
}

impl SseLines {
    fn feed(&mut self, chunk: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(chunk);
        let mut out = Vec::new();
        while let Some(pos) = self.buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            let line = String::from_utf8_lossy(&line).trim_end_matches(['\r', '\n']).to_string();
            if let Some(data) = line.strip_prefix("data:") {
                out.push(data.trim_start().to_string());
            }
        }
        out
    }
}

async fn openai_stream(
    r: &Resolved,
    req: &ChatRequest,
    with_tools: bool,
    on_delta: &mut (dyn FnMut(&str) + Send),
    is_cancelled: &(dyn Fn() -> bool + Sync),
) -> AppResult<(ChatMessage, bool)> {
    let mut messages = vec![json!({ "role": "system", "content": req.system })];
    messages.extend(openai::to_messages(&req.messages, with_tools));
    let mut body = json!({ "model": r.model, "messages": messages, "stream": true });
    if with_tools {
        body["tools"] = openai::tool_defs(&req.tools);
    }
    let mut rb = http()?.post(format!("{}/chat/completions", r.base_url)).json(&body);
    if let Some(k) = &r.api_key {
        rb = rb.bearer_auth(k);
    }
    if r.def.id == "openrouter" {
        rb = rb.header("X-Title", "Stream Player");
    }
    let res = rb.send().await.map_err(|e| network_error(e, r))?;
    let status = res.status();
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        return Err(status_error(status, &text, r));
    }

    let mut sse = SseLines { buf: Vec::new() };
    let mut think = ThinkFilter::default();
    let mut content = String::new();
    // index → (id, name, arguments)
    let mut calls: Vec<(String, String, String)> = Vec::new();
    let mut stream = res.bytes_stream();
    let mut cancelled = false;

    'outer: while let Some(chunk) = stream.next().await {
        if is_cancelled() {
            cancelled = true;
            break;
        }
        let chunk = chunk.map_err(|e| network_error(e, r))?;
        for data in sse.feed(&chunk) {
            if data == "[DONE]" {
                break 'outer;
            }
            let Ok(v) = serde_json::from_str::<Value>(&data) else { continue };
            if let Some(err) = v.get("error") {
                let m = err["message"].as_str().or_else(|| err.as_str()).unwrap_or("不明なエラー");
                return Err(AppError::Api(format!("AI からエラーが返されました: {m}")));
            }
            let delta = &v["choices"][0]["delta"];
            if let Some(t) = delta["content"].as_str() {
                let visible = think.push(t);
                if !visible.is_empty() {
                    on_delta(&visible);
                }
                content.push_str(t);
            }
            for tc in delta["tool_calls"].as_array().into_iter().flatten() {
                let idx = tc["index"].as_u64().unwrap_or(calls.len() as u64) as usize;
                while calls.len() <= idx {
                    calls.push((String::new(), String::new(), String::new()));
                }
                let slot = &mut calls[idx];
                if let Some(id) = tc["id"].as_str() {
                    slot.0 = id.to_string();
                }
                if let Some(n) = tc["function"]["name"].as_str() {
                    slot.1.push_str(n);
                }
                match &tc["function"]["arguments"] {
                    Value::String(a) => slot.2.push_str(a),
                    Value::Object(_) => slot.2 = tc["function"]["arguments"].to_string(),
                    _ => {}
                }
            }
        }
    }

    let tool_calls = calls
        .into_iter()
        .filter(|c| !c.1.is_empty())
        .map(|(id, name, args)| ToolCall {
            id: if id.is_empty() { new_call_id() } else { id },
            name,
            arguments: serde_json::from_str(&args).unwrap_or_else(|_| json!({})),
        })
        .collect();
    Ok((
        ChatMessage { role: Role::Assistant, content: strip_thinking(&content), tool_calls, tool_call_id: None, tool_name: None },
        cancelled,
    ))
}

async fn anthropic_stream(
    r: &Resolved,
    req: &ChatRequest,
    on_delta: &mut (dyn FnMut(&str) + Send),
    is_cancelled: &(dyn Fn() -> bool + Sync),
) -> AppResult<(ChatMessage, bool)> {
    let mut body = anthropic::request_body(r, req);
    body["stream"] = json!(true);
    let res = http()?
        .post(format!("{}/messages", r.base_url))
        .header("x-api-key", r.api_key.as_deref().unwrap_or_default())
        .header("anthropic-version", anthropic::VERSION)
        .json(&body)
        .send()
        .await
        .map_err(|e| network_error(e, r))?;
    let status = res.status();
    if !status.is_success() {
        let text = res.text().await.unwrap_or_default();
        return Err(status_error(status, &text, r));
    }

    let mut sse = SseLines { buf: Vec::new() };
    let mut text = String::new();
    // ブロック index → (id, name, partial_json)。テキストブロックは name が空
    let mut blocks: Vec<(String, String, String)> = Vec::new();
    let mut stream = res.bytes_stream();
    let mut cancelled = false;

    'outer: while let Some(chunk) = stream.next().await {
        if is_cancelled() {
            cancelled = true;
            break;
        }
        let chunk = chunk.map_err(|e| network_error(e, r))?;
        for data in sse.feed(&chunk) {
            let Ok(v) = serde_json::from_str::<Value>(&data) else { continue };
            match v["type"].as_str() {
                Some("content_block_start") => {
                    let idx = v["index"].as_u64().unwrap_or(0) as usize;
                    while blocks.len() <= idx {
                        blocks.push((String::new(), String::new(), String::new()));
                    }
                    let b = &v["content_block"];
                    if b["type"] == "tool_use" {
                        blocks[idx] = (b["id"].as_str().unwrap_or_default().into(), b["name"].as_str().unwrap_or_default().into(), String::new());
                    }
                }
                Some("content_block_delta") => {
                    let idx = v["index"].as_u64().unwrap_or(0) as usize;
                    let d = &v["delta"];
                    match d["type"].as_str() {
                        Some("text_delta") => {
                            let t = d["text"].as_str().unwrap_or_default();
                            on_delta(t);
                            text.push_str(t);
                        }
                        Some("input_json_delta") => {
                            if let Some(b) = blocks.get_mut(idx) {
                                b.2.push_str(d["partial_json"].as_str().unwrap_or_default());
                            }
                        }
                        _ => {}
                    }
                }
                Some("message_stop") => break 'outer,
                Some("error") => {
                    let m = v["error"]["message"].as_str().unwrap_or("不明なエラー");
                    return Err(AppError::Api(format!("AI からエラーが返されました: {m}")));
                }
                _ => {}
            }
        }
    }

    let tool_calls = blocks
        .into_iter()
        .filter(|b| !b.1.is_empty())
        .map(|(id, name, json_)| ToolCall {
            id,
            name,
            arguments: if json_.trim().is_empty() { json!({}) } else { serde_json::from_str(&json_).unwrap_or_else(|_| json!({})) },
        })
        .collect();
    Ok((ChatMessage { role: Role::Assistant, content: text.trim().to_string(), tool_calls, tool_call_id: None, tool_name: None }, cancelled))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn think_filter_handles_split_tags() {
        let mut f = ThinkFilter::default();
        let mut out = String::new();
        for c in ["こん", "<th", "ink>考え", "中</thi", "nk>にち", "は<", "b>"] {
            out.push_str(&f.push(c));
        }
        out.push_str(&f.pending);
        assert_eq!(out, "こんにちは<b>");
    }

    #[test]
    fn sse_lines_split_across_chunks() {
        let mut s = SseLines { buf: Vec::new() };
        assert!(s.feed(b"data: {\"a\"").is_empty());
        assert_eq!(s.feed(b":1}\r\n\r\nevent: x\ndata: [DONE]\n"), vec!["{\"a\":1}".to_string(), "[DONE]".to_string()]);
    }
}

/// `MOCK_AI_URL=http://127.0.0.1:18080 cargo test -- --ignored`
#[cfg(test)]
mod integration {
    use super::*;
    use crate::ai::{provider_def, ToolDef};

    fn user(t: &str) -> ChatMessage {
        ChatMessage { role: Role::User, content: t.into(), tool_calls: vec![], tool_call_id: None, tool_name: None }
    }
    fn tools() -> Vec<ToolDef> {
        vec![ToolDef { name: "set_volume".into(), description: "v".into(), parameters: json!({"type":"object"}) }]
    }

    #[tokio::test]
    #[ignore]
    async fn openai_stream_text_and_tools() {
        let url = std::env::var("MOCK_AI_URL").unwrap();
        let r = Resolved { def: provider_def("ollama").unwrap(), base_url: format!("{url}/v1"), model: "qwen3:8b".into(), api_key: None };
        let mut got = String::new();
        let res = chat_stream(&r, &ChatRequest { system: "s".into(), messages: vec![user("やあ")], tools: tools() }, &mut |t| got.push_str(t), &|| false)
            .await
            .unwrap();
        assert_eq!(got, "こんにちは！", "think block must not be streamed");
        assert_eq!(res.message.content, "こんにちは！");
        let res = chat_stream(&r, &ChatRequest { system: "s".into(), messages: vec![user("音量下げて")], tools: tools() }, &mut |_| {}, &|| false)
            .await
            .unwrap();
        assert_eq!(res.message.tool_calls[0].arguments["volume"], 30);
        // 中断
        let res = chat_stream(&r, &ChatRequest { system: "s".into(), messages: vec![user("やあ")], tools: vec![] }, &mut |_| {}, &|| true)
            .await
            .unwrap();
        assert!(res.cancelled);
    }

    #[tokio::test]
    #[ignore]
    async fn anthropic_stream_text_and_tools() {
        let url = std::env::var("MOCK_AI_URL").unwrap();
        let r = Resolved { def: provider_def("claude").unwrap(), base_url: url, model: "claude-haiku-5-5".into(), api_key: Some("k".into()) };
        let mut got = String::new();
        let res = chat_stream(&r, &ChatRequest { system: "s".into(), messages: vec![user("音量")], tools: tools() }, &mut |t| got.push_str(t), &|| false)
            .await
            .unwrap();
        assert_eq!(got, "音量を下げます");
        assert_eq!(res.message.tool_calls[0].id, "tu9");
        assert_eq!(res.message.tool_calls[0].arguments["volume"], 10);
    }
}
