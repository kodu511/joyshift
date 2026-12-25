//! JoyShift: hold one controller button to control the PC with the others.
#![cfg_attr(not(feature = "simulate"), windows_subsystem = "windows")]
#![cfg_attr(not(windows), allow(dead_code))]

mod config;
mod engine;
mod mouse;
mod rumble;
mod switcher;
mod taps;
#[cfg(windows)]
mod win;

fn main() {
    #[cfg(windows)]
    win::run();
    #[cfg(not(windows))]
    eprintln!("JoyShift only runs on Windows.");
}
