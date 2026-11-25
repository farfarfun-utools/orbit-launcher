#![deny(clippy::all)]

mod platform;
mod search_core;

use napi_derive::napi;

#[napi(object)]
pub struct NativeInfo {
  pub engine: String,
  pub version: String,
  pub platform: String,
  pub arch: String,
  pub features: Vec<String>,
}

#[napi(object)]
pub struct PinyinKeys {
  pub full: String,
  pub initials: String,
}

#[napi(object)]
pub struct SearchScoreResult {
  pub matched: bool,
  pub score: i32,
  pub ranges: Vec<Vec<u32>>,
}

#[napi(object)]
pub struct ActiveWindowInfo {
  pub app: String,
  pub title: String,
}

#[napi]
pub fn native_info() -> NativeInfo {
  NativeInfo {
    engine: "orbit-native-rust".to_string(),
    version: env!("CARGO_PKG_VERSION").to_string(),
    platform: std::env::consts::OS.to_string(),
    arch: std::env::consts::ARCH.to_string(),
    features: vec![
      "pinyin-search".to_string(),
      "input-simulation".to_string(),
      "active-window".to_string(),
      "app-icon-extract".to_string(),
    ],
  }
}

#[napi]
pub fn pinyin_keys(text: String) -> PinyinKeys {
  let (full, initials) = search_core::to_pinyin_keys(&text);
  PinyinKeys { full, initials }
}

#[napi]
pub fn match_text_with_pinyin(target: String, term: String) -> SearchScoreResult {
  match search_core::match_text_with_pinyin(&target, &term) {
    Some((score, ranges)) => SearchScoreResult {
      matched: true,
      score,
      ranges: ranges.into_iter().map(|(s, e)| vec![s as u32, e as u32]).collect(),
    },
    None => SearchScoreResult {
      matched: false,
      score: 0,
      ranges: vec![],
    },
  }
}

#[napi]
pub fn simulate_paste() -> bool {
  platform::simulate_paste()
}

#[napi]
pub fn simulate_keyboard_tap(key: String, modifiers: Option<Vec<String>>) -> bool {
  platform::simulate_keyboard_tap(&key, &modifiers.unwrap_or_default())
}

#[napi]
pub fn simulate_mouse_move(x: i32, y: i32) -> bool {
  platform::simulate_mouse_move(x, y)
}

#[napi]
pub fn simulate_mouse_click(x: Option<i32>, y: Option<i32>, button: Option<String>, clicks: Option<u32>) -> bool {
  let btn = button.as_deref().unwrap_or("left");
  let count = clicks.unwrap_or(1).clamp(1, 3);
  platform::simulate_mouse_click(x, y, btn, count)
}

#[napi]
pub fn get_active_window_info() -> ActiveWindowInfo {
  let (app, title) = platform::get_active_window_info();
  ActiveWindowInfo { app, title }
}

#[napi]
pub fn read_current_folder_path() -> String {
  platform::read_current_folder_path()
}

#[napi]
pub fn read_current_browser_url() -> String {
  platform::read_current_browser_url()
}

#[napi]
pub fn extract_app_icon_png(app_path: String, out_png_path: String) -> bool {
  platform::extract_app_icon_png(&app_path, &out_png_path)
}
