//! Reads controllers with SDL, which covers Xbox, PlayStation and most others.

use std::{
    collections::HashMap,
    ffi::CStr,
    ptr::NonNull,
    sync::mpsc::{Receiver, TryRecvError, sync_channel},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use sdl3_sys::everything::*;

use super::{
    audio::Listener,
    brightness, games,
    log::log,
    output::{self, Windows},
    switcher::{Happened, Switcher},
    window::Show,
};
use crate::{
    config::{Config, MouseSettings, SoundMode, Vibration},
    engine::{Engine, Output},
    mouse::Mouse,
    rumble::Motors,
    switcher::{Chord, Stepper, bump, sweep},
    taps::Taps,
};

pub enum Command {
    Pause(bool),
    /// Turns mouse mode on or off.
    Mouse(bool),
    Config(Config),
    Vibration(Vibration),
    MouseSettings(MouseSettings),
    /// Send the window everything, now and as it changes.
    WindowOpened,
    WindowClosed,
}

const POLL: Duration = Duration::from_millis(8);
/// How often the window hears about changes.
const SHOW_EVERY: Duration = Duration::from_millis(16);
/// How often the vibration changes. Bluetooth controllers cannot take much more.
const VIBRATE_EVERY: Duration = Duration::from_millis(16);
/// How soon the same strength is sent again, so that the controller keeps going.
const REPEAT_EVERY: Duration = Duration::from_millis(80);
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
    kind: &'static str,
    /// When it connected, in milliseconds since 1970.
    since: u64,
    /// Whether it can tell how it is held.
    motion: bool,
    pulled: [bool; 2],
}

impl Pad {
    /// Motion uses battery, so it runs only while the window shows it.
    fn sense_motion(&self, on: bool) {
        if self.motion {
            unsafe { SDL_SetGamepadSensorEnabled(self.handle.as_ptr(), SDL_SENSOR_ACCEL, on) };
        }
    }
}

/// Vibrates every controller, along with the sound and with taps.
struct Vibrator {
    taps: Taps,
    settings: Vibration,
    listener: Option<Listener>,
    next: Instant,
    next_game_check: Instant,
    game: bool,
    running: bool,
    /// The strengths sent last, and when.
    sent: ([u16; 2], Instant),
    /// What the motors do now, for the window.
    shown: [f32; 2],
}

impl Vibrator {
    fn new(settings: Vibration) -> Self {
        let now = Instant::now();
        let mut new = Self {
            taps: Taps::default(),
            settings,
            listener: None,
            next: now,
            next_game_check: now,
            game: false,
            running: false,
            sent: ([0; 2], now),
            shown: [0.0; 2],
        };
        new.set(settings);
        new
    }

    fn set(&mut self, settings: Vibration) {
        if !settings.on {
            self.listener = None;
        } else if let Some(listener) = &self.listener {
            if settings.mode != self.settings.mode {
                listener.set_mode(settings.mode);
            }
        } else {
            self.listener = Some(Listener::start(settings.mode));
        }
        self.settings = settings;
    }

    fn update(&mut self, now: Instant, config: &Config, paused: bool, pads: &HashMap<SDL_JoystickID, Pad>) {
        // Send new movie impacts and stops on the next poll. Keep the
        // normal Bluetooth interval for changes in a continuous rumble.
        let early = now < self.next;
        if early && (self.settings.mode != SoundMode::Movie || self.listener.is_none()) {
            return;
        }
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
        let scale = f32::from(self.settings.strength) / 100.0;
        let sound = [motors.low * scale, motors.high * scale];
        if early {
            let stopped = sound == [0.0; 2] && self.shown != [0.0; 2];
            let impact = sound[1] > self.shown[1] || sound[0] > self.shown[0] + 0.25;
            if !stopped && !impact {
                return;
            }
        }
        self.next = now + VIBRATE_EVERY;
        // The window shows only the sound. Taps would look like beats there.
        self.shown = sound;
        let taps = self.taps.motors(now);
        let run = motors != Motors::default() || taps != [0.0; 2];
        if !run && !self.running {
            return; // already still, so leave the controller alone
        }
        self.running = run;
        let power = [0, 1].map(|side| (self.shown[side].max(taps[side]) * f32::from(u16::MAX)) as u16);
        if run && power == self.sent.0 && now < self.sent.1 + REPEAT_EVERY {
            return;
        }
        self.sent = (power, now);
        for pad in pads.values() {
            unsafe {
                SDL_RumbleGamepad(pad.handle.as_ptr(), power[0], power[1], VIBRATE_FOR_MS);
            }
        }
    }
}

/// Moves the pointer and scrolls while mouse mode is on.
struct Pointer {
    mouse: Mouse,
    settings: MouseSettings,
    next_game_check: Instant,
    game: bool,
    /// The window switcher has the sticks.
    switching: bool,
    /// What the tray and the window were told last.
    shown: Option<bool>,
}

impl Pointer {
    fn update(
        &mut self,
        now: Instant,
        engine: &mut Engine<Windows>,
        pads: &HashMap<SDL_JoystickID, Pad>,
        taps: &mut Taps,
        show: &dyn Fn(Show),
    ) {
        let on = engine.mouse_mode();
        if self.shown != Some(on) {
            log!("mouse mode: {on}");
            self.shown = Some(on);
            show(Show::Mouse { on });
        }
        if !on {
            return;
        }
        if now >= self.next_game_check {
            self.next_game_check = now + GAME_CHECK_EVERY;
            // A game reads the sticks itself.
            self.game = games::in_front(engine.config()).is_some();
        }
        engine.set_mouse_waits(engine.output.paused || self.game || self.switching);
        if !engine.mouse_works() {
            self.mouse = Mouse::default();
            return;
        }
        let stick = |pad: &Pad, x, y| {
            [x, y].map(|axis| f32::from(unsafe { SDL_GetGamepadAxis(pad.handle.as_ptr(), axis) }) / 32767.0)
        };
        let sticks: Vec<_> = pads
            .values()
            .flat_map(|pad| {
                [
                    stick(pad, SDL_GAMEPAD_AXIS_LEFTX, SDL_GAMEPAD_AXIS_LEFTY),
                    stick(pad, SDL_GAMEPAD_AXIS_RIGHTX, SDL_GAMEPAD_AXIS_RIGHTY),
                ]
            })
            .collect();
        let triggers = [0, 1].map(|side| pads.values().any(|pad| pad.pulled[side]));
        let motion = self.mouse.update(now, &sticks, triggers, self.settings.speeds());
        output::move_mouse(motion);
        if let Some((side, strength)) = motion.tap {
            taps.tap(side, strength * f32::from(self.settings.haptics) / 100.0, now);
        }
    }
}

/// Shows the window switcher while both triggers are held, and moves it with a stick.
struct Changer {
    switcher: Switcher,
    chord: Chord,
    stepper: Stepper,
    /// Both triggers went down again while the switcher was still closing.
    again: bool,
    /// Taps still to come: when, which side, and how strong.
    taps: Vec<(Instant, usize, f32)>,
}

impl Changer {
    fn new() -> Self {
        Self {
            switcher: Switcher::start(),
            chord: Chord::default(),
            stepper: Stepper::new(Instant::now(), 0.0),
            again: false,
            taps: vec![],
        }
    }

    /// Takes a button press while the switcher is open. Returns false if the press is not for it.
    fn press(&self, button: &str) -> bool {
        match button {
            _ if !self.switcher.is_open() => return false,
            "a" => self.switcher.pick(),
            "b" => self.switcher.cancel(),
            _ => {}
        }
        true
    }

    fn update(
        &mut self,
        now: Instant,
        engine: &mut Engine<Windows>,
        pads: &HashMap<SDL_JoystickID, Pad>,
        taps: &mut Taps,
        haptics: u8,
    ) {
        let axis = |pad: &Pad, axis| f32::from(unsafe { SDL_GetGamepadAxis(pad.handle.as_ptr(), axis) }) / 32767.0;
        let stick = pads
            .values()
            .flat_map(|pad| [SDL_GAMEPAD_AXIS_LEFTX, SDL_GAMEPAD_AXIS_RIGHTX].map(|a| axis(pad, a)))
            .max_by(|a, b| a.abs().total_cmp(&b.abs()))
            .unwrap_or(0.0);
        // Both on the same controller.
        let pulled = pads
            .values()
            .map(|pad| pad.pulled)
            .max_by_key(|p| p.iter().filter(|p| **p).count());
        let both = self.chord.update(now, pulled.unwrap_or_default());
        if self.switcher.is_open() {
            let step = self.stepper.update(now, stick);
            if step != 0 {
                self.switcher.step(step);
            }
            // The switcher ignores all of these while it is closing.
            if engine.output.paused || pads.is_empty() {
                self.switcher.cancel();
            } else if !self.chord.is_down() {
                self.switcher.pick();
            }
            self.again = self.chord.is_down() && (self.again || both);
        } else if (both || std::mem::take(&mut self.again)) && !engine.is_active() {
            // While the activate button is held, the triggers have their own actions.
            let config = engine.config().clone();
            if !engine.output.blocked(&config) {
                self.stepper = Stepper::new(now, stick);
                self.switcher.open();
            }
        }
        // As strong as the haptics of mouse mode, which are in the middle at 50.
        let strength = f32::from(haptics) / 50.0;
        for news in self.switcher.news() {
            match news {
                Happened::Moved(direction) => {
                    self.taps.clear(); // a fast row does not fall behind
                    self.taps
                        .extend(sweep(direction).map(|(side, s, wait)| (now + wait, side, s * strength)));
                }
                Happened::End(direction) => {
                    let (side, s, wait) = bump(direction);
                    self.taps.push((now + wait, side, s * strength));
                }
                Happened::Closed => {}
            }
        }
        self.taps.retain(|&(at, side, strength)| {
            if at <= now {
                taps.tap(side, strength, now);
            }
            at > now
        });
    }
}

/// The buttons in the order the window expects them.
const SHOWN_BUTTONS: [SDL_GamepadButton; 15] = [
    SDL_GAMEPAD_BUTTON_SOUTH,
    SDL_GAMEPAD_BUTTON_EAST,
    SDL_GAMEPAD_BUTTON_WEST,
    SDL_GAMEPAD_BUTTON_NORTH,
    SDL_GAMEPAD_BUTTON_LEFT_SHOULDER,
    SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER,
    SDL_GAMEPAD_BUTTON_DPAD_UP,
    SDL_GAMEPAD_BUTTON_DPAD_DOWN,
    SDL_GAMEPAD_BUTTON_DPAD_LEFT,
    SDL_GAMEPAD_BUTTON_DPAD_RIGHT,
    SDL_GAMEPAD_BUTTON_BACK,
    SDL_GAMEPAD_BUTTON_START,
    SDL_GAMEPAD_BUTTON_GUIDE,
    SDL_GAMEPAD_BUTTON_LEFT_STICK,
    SDL_GAMEPAD_BUTTON_RIGHT_STICK,
];
const SHOWN_AXES: [SDL_GamepadAxis; 6] = [
    SDL_GAMEPAD_AXIS_LEFTX,
    SDL_GAMEPAD_AXIS_LEFTY,
    SDL_GAMEPAD_AXIS_RIGHTX,
    SDL_GAMEPAD_AXIS_RIGHTY,
    SDL_GAMEPAD_AXIS_LEFT_TRIGGER,
    SDL_GAMEPAD_AXIS_RIGHT_TRIGGER,
];

/// Tells the window what the controller does, while there is a window.
struct Mirror<'a> {
    show: &'a dyn Fn(Show),
    open: bool,
    next: Instant,
    /// The controller on screen: the one used last.
    pad: Option<SDL_JoystickID>,
    /// The last message of each kind, so that only changes are sent.
    sent: [Option<Show>; 5],
}

impl Mirror<'_> {
    fn send(&mut self, slot: usize, message: Show) {
        if self.sent[slot].as_ref() != Some(&message) {
            (self.show)(message.clone());
            self.sent[slot] = Some(message);
        }
    }

    fn update(
        &mut self,
        now: Instant,
        pads: &HashMap<SDL_JoystickID, Pad>,
        engine: &mut Engine<Windows>,
        motors: [f32; 2],
    ) {
        let done = std::mem::take(&mut engine.output.done);
        if !self.open || now < self.next && done.is_empty() {
            return;
        }
        self.next = now + SHOW_EVERY;
        self.pad = self
            .pad
            .filter(|id| pads.contains_key(id))
            .or_else(|| pads.keys().next().copied());
        let Some(pad) = self.pad.map(|id| &pads[&id]) else {
            // Forget the rest, so that all of it is sent when a controller comes back.
            self.sent[1..].fill(None);
            return self.send(
                0,
                Show::Pad {
                    connected: false,
                    name: String::new(),
                    kind: "other",
                    since: 0,
                },
            );
        };
        let handle = pad.handle.as_ptr();
        self.send(
            0,
            Show::Pad {
                connected: true,
                name: pad.name.clone(),
                kind: pad.kind,
                since: pad.since,
            },
        );
        let bits = SHOWN_BUTTONS.iter().enumerate();
        let buttons = bits.fold(0, |all, (i, b)| {
            all | u32::from(unsafe { SDL_GetGamepadButton(handle, *b) }) << i
        });
        let mut axes = SHOWN_AXES.map(|a| f32::from(unsafe { SDL_GetGamepadAxis(handle, a) }) / 32767.0);
        for stick in axes[..4].chunks_exact_mut(2) {
            // Sticks never rest exactly in the middle.
            if stick[0].hypot(stick[1]) < 0.08 {
                stick.fill(0.0);
            }
        }
        self.send(
            1,
            Show::Input {
                buttons,
                axes: axes.map(round),
            },
        );
        self.send(2, Show::Shift { on: engine.is_active() });
        self.send(
            3,
            Show::Motors {
                low: round(motors[0]),
                high: round(motors[1]),
            },
        );
        if pad.motion {
            // Which way is up, seen from the controller: right, out of its face, toward the player.
            let mut up = [0.0f32; 3];
            let read = unsafe { SDL_GetGamepadSensorData(handle, SDL_SENSOR_ACCEL, up.as_mut_ptr(), 3) };
            if read && up != [0.0; 3] {
                let angles = [(-up[2]).atan2(up[1]), -up[0].atan2(up[1])];
                self.send(
                    4,
                    Show::Turn {
                        angles: angles.map(round),
                    },
                );
            }
        }
        for action in done {
            (self.show)(Show::Action { action });
        }
    }
}

fn round(value: f32) -> f32 {
    (value * 100.0).round() / 100.0
}

/// The maker number in every USB and Bluetooth device from Microsoft.
const MICROSOFT: u16 = 0x045E;

/// Which look, names and symbols the window shows.
fn kind(handle: *mut SDL_Gamepad) -> &'static str {
    match unsafe { SDL_GetGamepadType(handle) } {
        SDL_GAMEPAD_TYPE_PS3 | SDL_GAMEPAD_TYPE_PS4 | SDL_GAMEPAD_TYPE_PS5 => "playstation",
        SDL_GAMEPAD_TYPE_NINTENDO_SWITCH_PRO
        | SDL_GAMEPAD_TYPE_NINTENDO_SWITCH_JOYCON_LEFT
        | SDL_GAMEPAD_TYPE_NINTENDO_SWITCH_JOYCON_RIGHT
        | SDL_GAMEPAD_TYPE_NINTENDO_SWITCH_JOYCON_PAIR => "nintendo",
        SDL_GAMEPAD_TYPE_XBOXONE => "xbox",
        // Many other makers' controllers also report this type.
        SDL_GAMEPAD_TYPE_XBOX360 if unsafe { SDL_GetGamepadVendor(handle) } == MICROSOFT => "xbox",
        _ => "other",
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
pub fn read(config: Config, commands: Receiver<Command>, show: &dyn Fn(Show)) -> Result<(), String> {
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
    let settings = config.mouse;
    let mut engine = Engine::new(config, Windows::new(steps));
    let mut pads: HashMap<SDL_JoystickID, Pad> = HashMap::new();
    let mut mirror = Mirror {
        show,
        open: false,
        next: Instant::now(),
        pad: None,
        sent: Default::default(),
    };
    let mut pointer = Pointer {
        mouse: Mouse::default(),
        settings,
        next_game_check: Instant::now(),
        game: false,
        switching: false,
        shown: None,
    };
    let mut changer = Changer::new();
    #[cfg(feature = "simulate")]
    simulate();

    loop {
        match commands.try_recv() {
            Ok(Command::Pause(paused)) => {
                log!("paused: {paused}");
                engine.cancel();
                engine.output.paused = paused;
            }
            Ok(Command::Mouse(on)) => engine.set_mouse_mode(on),
            Ok(Command::Config(config)) => {
                log!("buttons reloaded");
                vibrator.set(config.vibration);
                pointer.settings = config.mouse;
                engine.set_config(config);
            }
            Ok(Command::Vibration(settings)) => {
                log!("vibration: {settings:?}");
                vibrator.set(settings);
            }
            Ok(Command::MouseSettings(settings)) => pointer.settings = settings,
            Ok(Command::WindowOpened) => {
                mirror.open = true;
                pointer.shown = None;
                mirror.sent = Default::default();
                pads.values().for_each(|p| p.sense_motion(true));
            }
            Ok(Command::WindowClosed) => {
                mirror.open = false;
                pads.values().for_each(|p| p.sense_motion(false));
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
                    let motion = unsafe { SDL_GamepadHasSensor(handle.as_ptr(), SDL_SENSOR_ACCEL) };
                    let kind = kind(handle.as_ptr());
                    let (vendor, product) = unsafe {
                        (
                            SDL_GetGamepadVendor(handle.as_ptr()),
                            SDL_GetGamepadProduct(handle.as_ptr()),
                        )
                    };
                    log!(
                        "connected: {name} ({vendor:04x}:{product:04x}), kind: {kind}, motion sensor: {}",
                        if motion { "yes" } else { "no" }
                    );
                    let pad = Pad {
                        handle,
                        name,
                        kind,
                        since: SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .map_or(0, |t| t.as_millis() as u64),
                        motion,
                        pulled: [false; 2],
                    };
                    pad.sense_motion(mirror.open);
                    pads.insert(id, pad);
                }
                SDL_EVENT_GAMEPAD_REMOVED => {
                    let id = unsafe { event.gdevice.which };
                    if let Some(pad) = pads.remove(&id) {
                        log!("disconnected: {}", pad.name);
                        engine.disconnect(id.0);
                        unsafe { SDL_CloseGamepad(pad.handle.as_ptr()) };
                    }
                }
                SDL_EVENT_GAMEPAD_BUTTON_DOWN | SDL_EVENT_GAMEPAD_BUTTON_UP => {
                    let b = unsafe { event.gbutton };
                    let Some(name) = button_name(SDL_GamepadButton(b.button.into())) else {
                        continue;
                    };
                    if b.down {
                        mirror.pad = Some(b.which);
                        if !changer.press(name) {
                            engine.press(b.which.0, name, now);
                        }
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
        let haptics = pointer.settings.haptics;
        changer.update(now, &mut engine, &pads, &mut vibrator.taps, haptics);
        pointer.switching = changer.switcher.is_open() || changer.chord.is_held();
        pointer.update(now, &mut engine, &pads, &mut vibrator.taps, show);
        vibrator.update(now, engine.config(), engine.output.paused, &pads);
        mirror.update(now, &pads, &mut engine, vibrator.shown);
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
        let axis = |axis: SDL_GamepadAxis, value| unsafe {
            SDL_SetJoystickVirtualAxis(stick as *mut SDL_Joystick, axis.0, value);
        };
        let trigger = |value| axis(SDL_GAMEPAD_AXIS_RIGHT_TRIGGER, value);
        trigger(i16::MIN);
        axis(SDL_GAMEPAD_AXIS_LEFT_TRIGGER, i16::MIN);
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
        wait(300);
        log!("simulate: mouse mode on");
        set(SDL_GAMEPAD_BUTTON_BACK, true);
        wait(60);
        tap(SDL_GAMEPAD_BUTTON_RIGHT_STICK, 60);
        set(SDL_GAMEPAD_BUTTON_BACK, false);
        wait(600);
        let sample = |what| {
            wait(100);
            log!("simulate: {what}, pointer at {:?}", output::pointer());
        };
        sample("before");
        axis(SDL_GAMEPAD_AXIS_LEFTX, i16::MAX);
        wait(200);
        axis(SDL_GAMEPAD_AXIS_LEFTX, 0);
        sample("left stick went right");
        axis(SDL_GAMEPAD_AXIS_RIGHTY, 20000);
        wait(400);
        axis(SDL_GAMEPAD_AXIS_RIGHTY, 0);
        sample("right stick went down");
        tap(SDL_GAMEPAD_BUTTON_LEFT_SHOULDER, 60);
        tap(SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER, 60);
        for value in [20000, i16::MAX] {
            trigger(i16::MAX);
            wait(50);
            axis(SDL_GAMEPAD_AXIS_LEFTY, value);
            wait(500);
            axis(SDL_GAMEPAD_AXIS_LEFTY, 0);
            wait(50);
            trigger(i16::MIN);
            sample("scrolled down");
        }
        log!("simulate: window switcher");
        let both = |value| {
            trigger(value);
            wait(30);
            axis(SDL_GAMEPAD_AXIS_LEFT_TRIGGER, value);
        };
        let push = |value, ms| {
            axis(SDL_GAMEPAD_AXIS_LEFTX, value);
            wait(ms);
            axis(SDL_GAMEPAD_AXIS_LEFTX, 0);
        };
        wait(300);
        both(i16::MAX);
        wait(1500);
        push(i16::MAX, 100);
        wait(700);
        push(i16::MAX, 1000);
        wait(700);
        log!("simulate: the right trigger repeats");
        for _ in 0..10 {
            trigger(i16::MIN);
            wait(50);
            trigger(i16::MAX);
            wait(50);
        }
        log!("simulate: letting go in the middle of a move to the left");
        push(i16::MIN, 60);
        both(i16::MIN);
        wait(300);
        log!("simulate: holding again right away, then B");
        both(i16::MAX);
        wait(2500);
        tap(SDL_GAMEPAD_BUTTON_EAST, 60);
        wait(1500);
        both(i16::MIN);
        wait(1000);
        log!("simulate: finished");
    });
}
