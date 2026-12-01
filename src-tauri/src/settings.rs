//! アプリ設定の型・既定値・検証・永続化。
//! 設定は `settings` テーブルの key = "app" に JSON で保存する。
//! 将来項目が増えても `#[serde(default)]` により古いデータをそのまま読める。

use std::collections::BTreeMap;

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};

const SETTINGS_KEY: &str = "app";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Dark,
    Light,
    System,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum VideoSize {
    Small,
    Large,
}

pub const SCREENS: &[&str] = &[
    "home", "discover", "radio", "channels", "library", "watch", "ai", "history", "settings",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: Theme,
    /// 起動時に開く画面（SCREENS のいずれか）
    pub startup_screen: String,
    /// キューが空になったとき自動で次の動画を再生する
    pub autoplay: bool,
    /// Claude による自動選局
    pub auto_select: bool,
    /// 視聴済みと判定する視聴率（%）
    pub watched_threshold: u8,
    /// 登録チャンネルの新着取得間隔（分）
    pub fetch_interval_min: u32,
    /// 音量 0〜100
    pub volume: u8,
    /// 再生速度
    pub playback_rate: f32,
    /// 通常時の動画表示サイズ
    pub video_size: VideoSize,
    /// スリープタイマーの既定時間（分）。0 = オフ
    pub sleep_timer_min: u32,
    /// AI ディレクターが使う接続先（crate::ai::PROVIDERS の id）
    pub ai_provider: String,
    /// 接続先ごとに選んだモデル名（未指定なら各接続先の既定モデル）
    pub ai_models: BTreeMap<String, String>,
    /// Ollama のアドレス
    pub ollama_url: String,
    /// LM Studio のアドレス
    pub lmstudio_url: String,
    /// OpenAI 互換のカスタム接続先（例: http://localhost:8080/v1）
    pub custom_base_url: String,
    /// 再生バーに「視聴済みにする」ボタンを出す
    pub show_mark_watched_button: bool,
    /// 「視聴済みにする」を押したら次の動画へ進む
    pub mark_watched_skips: bool,
    /// 視聴済みの動画をわかりやすく表示する（暗く・ラベル付き）
    pub highlight_watched: bool,
    /// シャッフル・ラジオ・AI の選曲で、指定しない限り視聴済みを流さない
    pub exclude_watched_in_random: bool,
    /// AI にアプリ内の視聴データ（履歴・チャンネル・お気に入りなど）を渡す
    pub ai_use_profile: bool,
    /// AI が会話から好みを覚える
    pub ai_memory: bool,
    /// AI の返事を少しずつ表示する
    pub ai_streaming: bool,
    /// AI のおすすめで YouTube 検索も使う（クォータを使う）
    pub ai_recommend_search: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: Theme::Dark,
            startup_screen: "home".into(),
            autoplay: true,
            auto_select: false,
            watched_threshold: 90,
            fetch_interval_min: 30,
            volume: 70,
            playback_rate: 1.0,
            video_size: VideoSize::Small,
            sleep_timer_min: 0,
            ai_provider: "ollama".into(),
            ai_models: BTreeMap::new(),
            ollama_url: "http://localhost:11434".into(),
            lmstudio_url: "http://localhost:1234".into(),
            custom_base_url: String::new(),
            show_mark_watched_button: true,
            mark_watched_skips: true,
            highlight_watched: true,
            exclude_watched_in_random: true,
            ai_use_profile: true,
            ai_memory: true,
            ai_streaming: true,
            ai_recommend_search: true,
        }
    }
}

pub const PLAYBACK_RATES: &[f32] = &[0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0];

impl AppSettings {
    /// 値が範囲外なら日本語のエラーを返す。
    pub fn validate(&self) -> AppResult<()> {
        let err = |m: &str| Err(AppError::Validation(m.into()));
        if !SCREENS.contains(&self.startup_screen.as_str()) {
            return err("起動時の画面が正しくありません");
        }
        if !(50..=100).contains(&self.watched_threshold) {
            return err("視聴済み判定は 50〜100% の範囲で指定してください");
        }
        if !(5..=1440).contains(&self.fetch_interval_min) {
            return err("新着動画の取得間隔は 5〜1440 分で指定してください");
        }
        if self.volume > 100 {
            return err("音量は 0〜100 で指定してください");
        }
        if !PLAYBACK_RATES.iter().any(|r| (r - self.playback_rate).abs() < f32::EPSILON) {
            return err("再生速度が正しくありません");
        }
        if self.sleep_timer_min > 600 {
            return err("スリープタイマーは 600 分以内で指定してください");
        }
        if crate::ai::provider_def(&self.ai_provider).is_none() {
            return err("AI の接続先が正しくありません");
        }
        for (k, v) in &self.ai_models {
            if crate::ai::provider_def(k).is_none() || v.len() > 200 {
                return err("AI のモデル設定が正しくありません");
            }
        }
        let is_url = |u: &str| u.starts_with("http://") || u.starts_with("https://");
        if !is_url(&self.ollama_url) || !is_url(&self.lmstudio_url) {
            return err("ローカル AI のアドレスは http:// から始めてください");
        }
        if !self.custom_base_url.is_empty() && !is_url(&self.custom_base_url) {
            return err("カスタム接続先のアドレスは http:// か https:// から始めてください");
        }
        Ok(())
    }
}

pub fn load(conn: &Connection) -> AppResult<AppSettings> {
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            params![SETTINGS_KEY],
            |r| r.get(0),
        )
        .optional()?;
    match raw {
        None => Ok(AppSettings::default()),
        Some(json) => match serde_json::from_str::<AppSettings>(&json) {
            Ok(s) if s.validate().is_ok() => Ok(s),
            // 壊れた設定はアプリを止めずに既定値へ戻す
            Ok(_) | Err(_) => {
                log::warn!("settings were invalid; falling back to defaults");
                Ok(AppSettings::default())
            }
        },
    }
}

pub fn save(conn: &Connection, s: &AppSettings) -> AppResult<()> {
    s.validate()?;
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![SETTINGS_KEY, serde_json::to_string(s)?, Utc::now().to_rfc3339()],
    )?;
    Ok(())
}

/// 部分更新: 現在値に patch（JSON オブジェクト）をマージして検証・保存する。
pub fn apply_patch(conn: &Connection, patch: serde_json::Value) -> AppResult<AppSettings> {
    let serde_json::Value::Object(patch) = patch else {
        return Err(AppError::Validation("設定の形式が正しくありません".into()));
    };
    let mut current = serde_json::to_value(load(conn)?)?;
    let obj = current
        .as_object_mut()
        .ok_or_else(|| AppError::Internal("settings is not an object".into()))?;
    for (k, v) in patch {
        if !obj.contains_key(&k) {
            return Err(AppError::Validation(format!("不明な設定項目です: {k}")));
        }
        obj.insert(k, v);
    }
    let next: AppSettings = serde_json::from_value(current)
        .map_err(|e| AppError::Validation(format!("設定値が正しくありません: {e}")))?;
    save(conn, &next)?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn conn() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(include_str!("db/migrations/0001_init.sql")).unwrap();
        c
    }

    #[test]
    fn defaults_when_empty() {
        assert_eq!(load(&conn()).unwrap(), AppSettings::default());
    }

    #[test]
    fn old_settings_get_new_defaults() {
        let c = conn();
        // v0.3 以前の保存形式（新しい項目が無い）
        c.execute(
            "INSERT INTO settings (key, value, updated_at) VALUES ('app', '{\"volume\":40}', 'x')",
            [],
        )
        .unwrap();
        let s = load(&c).unwrap();
        assert_eq!(s.volume, 40);
        assert!(s.show_mark_watched_button && s.exclude_watched_in_random);
        let s = apply_patch(&c, serde_json::json!({ "excludeWatchedInRandom": false })).unwrap();
        assert!(!s.exclude_watched_in_random);
    }

    #[test]
    fn patch_persists() {
        let c = conn();
        let s = apply_patch(&c, json!({ "volume": 30, "startupScreen": "radio" })).unwrap();
        assert_eq!(s.volume, 30);
        assert_eq!(load(&c).unwrap().startup_screen, "radio");
    }

    #[test]
    fn rejects_invalid_values_and_unknown_keys() {
        let c = conn();
        assert!(apply_patch(&c, json!({ "watchedThreshold": 10 })).is_err());
        assert!(apply_patch(&c, json!({ "noSuchKey": 1 })).is_err());
        assert!(apply_patch(&c, json!({ "playbackRate": 1.1 })).is_err());
        assert_eq!(load(&c).unwrap(), AppSettings::default());
    }
}
