//! Listens to whatever the PC is playing and works out the vibration.

use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use windows::Win32::{
    Media::{
        Audio::{
            AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
            AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, EDataFlow, IAudioCaptureClient, IAudioClient, IMMDevice,
            IMMDeviceEnumerator, MMDeviceEnumerator, WAVEFORMATEX, eConsole,
        },
        Multimedia::WAVE_FORMAT_IEEE_FLOAT,
    },
    System::Com::{CLSCTX_ALL, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx, CoTaskMemFree},
};
use windows::core::Result;

use super::log::log;
use crate::config::SoundMode;
use crate::rumble::{Bass, Motors};

#[cfg(not(feature = "simulate"))]
const SOURCE: EDataFlow = windows::Win32::Media::Audio::eRender;
#[cfg(not(feature = "simulate"))]
const LOOPBACK: u32 = windows::Win32::Media::Audio::AUDCLNT_STREAMFLAGS_LOOPBACK;
// Wine cannot listen to speakers, so the simulated version uses the recording device.
#[cfg(feature = "simulate")]
const SOURCE: EDataFlow = windows::Win32::Media::Audio::eCapture;
#[cfg(feature = "simulate")]
const LOOPBACK: u32 = 0;

const RATE: u32 = 48000;
const CHANNELS: usize = 2;
const POLL: Duration = Duration::from_millis(8);
const MOVIE_POLL: Duration = Duration::from_millis(4);
/// Windows sends nothing at all while nothing plays.
const QUIET_AFTER: Duration = Duration::from_millis(60);

/// Listens until dropped.
pub struct Listener {
    output: Arc<Mutex<(SoundMode, Motors)>>,
    stop: Arc<AtomicBool>,
}

impl Listener {
    pub fn start(mode: SoundMode) -> Self {
        let listener = Self {
            output: Arc::new(Mutex::new((mode, Motors::default()))),
            stop: Arc::default(),
        };
        let (output, stop) = (listener.output.clone(), listener.stop.clone());
        thread::spawn(move || {
            unsafe {
                // This only fails if the thread was already set up another way, which it was not.
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            let mut last_error = String::new();
            while !stop.load(Ordering::Relaxed) {
                // Returns when the user changes the speakers or unplugs headphones, so start again.
                if let Err(e) = listen(&output, &stop) {
                    let error = e.to_string();
                    if error != last_error {
                        log!("sound: {error}. Trying again every second.");
                        last_error = error;
                    }
                    thread::sleep(Duration::from_secs(1));
                }
                output.lock().unwrap().1 = Motors::default();
            }
        });
        listener
    }

    pub fn set_mode(&self, mode: SoundMode) {
        *self.output.lock().unwrap() = (mode, Motors::default());
    }

    pub fn motors(&self) -> Motors {
        self.output.lock().unwrap().1
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

fn device_id(device: &IMMDevice) -> Result<String> {
    unsafe {
        let id = device.GetId()?;
        let text = String::from_utf16_lossy(id.as_wide());
        CoTaskMemFree(Some(id.0 as *const _));
        Ok(text)
    }
}

/// Listens to the current speakers until they change or `stop` is set.
fn listen(output: &Mutex<(SoundMode, Motors)>, stop: &AtomicBool) -> Result<()> {
    unsafe {
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let speakers = devices.GetDefaultAudioEndpoint(SOURCE, eConsole)?;
        let id = device_id(&speakers)?;
        let client: IAudioClient = speakers.Activate(CLSCTX_ALL, None)?;
        let frame = (CHANNELS * size_of::<f32>()) as u16;
        let format = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT as u16,
            nChannels: CHANNELS as u16,
            nSamplesPerSec: RATE,
            nAvgBytesPerSec: RATE * u32::from(frame),
            nBlockAlign: frame,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        // "Loopback" records what the speakers play. The other two let Windows convert to our format.
        let flags = LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        let buffer = 2_000_000; // 0.2 seconds, in units of 100 ns
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, buffer, 0, &format, None)?;
        let capture: IAudioCaptureClient = client.GetService()?;
        client.Start()?;
        log!("sound: listening to the speakers");

        let mut mode = output.lock().unwrap().0;
        let mut bass = Bass::new(RATE as f32, mode);
        let mut heard = Instant::now();
        let mut idle = false;
        let mut checked = Instant::now();
        while !stop.load(Ordering::Relaxed) {
            while capture.GetNextPacketSize()? > 0 {
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
                capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                let selected = output.lock().unwrap().0;
                if selected != mode {
                    mode = selected;
                    bass = Bass::new(RATE as f32, mode);
                }
                let silent = flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0;
                let result = if silent || data.is_null() {
                    bass.feed(std::iter::repeat_n(0.0, frames as usize))
                } else {
                    let samples = std::slice::from_raw_parts(data as *const f32, frames as usize * CHANNELS);
                    bass.feed(
                        samples
                            .chunks_exact(CHANNELS)
                            .map(|f| f.iter().sum::<f32>() / CHANNELS as f32),
                    )
                };
                capture.ReleaseBuffer(frames)?;
                let mut current = output.lock().unwrap();
                if current.0 == mode {
                    current.1 = result;
                }
                heard = Instant::now();
                idle = false;
            }
            let movie = mode == SoundMode::Movie;
            let timeout = if movie { QUIET_AFTER / 2 } else { QUIET_AFTER };
            if !idle && heard.elapsed() > timeout {
                output.lock().unwrap().1 = Motors::default();
                // Some endpoints stop sending packets entirely. Discard the
                // old scene before the next packet can wake its motors.
                if movie {
                    bass = Bass::new(RATE as f32, mode);
                }
                idle = true;
            }
            if checked.elapsed() > Duration::from_secs(1) {
                checked = Instant::now();
                if device_id(&devices.GetDefaultAudioEndpoint(SOURCE, eConsole)?)? != id {
                    log!("sound: the speakers changed");
                    return Ok(());
                }
            }
            thread::sleep(if movie { MOVIE_POLL } else { POLL });
        }
        client.Stop()
    }
}
