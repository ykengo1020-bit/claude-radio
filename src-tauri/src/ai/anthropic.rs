//! Anthropic Messages API（Claude）

use serde_json::{json, Value};

use super::{http, network_error, status_error, ChatMessage, ChatRequest, Resolved, Role, ToolCall};
use crate::error::AppResult;

pub const VERSION: &str = "2023-06-01";

pub(super) fn request_body(r: &Resolved, req: &ChatRequest) -> Value {
    let mut body = json!({
        "model": r.model,
        "max_tokens": 2048,
        "system": req.system,
        "messages": to_messages(&req.messages),
    });
    if !req.tools.is_empty() {
        body["tools"] = req
            .tools
            .iter()
            .map(|t| json!({ "name": t.name, "description": t.description, "input_schema": t.parameters }))
            .collect();
    }
    body
}

pub async fn chat(r: &Resolved, req: &ChatRequest) -> AppResult<ChatMessage> {
    let body = request_body(r, req);

    let res = http()?
        .post(format!("{}/messages", r.base_url))
        .header("x-api-key", r.api_key.as_deref().unwrap_or_default())
        .header("anthropic-version", VERSION)
        .json(&body)
        .send()
        .await
        .map_err(|e| network_error(e, r))?;
    let status = res.status();
    let text = res.text().await.map_err(|e| network_error(e, r))?;
    if !status.is_success() {
        return Err(status_error(status, &text, r));
    }
    Ok(from_response(&serde_json::from_str(&text)?))
}

/// 共通形式 → Anthropic 形式。
/// tool 結果は user メッセージの tool_result ブロックになり、同じ role が続く場合はまとめる。
fn to_messages(messages: &[ChatMessage]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for m in messages {
        let (role, blocks): (&str, Vec<Value>) = match m.role {
            Role::User => ("user", vec![json!({ "type": "text", "text": m.content })]),
            Role::Assistant => {
                let mut b = Vec::new();
                if !m.content.trim().is_empty() {
                    b.push(json!({ "type": "text", "text": m.content }));
                }
                for c in &m.tool_calls {
                    let input = if c.arguments.is_object() { c.arguments.clone() } else { json!({}) };
                    b.push(json!({ "type": "tool_use", "id": c.id, "name": c.name, "input": input }));
                }
                if b.is_empty() {
                    continue;
                }
                ("assistant", b)
            }
            Role::Tool => (
                "user",
                vec![json!({
                    "type": "tool_result",
                    "tool_use_id": m.tool_call_id.clone().unwrap_or_default(),
                    "content": m.content,
                })],
            ),
        };
        match out.last_mut() {
            Some(last) if last["role"] == role => {
                if let Some(arr) = last["content"].as_array_mut() {
                    arr.extend(blocks);
                }
            }
            _ => out.push(json!({ "role": role, "content": blocks })),
        }
    }
    out
}

fn from_response(v: &Value) -> ChatMessage {
    let mut text = String::new();
    let mut tool_calls = Vec::new();
    for block in v["content"].as_array().into_iter().flatten() {
        match block["type"].as_str() {
            Some("text") => text.push_str(block["text"].as_str().unwrap_or_default()),
            Some("tool_use") => tool_calls.push(ToolCall {
                id: block["id"].as_str().unwrap_or_default().to_string(),
                name: block["name"].as_str().unwrap_or_default().to_string(),
                arguments: block["input"].clone(),
            }),
            _ => {}
        }
    }
    ChatMessage { role: Role::Assistant, content: text.trim().to_string(), tool_calls, tool_call_id: None, tool_name: None }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(role: Role, content: &str) -> ChatMessage {
        ChatMessage { role, content: content.into(), tool_calls: vec![], tool_call_id: None, tool_name: None }
    }

    #[test]
    fn tool_results_become_user_blocks_and_merge() {
        let mut a = msg(Role::Assistant, "");
        a.tool_calls = vec![
            ToolCall { id: "t1".into(), name: "x".into(), arguments: json!({}) },
            ToolCall { id: "t2".into(), name: "y".into(), arguments: json!({"a":1}) },
        ];
        let mut r1 = msg(Role::Tool, "ok1");
        r1.tool_call_id = Some("t1".into());
        let mut r2 = msg(Role::Tool, "ok2");
        r2.tool_call_id = Some("t2".into());
        let out = to_messages(&[msg(Role::User, "hi"), a, r1, r2]);
        assert_eq!(out.len(), 3);
        assert_eq!(out[1]["content"][0]["type"], "tool_use");
        assert_eq!(out[2]["role"], "user");
        assert_eq!(out[2]["content"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn parses_tool_use_response() {
        let v = json!({"content":[{"type":"text","text":"音量を下げます"},{"type":"tool_use","id":"tu","name":"set_volume","input":{"volume":30}}]});
        let m = from_response(&v);
        assert_eq!(m.content, "音量を下げます");
        assert_eq!(m.tool_calls[0].arguments["volume"], 30);
    }
}
