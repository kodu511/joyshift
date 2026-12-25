//! Carries out actions, mostly by pressing the matching keyboard keys.

use std::{
    mem::size_of,
    ptr::{null, null_mut},
    sync::mpsc::SyncSender,
};

use windows_sys::Win32::UI::{
    Input::KeyboardAndMouse::{
        INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP,
        MOUSE_EVENT_FLAGS, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE,
        MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_WHEEL, MOUSEINPUT, SendInput, VK_DELETE, VK_DOWN,
        VK_LWIN, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PLAY_PAUSE, VK_MEDIA_PREV_TRACK, VK_MENU, VK_PRIOR, VK_SHIFT,
        VK_SNAPSHOT, VK_TAB, VK_VOLUME_DOWN, VK_VOLUME_MUTE, VK_VOLUME_UP,
    },
    Shell::ShellExecuteW,
    WindowsAndMessaging::SW_SHOWNORMAL,
};

use super::{games, log::log, wide};
use crate::{
    config::{Action, Config},
    engine::Output,
    mouse::{Motion, MouseButton},
};

const BRIGHTNESS_STEP: i32 = 10;

pub struct Windows {
    pub brightness: SyncSender<i32>,
    pub paused: bool,
    /// Actions since the window last asked, for it to show.
    pub done: Vec<String>,
    /// Alt stays down while the window switcher is open.
    alt_down: bool,
}

impl Windows {
    pub fn new(brightness: SyncSender<i32>) -> Self {
        Self {
            brightness,
            paused: false,
            done: vec![],
            alt_down: false,
        }
    }

    fn note(&mut self, action: &Action) {
        log!("action: {action}");
        self.done.push(action.to_string());
    }

    fn change_brightness(&self, step: i32) {
        // A full queue means the screen is still busy with earlier steps.
        let _ = self.brightness.try_send(step);
    }
}

impl Output for Windows {
    fn run(&mut self, action: &Action) {
        self.note(action);
        match action {
            Action::PlayPause => press(&[VK_MEDIA_PLAY_PAUSE]),
            Action::NextTrack => press(&[VK_MEDIA_NEXT_TRACK]),
            Action::PreviousTrack => press(&[VK_MEDIA_PREV_TRACK]),
            Action::VolumeUp => press(&[VK_VOLUME_UP]),
            Action::VolumeDown => press(&[VK_VOLUME_DOWN]),
            Action::Mute => press(&[VK_VOLUME_MUTE]),
            Action::ShowDesktop => press(&[VK_LWIN, b'D'.into()]),
            Action::Keys(keys) => press(keys),
            Action::BrightnessUp => self.change_brightness(BRIGHTNESS_STEP),
            Action::BrightnessDown => self.change_brightness(-BRIGHTNESS_STEP),
            Action::Open(target) => open(target, None),
            // The engine does these itself, sends them to switch_window, or drops them.
            Action::MouseMode | Action::NextWindow | Action::PreviousWindow | Action::None => {}
        }
    }

    fn switch_window(&mut self, forward: bool) {
        self.note(if forward {
            &Action::NextWindow
        } else {
            &Action::PreviousWindow
        });
        if !self.alt_down {
            send(&[key(VK_MENU, false)]);
            self.alt_down = true;
        }
        press(if forward { &[VK_TAB] } else { &[VK_SHIFT, VK_TAB] });
    }

    fn commit_window(&mut self) {
        if self.alt_down {
            send(&[key(VK_MENU, true)]);
            self.alt_down = false;
        }
    }

    fn mouse_button(&mut self, button: MouseButton, down: bool) {
        log!("mouse: {button:?} {}", if down { "down" } else { "up" });
        let flags = match (button, down) {
            (MouseButton::Left, true) => MOUSEEVENTF_LEFTDOWN,
            (MouseButton::Left, false) => MOUSEEVENTF_LEFTUP,
            (MouseButton::Right, true) => MOUSEEVENTF_RIGHTDOWN,
            (MouseButton::Right, false) => MOUSEEVENTF_RIGHTUP,
        };
        send(&[mouse(flags, [0; 2], 0)]);
    }

    fn blocked(&mut self, config: &Config) -> bool {
        if self.paused {
            return true;
        }
        let game = games::in_front(config);
        if let Some(app) = &game {
            log!("ignored, because {app} looks like a game");
        }
        game.is_some()
    }
}

fn key(code: u16, up: bool) -> INPUT {
    // Media, arrow and similar keys sit in the "extended" part of a keyboard.
    let extended = (VK_PRIOR..=VK_DOWN).contains(&code)
        || (VK_SNAPSHOT..=VK_DELETE).contains(&code)
        || (VK_VOLUME_MUTE..=VK_MEDIA_PLAY_PAUSE).contains(&code)
        || code == VK_LWIN;
    let flags = if extended { KEYEVENTF_EXTENDEDKEY } else { 0 } | if up { KEYEVENTF_KEYUP } else { 0 };
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: code,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn mouse(flags: MOUSE_EVENT_FLAGS, [dx, dy]: [i32; 2], wheel: i32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx,
                dy,
                mouseData: wheel as _,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

/// Moves the pointer and turns the wheel.
pub fn move_mouse(Motion { pointer, wheel, .. }: Motion) {
    let mut inputs = vec![];
    if pointer != [0; 2] {
        inputs.push(mouse(MOUSEEVENTF_MOVE, pointer, 0));
    }
    for (flags, amount) in [(MOUSEEVENTF_HWHEEL, wheel[0]), (MOUSEEVENTF_WHEEL, wheel[1])] {
        if amount != 0 {
            inputs.push(mouse(flags, [0; 2], amount));
        }
    }
    if !inputs.is_empty() {
        send(&inputs);
    }
}

/// Where the pointer is.
#[cfg(feature = "simulate")]
pub fn pointer() -> [i32; 2] {
    let mut at = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
    unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut at) };
    [at.x, at.y]
}

fn send(inputs: &[INPUT]) {
    let accepted = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32) };
    if accepted as usize != inputs.len() {
        log!("Windows accepted {accepted} of {} key or mouse events", inputs.len());
    }
}

/// Presses keys in order and lets go in reverse.
fn press(codes: &[u16]) {
    let down = codes.iter().map(|&c| key(c, false));
    let up = codes.iter().rev().map(|&c| key(c, true));
    send(&down.chain(up).collect::<Vec<_>>());
}

/// Starts a program, file or web address, as if typed into the Run box.
/// Runs on its own thread because Windows can take a moment.
pub fn open(target: &str, argument: Option<&str>) {
    let name = target.to_string();
    let file = wide(target);
    let argument = argument.map(|a| wide(&format!("\"{a}\"")));
    std::thread::spawn(move || {
        let argument = argument.as_ref().map_or(null(), |a| a.as_ptr());
        let result = unsafe {
            ShellExecuteW(
                null_mut(),
                wide("open").as_ptr(),
                file.as_ptr(),
                argument,
                null(),
                SW_SHOWNORMAL,
            )
        };
        if result as usize <= 32 {
            log!("could not open {name}: Windows error {}", result as usize);
        }
    });
}
