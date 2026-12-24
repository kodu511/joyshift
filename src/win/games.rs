//! Guesses whether a game is being played.

use std::{mem::size_of, path::Path};

use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, RECT},
    Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
    System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW},
    UI::{
        Shell::{QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState},
        WindowsAndMessaging::{
            GWL_STYLE, GetForegroundWindow, GetWindowLongW, GetWindowRect, GetWindowThreadProcessId, IsZoomed,
            WS_CAPTION,
        },
    },
};

use crate::config::Config;

/// Returns the program in front if it looks like a game: a full-screen program
/// that is not a known video app, or one listed under "games".
pub fn in_front(config: &Config) -> Option<String> {
    let window = unsafe { GetForegroundWindow() };
    if window.is_null() {
        return None;
    }
    let app = program(window);
    if app.is_some() && app == own_program() {
        return None;
    }
    let listed = |list: &[String]| {
        app.as_ref()
            .is_some_and(|app| list.iter().any(|l| l.eq_ignore_ascii_case(app)))
    };
    // The desktop belongs to explorer.exe and also covers the screen.
    let desktop = app.as_ref().is_some_and(|app| app.eq_ignore_ascii_case("explorer.exe"));
    let game = listed(&config.games)
        || !desktop && !listed(&config.video_apps) && (covers_screen(window) || exclusive_full_screen());
    game.then(|| app.unwrap_or_else(|| "an unknown program".into()))
}

fn own_program() -> Option<String> {
    Some(
        std::env::current_exe()
            .ok()?
            .file_name()?
            .to_string_lossy()
            .into_owned(),
    )
}

/// The program file of a window, such as "chrome.exe".
fn program(window: HWND) -> Option<String> {
    let mut path = [0u16; 1024];
    let mut length = path.len() as u32;
    let ok = unsafe {
        let mut id = 0;
        GetWindowThreadProcessId(window, &mut id);
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id);
        if process.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut length);
        CloseHandle(process);
        ok != 0
    };
    let path = String::from_utf16_lossy(&path[..length as usize]);
    ok.then(|| {
        Path::new(&path)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    })
}

fn covers_screen(window: HWND) -> bool {
    unsafe {
        let has_title_bar = GetWindowLongW(window, GWL_STYLE) as u32 & WS_CAPTION == WS_CAPTION;
        if has_title_bar && IsZoomed(window) != 0 {
            return false; // an ordinary maximized window
        }
        let mut w: RECT = std::mem::zeroed();
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = size_of::<MONITORINFO>() as u32;
        if GetWindowRect(window, &mut w) == 0
            || GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mut info) == 0
        {
            return false;
        }
        let s = info.rcMonitor;
        w.left <= s.left && w.top <= s.top && w.right >= s.right && w.bottom >= s.bottom
    }
}

fn exclusive_full_screen() -> bool {
    let mut state = 0;
    unsafe { SHQueryUserNotificationState(&mut state) == 0 && state == QUNS_RUNNING_D3D_FULL_SCREEN }
}
