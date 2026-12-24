//! The Windows side: tray icon, controllers and actions.

mod audio;
mod brightness;
mod games;
mod log;
mod output;
mod pads;

use std::{
    path::PathBuf,
    ptr::null,
    sync::{
        Arc, Mutex,
        mpsc::{self, Sender},
    },
    thread,
};

use tray_icon::{
    Icon, TrayIconBuilder,
    menu::{CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu},
};
use windows_sys::Win32::{
    Foundation::{ERROR_ALREADY_EXISTS, GetLastError},
    System::Threading::{CreateMutexW, GetCurrentThreadId},
    UI::WindowsAndMessaging::{
        DispatchMessageW, GetMessageW, MB_ICONWARNING, MB_OK, MB_SETFOREGROUND, MSG, MessageBoxW, PostThreadMessageW,
        TranslateMessage, WM_APP,
    },
};

use crate::config::{self, Config, Strength, Vibration};
use log::log;
use pads::Command;

const NAME: &str = "Joyshift";
/// Tells the tray thread that `Status` has changed.
const STATUS_CHANGED: u32 = WM_APP + 1;

/// What the controller thread reports to the tray.
enum Status {
    Connected(Vec<String>),
    Failed(String),
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn message(text: &str) {
    let (text, title) = (wide(text), wide(NAME));
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONWARNING | MB_SETFOREGROUND,
        );
    }
}

pub fn run() {
    // Two copies would both react to every press. The handle stays open until the program ends.
    let already_running = unsafe {
        CreateMutexW(null(), 0, wide("Local\\JoyshiftRunning").as_ptr());
        GetLastError() == ERROR_ALREADY_EXISTS
    };
    if already_running {
        return message("Joyshift is already running. Look for its icon near the clock.");
    }
    if let Err(e) = start() {
        log!("{e}");
        message(&e);
    }
}

fn start() -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let folder = exe.parent().map(PathBuf::from).unwrap_or_default();
    log::start(&folder.join("joyshift-log.txt"));
    let config_path = folder.join("config.json");
    let config = config::load(&config_path).unwrap_or_else(|e| {
        message(&format!("{e}\n\nThe standard buttons are used until this is fixed."));
        Config::default()
    });

    let item = |text: &str, enabled| MenuItem::new(text, enabled, None);
    let status_item = item("No controller connected", false);
    let pause = CheckMenuItem::new("Pause", true, false, None);
    let mut vibration = config.vibration;
    let vibrate = CheckMenuItem::new("Vibrate with sound", true, vibration.on, None);
    let strengths = [
        ("Light", Strength::Light),
        ("Medium", Strength::Medium),
        ("Strong", Strength::Strong),
    ]
    .map(|(name, s)| (CheckMenuItem::new(name, true, vibration.strength == s, None), s));
    let strength_menu = Submenu::with_items(
        "Vibration strength",
        true,
        &[&strengths[0].0, &strengths[1].0, &strengths[2].0],
    )
    .map_err(|e| format!("Could not make the menu: {e}"))?;
    let show_vibration = |v: Vibration| {
        vibrate.set_checked(v.on);
        strengths
            .iter()
            .for_each(|(item, s)| item.set_checked(*s == v.strength));
    };
    let edit = item("Edit buttons", true);
    let reload = item("Reload buttons", true);
    let quit = item("Quit", true);
    let line = PredefinedMenuItem::separator;
    let menu = Menu::with_items(&[
        &status_item,
        &line(),
        &vibrate,
        &strength_menu,
        &line(),
        &pause,
        &edit,
        &reload,
        &line(),
        &quit,
    ])
    .map_err(|e| format!("Could not make the menu: {e}"))?;
    let _tray = TrayIconBuilder::new()
        .with_tooltip(NAME)
        .with_icon(icon())
        .with_menu(Box::new(menu))
        .build()
        .map_err(|e| format!("Could not add the icon near the clock: {e}"))?;

    let status = Arc::new(Mutex::new(Status::Connected(vec![])));
    let (commands, inbox) = mpsc::channel();
    let controllers = {
        let status = status.clone();
        let tray_thread = unsafe { GetCurrentThreadId() };
        let report = move |new: Status| {
            *status.lock().unwrap() = new;
            unsafe { PostThreadMessageW(tray_thread, STATUS_CHANGED, 0, 0) };
        };
        thread::spawn(move || {
            if let Err(e) = pads::read(config, inbox, &report) {
                log!("{e}");
                report(Status::Failed(e));
            }
        })
    };
    let tell = |sender: &Sender<Command>, command| {
        // Fails only if the controller thread has stopped, which it reports itself.
        let _ = sender.send(command);
    };

    let mut msg: MSG = unsafe { std::mem::zeroed() };
    'running: while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
        if msg.hwnd.is_null() && msg.message == STATUS_CHANGED {
            match &*status.lock().unwrap() {
                Status::Connected(names) if names.is_empty() => status_item.set_text("No controller connected"),
                Status::Connected(names) => status_item.set_text(format!("Connected: {}", names.join(", "))),
                Status::Failed(e) => return Err(format!("Could not read controllers: {e}")),
            }
            continue;
        }
        unsafe {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        while let Ok(event) = MenuEvent::receiver().try_recv() {
            if event.id == pause.id() {
                tell(&commands, Command::Pause(pause.is_checked()));
            } else if event.id == edit.id() {
                output::open("notepad.exe", Some(&config_path.to_string_lossy()));
            } else if event.id == reload.id() {
                match config::load(&config_path) {
                    Ok(config) => {
                        vibration = config.vibration;
                        show_vibration(vibration);
                        tell(&commands, Command::Config(config));
                    }
                    Err(e) => message(&format!("{e}\n\nYour previous buttons are still in use.")),
                }
            } else if event.id == quit.id() {
                break 'running;
            } else {
                if event.id == vibrate.id() {
                    vibration.on = vibrate.is_checked();
                } else if let Some((_, strength)) = strengths.iter().find(|(item, _)| event.id == item.id()) {
                    vibration.strength = *strength;
                } else {
                    continue;
                }
                show_vibration(vibration);
                tell(&commands, Command::Vibration(vibration));
                if let Err(e) = config::save_vibration(&config_path, vibration) {
                    message(&format!("{e}\n\nThe vibration setting works until you quit."));
                }
            }
        }
    }
    drop(commands); // the controller thread lets go of all keys and stops
    let _ = controllers.join();
    Ok(())
}

/// Draws a small controller, so the program needs no separate icon file.
fn icon() -> Icon {
    const N: i32 = 32;
    let mut pixels = Vec::with_capacity((N * N * 4) as usize);
    for y in 0..N {
        for x in 0..N {
            let near = |cx, cy, r| (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r * r;
            let body = (8..=23).contains(&x) && (8..=20).contains(&y) || near(8, 16, 8) || near(23, 16, 8);
            let cross =
                (5..=11).contains(&x) && (14..=16).contains(&y) || (7..=9).contains(&x) && (12..=18).contains(&y);
            pixels.extend(if cross || near(21, 17, 1) || near(25, 13, 1) {
                [0xFF, 0xFF, 0xFF, 0xFF]
            } else if body {
                [0x2F, 0x80, 0xED, 0xFF]
            } else {
                [0; 4]
            });
        }
    }
    Icon::from_rgba(pixels, N as u32, N as u32).expect("the icon has the right size")
}
