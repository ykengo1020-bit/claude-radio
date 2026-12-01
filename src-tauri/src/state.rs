use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

pub struct AppState {
    db: Mutex<Connection>,
    /// 利用者が「停止」した AI の応答 ID
    cancelled: Mutex<HashSet<String>>,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
}

impl AppState {
    pub fn new(conn: Connection, data_dir: PathBuf, db_path: PathBuf) -> Self {
        Self { db: Mutex::new(conn), cancelled: Mutex::new(HashSet::new()), data_dir, db_path }
    }

    pub fn cancel(&self, id: &str) {
        if let Ok(mut c) = self.cancelled.lock() {
            c.insert(id.to_string());
        }
    }

    pub fn is_cancelled(&self, id: &str) -> bool {
        self.cancelled.lock().map(|c| c.contains(id)).unwrap_or(false)
    }

    pub fn clear_cancel(&self, id: &str) {
        if let Ok(mut c) = self.cancelled.lock() {
            c.remove(id);
        }
    }

    /// DB 接続を借りる。ロックは短時間で手放すこと（重い処理中に保持しない）。
    pub fn db(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.db.lock().map_err(|_| AppError::Internal("database lock poisoned".into()))
    }
}
