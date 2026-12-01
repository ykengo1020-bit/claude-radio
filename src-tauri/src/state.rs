use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

pub struct AppState {
    db: Mutex<Connection>,
    pub data_dir: PathBuf,
    pub db_path: PathBuf,
}

impl AppState {
    pub fn new(conn: Connection, data_dir: PathBuf, db_path: PathBuf) -> Self {
        Self { db: Mutex::new(conn), data_dir, db_path }
    }

    /// DB 接続を借りる。ロックは短時間で手放すこと（重い処理中に保持しない）。
    pub fn db(&self) -> AppResult<MutexGuard<'_, Connection>> {
        self.db.lock().map_err(|_| AppError::Internal("database lock poisoned".into()))
    }
}
