//! アプリ共通のエラー型。
//! フロントエンドへは `{ code, message }` の形でシリアライズされる。

use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("データベースエラー: {0}")]
    Db(#[from] rusqlite::Error),

    #[error("ファイル操作に失敗しました: {0}")]
    Io(#[from] std::io::Error),

    #[error("データ形式が正しくありません: {0}")]
    Json(#[from] serde_json::Error),

    #[error("資格情報ストアにアクセスできません: {0}")]
    Secret(String),

    #[error("{0}")]
    Validation(String),

    /// 外部 API（AI・YouTube）の失敗。メッセージは利用者向けの日本語
    #[error("{0}")]
    Api(String),

    #[allow(dead_code)] // Phase 2 以降で使用
    #[error("{0} が見つかりません")]
    NotFound(String),

    #[error("内部エラー: {0}")]
    Internal(String),
}

impl AppError {
    pub fn code(&self) -> &'static str {
        match self {
            AppError::Db(_) => "db",
            AppError::Io(_) => "io",
            AppError::Json(_) => "json",
            AppError::Secret(_) => "secret",
            AppError::Validation(_) => "validation",
            AppError::Api(_) => "api",
            AppError::NotFound(_) => "not_found",
            AppError::Internal(_) => "internal",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut s = serializer.serialize_struct("AppError", 2)?;
        s.serialize_field("code", self.code())?;
        s.serialize_field("message", &self.to_string())?;
        s.end()
    }
}

impl From<keyring::Error> for AppError {
    fn from(e: keyring::Error) -> Self {
        AppError::Secret(e.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
