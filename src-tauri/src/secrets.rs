//! APIキーの安全な保存。
//! Windows では「資格情報マネージャー」に保存され、SQLite やフロントエンドには平文を置かない。
//! フロントエンドへは「設定済みか」と末尾4文字のヒントだけを返す。

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

const SERVICE: &str = "com.clauderadio.app";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SecretKind {
    Youtube,
    Claude,
    Gemini,
    Groq,
    Openrouter,
    Openai,
    /// OpenAI 互換のカスタム接続先
    Custom,
}

pub const ALL_KINDS: &[SecretKind] = &[
    SecretKind::Youtube,
    SecretKind::Claude,
    SecretKind::Gemini,
    SecretKind::Groq,
    SecretKind::Openrouter,
    SecretKind::Openai,
    SecretKind::Custom,
];

impl SecretKind {
    fn account(self) -> &'static str {
        match self {
            SecretKind::Youtube => "youtube_api_key",
            SecretKind::Claude => "claude_api_key",
            SecretKind::Gemini => "gemini_api_key",
            SecretKind::Groq => "groq_api_key",
            SecretKind::Openrouter => "openrouter_api_key",
            SecretKind::Openai => "openai_api_key",
            SecretKind::Custom => "custom_api_key",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            SecretKind::Youtube => "YouTube API キー",
            SecretKind::Claude => "Claude API キー",
            SecretKind::Gemini => "Gemini API キー",
            SecretKind::Groq => "Groq API キー",
            SecretKind::Openrouter => "OpenRouter API キー",
            SecretKind::Openai => "OpenAI API キー",
            SecretKind::Custom => "カスタム接続先の API キー",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretStatus {
    pub kind: SecretKind,
    pub configured: bool,
    /// 例: "••••abcd"
    pub hint: Option<String>,
}

fn entry(kind: SecretKind) -> AppResult<keyring::Entry> {
    Ok(keyring::Entry::new(SERVICE, kind.account())?)
}

/// Rust 内部（API クライアント）専用。フロントエンドへは絶対に返さない。
pub fn get(kind: SecretKind) -> AppResult<Option<String>> {
    match entry(kind)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.into()),
    }
}

/// キーを取得し、未設定なら日本語のエラーにする。
pub fn require(kind: SecretKind) -> AppResult<String> {
    get(kind)?.ok_or_else(|| {
        AppError::Validation(format!("{} が未設定です。設定画面から登録してください", kind.label()))
    })
}

pub fn set(kind: SecretKind, value: &str) -> AppResult<()> {
    let value = value.trim();
    if value.is_empty() {
        return Err(AppError::Validation(format!("{} を入力してください", kind.label())));
    }
    if value.len() > 512 || value.chars().any(char::is_whitespace) {
        return Err(AppError::Validation(format!("{} の形式が正しくありません", kind.label())));
    }
    entry(kind)?.set_password(value)?;
    Ok(())
}

pub fn delete(kind: SecretKind) -> AppResult<()> {
    match entry(kind)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.into()),
    }
}

pub fn status(kind: SecretKind) -> SecretStatus {
    match get(kind) {
        Ok(Some(v)) => SecretStatus { kind, configured: true, hint: Some(hint(&v)) },
        Ok(None) => SecretStatus { kind, configured: false, hint: None },
        Err(e) => {
            log::warn!("failed to read secret {:?}: {e}", kind);
            SecretStatus { kind, configured: false, hint: None }
        }
    }
}

fn hint(v: &str) -> String {
    let tail: String = v.chars().rev().take(4).collect::<Vec<_>>().into_iter().rev().collect();
    format!("••••{tail}")
}

#[cfg(test)]
mod tests {
    use super::hint;

    #[test]
    fn hint_shows_only_last_four() {
        assert_eq!(hint("sk-ant-abcdef1234"), "••••1234");
        assert_eq!(hint("ab"), "••••ab");
    }
}
