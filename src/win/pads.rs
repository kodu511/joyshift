//! Reads controllers with SDL, which covers Xbox, PlayStation and most others.

use std::{
    collections::HashMap,
    ffi::CStr,
    ptr::NonNull,
    sync::mpsc::{Receiver, TryRecvError, sync_channel},
    thread,
    time::{Duration, Instant},
};

use sdl3_sys::everything::*;

use super::{Status, audio::Listener, brightness, games, log::log, output::Windows};
use crate::{
    config::{Config, Strength, Vibration},
    engine::Engine,
    rumble::Motors,
};

pub enum Command {
    Pause(bool),
    Config(Config),
    Vibration(Vibration),
}

const POLL: Duration = Duration::from_millis(8);
/// How often the vibration changes. Bluetooth controllers cannot take much more.
const VIBRATE_EVERY: Duration = Duration::from_millis(24);
/// The controller stops by itself after this long, in case the program does.
const VIBRATE_FOR_MS: u32 = 150;
const GAME_CHECK_EVERY: Duration = Duration::from_millis(500);

// Triggers report how far they are pulled, from 0 to 32767. The gap between
// the two limits stops a half-pulled trigger from flickering.
const TRIGGER_ON: i16 = 16000;
const TRIGGER_OFF: i16 = 8000;
const TRIGGERS: [(SDL_GamepadAxis, &str); 2] = [
    (SDL_GAMEPAD_AXIS_LEFT_TRIGGER, "lt"),
    (SDL_GAMEPAD_AXIS_RIGHT_TRIGGER, "rt"),
];

struct Pad {
    handle: NonNull<SDL_Gamepad>,
    name: String,
    pulled: [bool; 2],
}

/// Vibrates every controller along with the sound.
struct Vibrator {
    settings: Vibration,
    listener: Option<Listener>,
    next: Instant,
    next_game_check: Instant,
    game: bool,
    running: bool,
}

impl Vibrator {
    fn new(settings: Vibration) -> Self {
        let now = Instant::now();
        let mut new = Self {
            settings,
            listener: None,
            next: now,
            next_game_check: now,
            game: false,
            running: false,
        };
        new.set(settings);
        new
    }

    fn set(&mut self, settings: Vibration) {
        self.settings = settings;
        if !settings.on {
            self.listener = None;
        } else if self.listener.is_none() {
            self.listener = Some(Listener::start());
        }
    }

    fn update(&mut self, now: Instant, config: &Config, paused: bool, pads: &HashMap<SDL_JoystickID, Pad>) {
        if now < self.next {
            return;
        }
        self.next = now + VIBRATE_EVERY;
        if self.listener.is_some() && now >= self.next_game_check {
            self.next_game_check = now + GAME_CHECK_EVERY;
            // A game has its own vibration, which this would fight with.
            let game = games::in_front(config);
            if game.is_some() != self.game {
                log!(
                    "vibration: {}",
                    game.as_deref()
                        .map_or("back on".into(), |app| format!("off during {app}"))
                );
            }
            self.game = game.is_some();
        }
        let motors = match &self.listener {
            Some(listener) if !paused && !self.game => listener.motors(),
            _ => Motors::default(),
        };
        let run = motors != Motors::default();
        if !run && !self.running {
            return; // already still, so leave the controller alone
        }
        self.running = run;
        let scale = match self.settings.strength {
            Strength::Light => 0.35,
            Strength::Medium => 0.65,
            Strength::Strong => 1.0,
        };
        let power = |motor: f32| (motor * scale * f32::from(u16::MAX)) as u16;
        for pad in pads.values() {
            unsafe {
                SDL_RumbleGamepad(
                    pad.handle.as_ptr(),
                    power(motors.low),
                    power(motors.high),
                    VIBRATE_FOR_MS,
                );
            }
        }
    }
}

fn button_name(button: SDL_GamepadButton) -> Option<&'static str> {
    Some(match button {
        SDL_GAMEPAD_BUTTON_SOUTH => "a",
        SDL_GAMEPAD_BUTTON_EAST => "b",
        SDL_GAMEPAD_BUTTON_WEST => "x",
        SDL_GAMEPAD_BUTTON_NORTH => "y",
        SDL_GAMEPAD_BUTTON_LEFT_SHOULDER => "lb",
        SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER => "rb",
        SDL_GAMEPAD_BUTTON_DPAD_UP => "up",
        SDL_GAMEPAD_BUTTON_DPAD_DOWN => "down",
        SDL_GAMEPAD_BUTTON_DPAD_LEFT => "left",
        SDL_GAMEPAD_BUTTON_DPAD_RIGHT => "right",
        SDL_GAMEPAD_BUTTON_BACK => "view",
        SDL_GAMEPAD_BUTTON_START => "menu",
        SDL_GAMEPAD_BUTTON_GUIDE => "home",
        SDL_GAMEPAD_BUTTON_LEFT_STICK => "ls",
        SDL_GAMEPAD_BUTTON_RIGHT_STICK => "rs",
        _ => return None,
    })
}

fn text(pointer: *const std::ffi::c_char) -> String {
    if pointer.is_null() {
        return "unknown".into();
    }
    unsafe { CStr::from_ptr(pointer) }.to_string_lossy().into_owned()
}

/// Runs until the tray drops its end of `commands`.
pub fn read(config: Config, commands: Receiver<Command>, report: &dyn Fn(Status)) -> Result<(), String> {
    unsafe {
        // Without these, SDL ignores controllers while another window is in front.
        SDL_SetHint(SDL_HINT_JOYSTICK_ALLOW_BACKGROUND_EVENTS, c"1".as_ptr());
        SDL_SetHint(SDL_HINT_JOYSTICK_THREAD, c"1".as_ptr());
        if !SDL_Init(SDL_INIT_GAMEPAD) {
            return Err(text(SDL_GetError()));
        }
    }
    let (steps, inbox) = sync_channel(8);
    thread::spawn(move || brightness::worker(inbox));
    let mut vibrator = Vibrator::new(config.vibration);
    let mut engine = Engine::new(config, Windows::new(steps));
    let mut pads: HashMap<SDL_JoystickID, Pad> = HashMap::new();
    #[cfg(feature = "simulate")]
    simulate();

    loop {
        match commands.try_recv() {
            Ok(Command::Pause(paused)) => {
                log!("paused: {paused}");
                engine.cancel();
                engine.output.paused = paused;
            }
            Ok(Command::Config(config)) => {
                log!("buttons reloaded");
                vibrator.set(config.vibration);
                engine.set_config(config);
            }
            Ok(Command::Vibration(settings)) => {
                log!("vibration: {settings:?}");
                vibrator.set(settings);
            }
            Err(TryRecvError::Empty) => {}
            Err(TryRecvError::Disconnected) => break,
        }
        let now = Instant::now();
        let mut event = SDL_Event::default();
        while unsafe { SDL_PollEvent(&mut event) } {
            match event.event_type() {
                SDL_EVENT_GAMEPAD_ADDED => {
                    let id = unsafe { event.gdevice.which };
                    if pads.contains_key(&id) {
                        continue;
                    }
                    let Some(handle) = NonNull::new(unsafe { SDL_OpenGamepad(id) }) else {
                        log!("could not open a controller: {}", text(SDL_GetError()));
                        continue;
                    };
                    let name = text(unsafe { SDL_GetGamepadName(handle.as_ptr()) });
                    log!("connected: {name}");
                    pads.insert(
                        id,
                        Pad {
                            handle,
                            name,
                            pulled: [false; 2],
                        },
                    );
                    report(connected(&pads));
                }
                SDL_EVENT_GAMEPAD_REMOVED => {
                    let id = unsafe { event.gdevice.which };
                    if let Some(pad) = pads.remove(&id) {
                        log!("disconnected: {}", pad.name);
                        engine.disconnect(id.0);
                        unsafe { SDL_CloseGamepad(pad.handle.as_ptr()) };
                        report(connected(&pads));
                    }
                }
                SDL_EVENT_GAMEPAD_BUTTON_DOWN | SDL_EVENT_GAMEPAD_BUTTON_UP => {
                    let b = unsafe { event.gbutton };
                    let Some(name) = button_name(SDL_GamepadButton(b.button.into())) else {
                        continue;
                    };
                    if b.down {
                        engine.press(b.which.0, name, now);
                    } else {
                        engine.release(b.which.0, name);
                    }
                }
                _ => {}
            }
        }
        for (id, pad) in &mut pads {
            for (pulled, (axis, name)) in pad.pulled.iter_mut().zip(TRIGGERS) {
                let value = unsafe { SDL_GetGamepadAxis(pad.handle.as_ptr(), axis) };
                if !*pulled && value > TRIGGER_ON {
                    *pulled = true;
                    engine.press(id.0, name, now);
                } else if *pulled && value < TRIGGER_OFF {
                    *pulled = false;
                    engine.release(id.0, name);
                }
            }
        }
        engine.tick(now);
        vibrator.update(now, engine.config(), engine.output.paused, &pads);
        thread::sleep(POLL);
    }

    engine.cancel();
    unsafe {
        for pad in pads.values() {
            SDL_CloseGamepad(pad.handle.as_ptr());
        }
        SDL_Quit();
    }
    Ok(())
}

fn connected(pads: &HashMap<SDL_JoystickID, Pad>) -> Status {
    Status::Connected(pads.values().map(|p| p.name.clone()).collect())
}

#[cfg(feature = "simulate")]
unsafe extern "C" fn log_rumble(_: *mut std::ffi::c_void, low: u16, high: u16) -> bool {
    log!(
        "simulate: motors {}% and {}%",
        u32::from(low) * 100 / 65535,
        u32::from(high) * 100 / 65535
    );
    true
}

/// Plugs in a simulated controller and plays a fixed set of presses.
#[cfg(feature = "simulate")]
fn simulate() {
    let description = SDL_VirtualJoystickDesc {
        r#type: SDL_JOYSTICK_TYPE_GAMEPAD.0 as u16,
        naxes: 6,
        nbuttons: 15,
        button_mask: 0x7FFF,
        axis_mask: 0x3F,
        name: c"Simulated controller".as_ptr(),
        Rumble: Some(log_rumble),
        ..Default::default()
    };
    let stick = unsafe { SDL_OpenJoystick(SDL_AttachVirtualJoystick(&description)) } as usize;
    thread::spawn(move || {
        let wait = |ms| thread::sleep(Duration::from_millis(ms));
        let set = |button: SDL_GamepadButton, down| unsafe {
            SDL_SetJoystickVirtualButton(stick as *mut SDL_Joystick, button.0, down);
        };
        let tap = |button, ms| {
            set(button, true);
            wait(ms);
            set(button, false);
            wait(60);
        };
        let trigger = |value| unsafe {
            SDL_SetJoystickVirtualAxis(stick as *mut SDL_Joystick, SDL_GAMEPAD_AXIS_RIGHT_TRIGGER.0, value);
        };
        trigger(i16::MIN);
        wait(1000);
        log!("simulate: A alone, expect no action");
        tap(SDL_GAMEPAD_BUTTON_SOUTH, 60);
        log!("simulate: holding View");
        set(SDL_GAMEPAD_BUTTON_BACK, true);
        wait(60);
        tap(SDL_GAMEPAD_BUTTON_SOUTH, 60);
        tap(SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER, 60);
        tap(SDL_GAMEPAD_BUTTON_DPAD_UP, 650);
        tap(SDL_GAMEPAD_BUTTON_DPAD_RIGHT, 60);
        trigger(i16::MAX);
        wait(200);
        trigger(i16::MIN);
        wait(60);
        set(SDL_GAMEPAD_BUTTON_BACK, false);
        log!("simulate: finished");
    });
}
