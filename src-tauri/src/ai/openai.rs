//! OpenAI 互換 Chat Completions API
//! （Gemini / Groq / OpenRouter / OpenAI / Ollama / LM Studio / カスタム）

use serde_json::{json, Value};

use super::{
    http, network_error, new_call_id, status_error, strip_thinking, ChatMessage, ChatRequest, Resolved, Role,
    ToolCall,
};
use crate::error::{AppError, AppResult};

/// 戻り値の bool は「モデルがツール非対応だったのでツールなしで答えた」
pub async fn chat(r: &Resolved, req: &ChatRequest) -> AppResult<(ChatMessage, bool)> {
    match send(r, req, !req.tools.is_empty()).await {
        Err(AppError::Api(msg)) if !req.tools.is_empty() && looks_like_no_tool_support(&msg) => {
            log::info!("model {} does not support tools; retrying without tools", r.model);
            Ok((send(r, req, false).await?, true))
        }
        other => other.map(|m| (m, false)),
    }
}

pub(super) fn looks_like_no_tool_support(msg: &str) -> bool {
    let m = msg.to_lowercase();
    m.contains("does not support tools")
        || m.contains("tool use is not supported")
        || m.contains("tools are not supported")
        || m.contains("no endpoints found that support tool")
}

async fn send(r: &Resolved, req: &ChatRequest, with_tools: bool) -> AppResult<ChatMessage> {
    let mut messages = vec![json!({ "role": "system", "content": req.system })];
    messages.extend(to_messages(&req.messages, with_tools));

    let mut body = json!({ "model": r.model, "messages": messages, "stream": false });
    if with_tools {
        body["tools"] = tool_defs(&req.tools);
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
    let text = res.text().await.map_err(|e| network_error(e, r))?;
    if !status.is_success() {
        return Err(status_error(status, &text, r));
    }
    let v: Value = serde_json::from_str(&text)?;
    if let Some(err) = v.get("error") {
        // OpenRouter などは 200 でエラーを返すことがある
        let m = err["message"].as_str().unwrap_or("不明なエラー");
        return Err(AppError::Api(format!("AI からエラーが返されました: {m}")));
    }
    from_response(&v)
}

pub(super) fn to_messages(messages: &[ChatMessage], with_tools: bool) -> Vec<Value> {
    let mut out = Vec::new();
    for m in messages {
        match m.role {
            Role::User => out.push(json!({ "role": "user", "content": m.content })),
            Role::Assistant if with_tools && !m.tool_calls.is_empty() => {
                let calls: Vec<Value> = m
                    .tool_calls
                    .iter()
                    .map(|c| {
                        json!({
                            "id": c.id,
                            "type": "function",
                            "function": { "name": c.name, "arguments": c.arguments.to_string() },
                        })
                    })
                    .collect();
                let content = if m.content.is_empty() { Value::Null } else { json!(m.content) };
                out.push(json!({ "role": "assistant", "content": content, "tool_calls": calls }));
            }
            Role::Assistant => {
                if !m.content.trim().is_empty() {
                    out.push(json!({ "role": "assistant", "content": m.content }));
                }
            }
            Role::Tool if with_tools => out.push(json!({
                "role": "tool",
                "tool_call_id": m.tool_call_id.clone().unwrap_or_default(),
                "content": m.content,
            })),
            // ツールなしで送る場合、過去のツール結果は文章として渡す
            Role::Tool => out.push(json!({
                "role": "user",
                "content": format!("（操作「{}」の結果: {}）", m.tool_name.clone().unwrap_or_default(), m.content),
            })),
        }
    }
    out
}

pub(super) fn tool_defs(tools: &[super::ToolDef]) -> Value {
    tools
        .iter()
        .map(|t| json!({ "type": "function", "function": { "name": t.name, "description": t.description, "parameters": t.parameters } }))
        .collect()
}

fn from_response(v: &Value) -> AppResult<ChatMessage> {
    let msg = v
        .pointer("/choices/0/message")
        .ok_or_else(|| AppError::Api("AI から空の応答が返されました".into()))?;
    let content = strip_thinking(msg["content"].as_str().unwrap_or_default());
    let tool_calls = msg["tool_calls"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|c| {
            let f = &c["function"];
            let name = f["name"].as_str()?.to_string();
            // arguments は通常 JSON 文字列だが、オブジェクトで返す実装もある
            let arguments = match &f["arguments"] {
                Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| json!({})),
                Value::Object(_) => f["arguments"].clone(),
                _ => json!({}),
            };
            let id = c["id"].as_str().filter(|s| !s.is_empty()).map(str::to_string).unwrap_or_else(new_call_id);
            Some(ToolCall { id, name, arguments })
        })
        .collect();
    Ok(ChatMessage { role: Role::Assistant, content, tool_calls, tool_call_id: None, tool_name: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_string_and_object_arguments() {
        let v = json!({"choices":[{"message":{"content":null,"tool_calls":[
            {"id":"a","type":"function","function":{"name":"set_volume","arguments":"{\"volume\":40}"}},
            {"type":"function","function":{"name":"navigate","arguments":{"screen":"radio"}}}
        ]}}]});
        let m = from_response(&v).unwrap();
        assert_eq!(m.tool_calls.len(), 2);
        assert_eq!(m.tool_calls[0].arguments["volume"], 40);
        assert_eq!(m.tool_calls[1].arguments["screen"], "radio");
        assert!(!m.tool_calls[1].id.is_empty());
    }

    #[test]
    fn detects_no_tool_support_errors() {
        assert!(looks_like_no_tool_support("registry.ollama.ai/library/gemma:2b does not support tools"));
        assert!(!looks_like_no_tool_support("rate limited"));
    }

    #[test]
    fn tool_results_become_text_without_tools() {
        let t = ChatMessage {
            role: Role::Tool,
            content: "OK".into(),
            tool_calls: vec![],
            tool_call_id: Some("x".into()),
            tool_name: Some("set_volume".into()),
        };
        let out = to_messages(&[t], false);
        assert_eq!(out[0]["role"], "user");
    }
}
