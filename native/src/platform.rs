#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::path::Path;
use std::process::Command;

#[cfg(target_os = "macos")]
mod imp {
  use super::*;
  use std::ffi::c_void;

  #[link(name = "CoreFoundation", kind = "framework")]
  extern "C" {
    fn CFRelease(cf: *const c_void);
  }

  #[link(name = "CoreGraphics", kind = "framework")]
  extern "C" {
    fn CGEventCreateKeyboardEvent(source: *const c_void, virtual_key: u16, key_down: bool) -> *mut c_void;
    fn CGEventSetFlags(event: *mut c_void, flags: u64);
    fn CGEventPost(tap: u32, event: *mut c_void);
    fn CGEventCreateMouseEvent(
      source: *const c_void,
      mouse_type: u32,
      mouse_cursor_position: CGPoint,
      mouse_button: u32,
    ) -> *mut c_void;
    fn CGEventSetIntegerValueField(event: *mut c_void, field: u32, value: i64);
    fn CGEventCreate(source: *const c_void) -> *mut c_void;
    fn CGEventGetLocation(event: *const c_void) -> CGPoint;
  }

  #[repr(C)]
  #[derive(Clone, Copy)]
  struct CGPoint {
    x: f64,
    y: f64,
  }

  const K_CG_HID_EVENT_TAP: u32 = 0;
  const K_CG_EVENT_FLAG_MASK_SHIFT: u64 = 0x00020000;
  const K_CG_EVENT_FLAG_MASK_CONTROL: u64 = 0x00040000;
  const K_CG_EVENT_FLAG_MASK_ALTERNATE: u64 = 0x00080000;
  const K_CG_EVENT_FLAG_MASK_COMMAND: u64 = 0x00100000;

  const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
  const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
  const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
  const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
  const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
  const K_CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;

  fn key_code(key: &str) -> Option<u16> {
    match key.to_ascii_lowercase().as_str() {
      "a" => Some(0x00), "s" => Some(0x01), "d" => Some(0x02), "f" => Some(0x03),
      "h" => Some(0x04), "g" => Some(0x05), "z" => Some(0x06), "x" => Some(0x07),
      "c" => Some(0x08), "v" => Some(0x09), "b" => Some(0x0B), "q" => Some(0x0C),
      "w" => Some(0x0D), "e" => Some(0x0E), "r" => Some(0x0F), "y" => Some(0x10),
      "t" => Some(0x11), "1" => Some(0x12), "2" => Some(0x13), "3" => Some(0x14),
      "4" => Some(0x15), "6" => Some(0x16), "5" => Some(0x17), "9" => Some(0x19),
      "7" => Some(0x1A), "8" => Some(0x1C), "0" => Some(0x1D), "o" => Some(0x1F),
      "u" => Some(0x20), "i" => Some(0x22), "p" => Some(0x23), "return" | "enter" => Some(0x24),
      "l" => Some(0x25), "j" => Some(0x26), "k" => Some(0x28), "n" => Some(0x2D),
      "m" => Some(0x2E), "tab" => Some(0x30), "space" => Some(0x31),
      "backspace" | "delete" => Some(0x33), "escape" | "esc" => Some(0x35),
      "left" => Some(0x7B), "right" => Some(0x7C), "down" => Some(0x7D), "up" => Some(0x7E),
      _ => None,
    }
  }

  fn modifier_flags(modifiers: &[String]) -> u64 {
    let mut flags = 0u64;
    for m in modifiers {
      match m.to_ascii_lowercase().as_str() {
        "command" | "cmd" | "meta" => flags |= K_CG_EVENT_FLAG_MASK_COMMAND,
        "control" | "ctrl" => flags |= K_CG_EVENT_FLAG_MASK_CONTROL,
        "alt" | "option" => flags |= K_CG_EVENT_FLAG_MASK_ALTERNATE,
        "shift" => flags |= K_CG_EVENT_FLAG_MASK_SHIFT,
        _ => {}
      }
    }
    flags
  }

  pub fn simulate_keyboard_tap(key: &str, modifiers: &[String]) -> bool {
    let Some(vk) = key_code(key) else { return false; };
    let flags = modifier_flags(modifiers);
    unsafe {
      let down = CGEventCreateKeyboardEvent(std::ptr::null(), vk, true);
      let up = CGEventCreateKeyboardEvent(std::ptr::null(), vk, false);
      if down.is_null() || up.is_null() {
        if !down.is_null() { CFRelease(down); }
        if !up.is_null() { CFRelease(up); }
        return false;
      }
      if flags != 0 {
        CGEventSetFlags(down, flags);
        CGEventSetFlags(up, flags);
      }
      CGEventPost(K_CG_HID_EVENT_TAP, down);
      CGEventPost(K_CG_HID_EVENT_TAP, up);
      CFRelease(down);
      CFRelease(up);
    }
    true
  }

  pub fn simulate_paste() -> bool {
    simulate_keyboard_tap("v", &["command".to_string()])
  }

  fn current_mouse_point() -> CGPoint {
    unsafe {
      let ev = CGEventCreate(std::ptr::null());
      if ev.is_null() {
        return CGPoint { x: 0.0, y: 0.0 };
      }
      let pt = CGEventGetLocation(ev);
      CFRelease(ev);
      pt
    }
  }

  pub fn simulate_mouse_move(x: i32, y: i32) -> bool {
    unsafe {
      let pt = CGPoint { x: x as f64, y: y as f64 };
      let ev = CGEventCreateMouseEvent(std::ptr::null(), K_CG_EVENT_MOUSE_MOVED, pt, 0);
      if ev.is_null() { return false; }
      CGEventPost(K_CG_HID_EVENT_TAP, ev);
      CFRelease(ev);
    }
    true
  }

  pub fn simulate_mouse_click(x: Option<i32>, y: Option<i32>, button: &str, clicks: u32) -> bool {
    let pt = match (x, y) {
      (Some(px), Some(py)) => CGPoint { x: px as f64, y: py as f64 },
      _ => current_mouse_point(),
    };
    let (down_type, up_type, btn_id) = if button.eq_ignore_ascii_case("right") {
      (K_CG_EVENT_RIGHT_MOUSE_DOWN, K_CG_EVENT_RIGHT_MOUSE_UP, 1u32)
    } else {
      (K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_EVENT_LEFT_MOUSE_UP, 0u32)
    };
    unsafe {
      for click_idx in 1..=clicks {
        let down = CGEventCreateMouseEvent(std::ptr::null(), down_type, pt, btn_id);
        let up = CGEventCreateMouseEvent(std::ptr::null(), up_type, pt, btn_id);
        if down.is_null() || up.is_null() {
          if !down.is_null() { CFRelease(down); }
          if !up.is_null() { CFRelease(up); }
          return false;
        }
        CGEventSetIntegerValueField(down, K_CG_MOUSE_EVENT_CLICK_STATE, click_idx as i64);
        CGEventSetIntegerValueField(up, K_CG_MOUSE_EVENT_CLICK_STATE, click_idx as i64);
        CGEventPost(K_CG_HID_EVENT_TAP, down);
        CGEventPost(K_CG_HID_EVENT_TAP, up);
        CFRelease(down);
        CFRelease(up);
      }
    }
    true
  }

  fn run_osascript(script: &str) -> String {
    Command::new("osascript")
      .args(["-e", script])
      .output()
      .ok()
      .filter(|o| o.status.success())
      .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
      .unwrap_or_default()
  }

  pub fn get_active_window_info() -> (String, String) {
    let out = run_osascript(
      r#"tell application "System Events"
        set fp to first application process whose frontmost is true
        set appName to name of fp
        set winTitle to ""
        try
          set winTitle to name of front window of fp
        end try
        return appName & linefeed & winTitle
      end tell"#,
    );
    let mut lines = out.lines();
    let app = lines.next().unwrap_or_default().to_string();
    let title = lines.next().unwrap_or_default().to_string();
    (app, title)
  }

  pub fn read_current_folder_path() -> String {
    run_osascript(
      r#"tell application "Finder"
        if (count of windows) > 0 then
          return POSIX path of (target of front window as alias)
        end if
      end tell"#,
    )
  }

  pub fn read_current_browser_url() -> String {
    run_osascript(
      r#"tell application "System Events"
        set frontApp to name of first application process whose frontmost is true
      end tell
      if frontApp is "Safari" then
        tell application "Safari" to return URL of front document
      else if frontApp is "Google Chrome" then
        tell application "Google Chrome" to return URL of active tab of front window
      else if frontApp is "Microsoft Edge" then
        tell application "Microsoft Edge" to return URL of active tab of front window
      else if frontApp is "Arc" then
        tell application "Arc" to return URL of active tab of front window
      else if frontApp is "Brave Browser" then
        tell application "Brave Browser" to return URL of active tab of front window
      end if
      return """#,
    )
  }

  pub fn extract_app_icon_png(app_path: &str, out_png_path: &str) -> bool {
    let app = Path::new(app_path);
    let plist = app.join("Contents/Info.plist");
    if !plist.exists() {
      return false;
    }
    let icon_name = Command::new("/usr/libexec/PlistBuddy")
      .args(["-c", "Print :CFBundleIconFile", &plist.to_string_lossy()])
      .output()
      .ok()
      .filter(|o| o.status.success())
      .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
      .unwrap_or_default();

    if icon_name.is_empty() {
      return false;
    }
    let resources = app.join("Contents/Resources");
    let mut icns = resources.join(&icon_name);
    if !icns.exists() && !icon_name.ends_with(".icns") {
      icns = resources.join(format!("{icon_name}.icns"));
    }
    if !icns.exists() {
      return false;
    }
    if let Some(parent) = Path::new(out_png_path).parent() {
      let _ = std::fs::create_dir_all(parent);
    }
    Command::new("sips")
      .args([
        "-s", "format", "png",
        "-z", "64", "64",
        &icns.to_string_lossy(),
        "--out", out_png_path,
      ])
      .output()
      .map(|o| o.status.success() && Path::new(out_png_path).exists())
      .unwrap_or(false)
  }
}

#[cfg(target_os = "windows")]
mod imp {
  use super::*;
  use std::ffi::c_void;

  #[repr(C)]
  #[derive(Clone, Copy)]
  struct KEYBDINPUT {
    w_vk: u16,
    w_scan: u16,
    dw_flags: u32,
    time: u32,
    dw_extra_info: usize,
  }

  #[repr(C)]
  #[derive(Clone, Copy)]
  struct MOUSEINPUT {
    dx: i32,
    dy: i32,
    mouse_data: u32,
    dw_flags: u32,
    time: u32,
    dw_extra_info: usize,
  }

  #[repr(C)]
  #[derive(Clone, Copy)]
  union INPUT_UNION {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
    pad: [u8; 32],
  }

  #[repr(C)]
  #[derive(Clone, Copy)]
  struct INPUT {
    r#type: u32,
    u: INPUT_UNION,
  }

  const INPUT_MOUSE: u32 = 0;
  const INPUT_KEYBOARD: u32 = 1;
  const KEYEVENTF_KEYUP: u32 = 0x0002;
  const MOUSEEVENTF_LEFTDOWN: u32 = 0x0002;
  const MOUSEEVENTF_LEFTUP: u32 = 0x0004;
  const MOUSEEVENTF_RIGHTDOWN: u32 = 0x0008;
  const MOUSEEVENTF_RIGHTUP: u32 = 0x0010;

  #[link(name = "user32")]
  extern "system" {
    fn SendInput(c_inputs: u32, p_inputs: *const INPUT, cb_size: i32) -> u32;
    fn SetCursorPos(x: i32, y: i32) -> i32;
    fn GetForegroundWindow() -> *mut c_void;
    fn GetWindowTextW(hwnd: *mut c_void, lp_string: *mut u16, n_max_count: i32) -> i32;
  }

  fn key_to_vk(key: &str) -> Option<u16> {
    let lower = key.to_ascii_lowercase();
    if lower.len() == 1 {
      let b = lower.as_bytes()[0];
      if b.is_ascii_lowercase() {
        return Some((b - b'a' + 0x41) as u16);
      }
      if b.is_ascii_digit() {
        return Some(b as u16);
      }
    }
    match lower.as_str() {
      "enter" | "return" => Some(0x0D),
      "escape" | "esc" => Some(0x1B),
      "backspace" => Some(0x08),
      "tab" => Some(0x09),
      "space" => Some(0x20),
      "left" => Some(0x25),
      "up" => Some(0x26),
      "right" => Some(0x27),
      "down" => Some(0x28),
      "delete" => Some(0x2E),
      "control" | "ctrl" => Some(0x11),
      "shift" => Some(0x10),
      "alt" => Some(0x12),
      "meta" | "win" => Some(0x5B),
      _ => None,
    }
  }

  fn make_key_input(vk: u16, key_up: bool) -> INPUT {
    INPUT {
      r#type: INPUT_KEYBOARD,
      u: INPUT_UNION {
        ki: KEYBDINPUT {
          w_vk: vk,
          w_scan: 0,
          dw_flags: if key_up { KEYEVENTF_KEYUP } else { 0 },
          time: 0,
          dw_extra_info: 0,
        },
      },
    }
  }

  pub fn simulate_keyboard_tap(key: &str, modifiers: &[String]) -> bool {
    let Some(main_vk) = key_to_vk(key) else { return false; };
    let mod_vks: Vec<u16> = modifiers.iter().filter_map(|m| key_to_vk(m)).collect();
    let mut inputs = Vec::with_capacity(mod_vks.len() * 2 + 2);
    for &vk in &mod_vks {
      inputs.push(make_key_input(vk, false));
    }
    inputs.push(make_key_input(main_vk, false));
    inputs.push(make_key_input(main_vk, true));
    for &vk in mod_vks.iter().rev() {
      inputs.push(make_key_input(vk, true));
    }
    unsafe {
      SendInput(
        inputs.len() as u32,
        inputs.as_ptr(),
        std::mem::size_of::<INPUT>() as i32,
      ) == inputs.len() as u32
    }
  }

  pub fn simulate_paste() -> bool {
    simulate_keyboard_tap("v", &["control".to_string()])
  }

  pub fn simulate_mouse_move(x: i32, y: i32) -> bool {
    unsafe { SetCursorPos(x, y) != 0 }
  }

  pub fn simulate_mouse_click(x: Option<i32>, y: Option<i32>, button: &str, clicks: u32) -> bool {
    if let (Some(px), Some(py)) = (x, y) {
      unsafe { SetCursorPos(px, py); }
    }
    let (down_flag, up_flag) = if button.eq_ignore_ascii_case("right") {
      (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP)
    } else {
      (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP)
    };
    let mut inputs = Vec::with_capacity((clicks as usize) * 2);
    for _ in 0..clicks {
      inputs.push(INPUT {
        r#type: INPUT_MOUSE,
        u: INPUT_UNION {
          mi: MOUSEINPUT { dx: 0, dy: 0, mouse_data: 0, dw_flags: down_flag, time: 0, dw_extra_info: 0 },
        },
      });
      inputs.push(INPUT {
        r#type: INPUT_MOUSE,
        u: INPUT_UNION {
          mi: MOUSEINPUT { dx: 0, dy: 0, mouse_data: 0, dw_flags: up_flag, time: 0, dw_extra_info: 0 },
        },
      });
    }
    unsafe {
      SendInput(
        inputs.len() as u32,
        inputs.as_ptr(),
        std::mem::size_of::<INPUT>() as i32,
      ) == inputs.len() as u32
    }
  }

  pub fn get_active_window_info() -> (String, String) {
    unsafe {
      let hwnd = GetForegroundWindow();
      if hwnd.is_null() {
        return (String::new(), String::new());
      }
      let mut buf = [0u16; 512];
      let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
      let title = if len > 0 {
        String::from_utf16_lossy(&buf[..len as usize])
      } else {
        String::new()
      };
      (String::new(), title)
    }
  }

  pub fn read_current_folder_path() -> String {
    let ps = r#"$shell = New-Object -ComObject Shell.Application; $win = $shell.Windows() | Where-Object { $_.Name -like '*Explorer*' } | Select-Object -First 1; if ($win) { $win.Document.Folder.Self.Path }"#;
    Command::new("powershell")
      .args(["-NoProfile", "-NonInteractive", "-Command", ps])
      .output()
      .ok()
      .filter(|o| o.status.success())
      .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
      .unwrap_or_default()
  }

  pub fn read_current_browser_url() -> String {
    String::new()
  }

  pub fn extract_app_icon_png(app_path: &str, out_png_path: &str) -> bool {
    if let Some(parent) = Path::new(out_png_path).parent() {
      let _ = std::fs::create_dir_all(parent);
    }
    let escaped_in = app_path.replace('\'', "''");
    let escaped_out = out_png_path.replace('\'', "''");
    let ps = format!(
      "Add-Type -AssemblyName System.Drawing; $t = '{escaped_in}'; if ($t -like '*.lnk') {{ $s = (New-Object -ComObject WScript.Shell).CreateShortcut($t); if ($s.TargetPath -and (Test-Path $s.TargetPath)) {{ $t = $s.TargetPath }} }}; $ico = [System.Drawing.Icon]::ExtractAssociatedIcon($t); if ($ico) {{ $bmp = $ico.ToBitmap(); $bmp.Save('{escaped_out}', [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose(); $ico.Dispose() }}"
    );
    Command::new("powershell")
      .args(["-NoProfile", "-NonInteractive", "-Command", &ps])
      .output()
      .map(|o| o.status.success() && Path::new(out_png_path).exists())
      .unwrap_or(false)
  }
}

#[cfg(target_os = "linux")]
mod imp {
  use super::*;

  fn is_wayland() -> bool {
    std::env::var_os("WAYLAND_DISPLAY").is_some()
  }

  fn xdotool_key(key: &str) -> String {
    match key.to_ascii_lowercase().as_str() {
      "enter" | "return" => "Return".to_string(),
      "esc" | "escape" => "Escape".to_string(),
      "backspace" => "BackSpace".to_string(),
      "tab" => "Tab".to_string(),
      "space" => "space".to_string(),
      "left" => "Left".to_string(),
      "right" => "Right".to_string(),
      "up" => "Up".to_string(),
      "down" => "Down".to_string(),
      "delete" => "Delete".to_string(),
      other => other.to_string(),
    }
  }

  pub fn simulate_keyboard_tap(key: &str, modifiers: &[String]) -> bool {
    if is_wayland() {
      let mut args: Vec<String> = Vec::new();
      for m in modifiers {
        let mapped = match m.to_ascii_lowercase().as_str() {
          "control" | "ctrl" => "ctrl",
          "shift" => "shift",
          "alt" => "alt",
          "meta" | "super" => "logo",
          _ => continue,
        };
        args.push("-M".to_string());
        args.push(mapped.to_string());
      }
      args.push("-k".to_string());
      args.push(xdotool_key(key));
      if Command::new("wtype").args(&args).status().map(|s| s.success()).unwrap_or(false) {
        return true;
      }
    }

    let mut combo: Vec<String> = modifiers
      .iter()
      .filter_map(|m| match m.to_ascii_lowercase().as_str() {
        "control" | "ctrl" => Some("ctrl".to_string()),
        "shift" => Some("shift".to_string()),
        "alt" => Some("alt".to_string()),
        "meta" | "super" => Some("super".to_string()),
        _ => None,
      })
      .collect();
    combo.push(xdotool_key(key));
    Command::new("xdotool")
      .args(["key", "--clearmodifiers", &combo.join("+")])
      .status()
      .map(|s| s.success())
      .unwrap_or(false)
  }

  pub fn simulate_paste() -> bool {
    simulate_keyboard_tap("v", &["control".to_string()])
  }

  pub fn simulate_mouse_move(x: i32, y: i32) -> bool {
    Command::new("xdotool")
      .args(["mousemove", &x.to_string(), &y.to_string()])
      .status()
      .map(|s| s.success())
      .unwrap_or(false)
  }

  pub fn simulate_mouse_click(x: Option<i32>, y: Option<i32>, button: &str, clicks: u32) -> bool {
    if let (Some(px), Some(py)) = (x, y) {
      let _ = simulate_mouse_move(px, py);
    }
    let btn = if button.eq_ignore_ascii_case("right") { "3" } else { "1" };
    Command::new("xdotool")
      .args(["click", "--repeat", &clicks.to_string(), btn])
      .status()
      .map(|s| s.success())
      .unwrap_or(false)
  }

  pub fn get_active_window_info() -> (String, String) {
    let title = Command::new("xdotool")
      .args(["getactivewindow", "getwindowname"])
      .output()
      .ok()
      .filter(|o| o.status.success())
      .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
      .unwrap_or_default();
    (String::new(), title)
  }

  pub fn read_current_folder_path() -> String {
    String::new()
  }

  pub fn read_current_browser_url() -> String {
    String::new()
  }

  pub fn extract_app_icon_png(_app_path: &str, _out_png_path: &str) -> bool {
    false
  }
}

pub use imp::*;
