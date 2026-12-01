//! フロントエンドに公開するコマンド。
//! ここでは入力の受け取りとエラー整形だけを行い、ロジックは各モジュールに置く。

pub mod app;
pub mod settings;
pub mod ai;
pub mod library;
pub mod youtube;
pub mod google;
pub mod sync;
