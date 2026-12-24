//! Writes joyshift-log.txt, replaced at each start.

use std::{
    fs::File,
    io::Write,
    path::Path,
    sync::{Mutex, OnceLock},
    time::Instant,
};

static LOG: OnceLock<(Mutex<File>, Instant)> = OnceLock::new();

pub fn start(path: &Path) {
    // Without a log the program still works, so a failure here is ignored.
    if let Ok(file) = File::create(path) {
        let _ = LOG.set((Mutex::new(file), Instant::now()));
    }
}

pub fn write(line: std::fmt::Arguments) {
    if let Some((file, started)) = LOG.get() {
        let _ = writeln!(file.lock().unwrap(), "{:9.2}s  {line}", started.elapsed().as_secs_f32());
    }
}

macro_rules! log {
    ($($arg:tt)*) => { $crate::win::log::write(format_args!($($arg)*)) };
}
pub(crate) use log;
