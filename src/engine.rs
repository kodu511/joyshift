//! Decides what each button press means. Knows nothing about Windows.

use std::time::{Duration, Instant};

use crate::{
    config::{Action, Config},
    mouse::MouseButton,
};

/// Carries out actions on the PC.
pub trait Output {
    fn run(&mut self, action: &Action);
    /// Opens the window switcher if needed and moves by one.
    fn switch_window(&mut self, forward: bool);
    /// Closes the switcher and goes to the selected window.
    fn commit_window(&mut self);
    fn mouse_button(&mut self, button: MouseButton, down: bool);
    /// True while the remote should stay off, such as during a game.
    fn blocked(&mut self, config: &Config) -> bool;
}

const REPEAT_DELAY: Duration = Duration::from_millis(400);

/// How often an action repeats while its button is held.
fn repeat_every(action: &Action) -> Option<Duration> {
    match action {
        Action::VolumeUp | Action::VolumeDown => Some(Duration::from_millis(100)),
        Action::BrightnessUp | Action::BrightnessDown => Some(Duration::from_millis(200)),
        _ => None,
    }
}

/// What a button does in mouse mode, without the activate button.
fn mouse_button(button: &str) -> Option<MouseButton> {
    match button {
        "lb" => Some(MouseButton::Left),
        "rb" => Some(MouseButton::Right),
        _ => None,
    }
}

struct Repeat {
    button: &'static str,
    action: Action,
    every: Duration,
    next: Instant,
}

pub struct Engine<O> {
    pub output: O,
    config: Config,
    /// The controller whose activate button is held.
    active: Option<u32>,
    switching: bool,
    repeat: Option<Repeat>,
    mouse: bool,
    /// Mouse mode waits, such as during a game.
    mouse_waits: bool,
    /// The mouse buttons that are down, and the controller and button that hold each.
    clicks: Vec<(u32, &'static str, MouseButton)>,
}

impl<O: Output> Engine<O> {
    pub fn new(config: Config, output: O) -> Self {
        Self {
            output,
            config,
            active: None,
            switching: false,
            repeat: None,
            mouse: false,
            mouse_waits: false,
            clicks: vec![],
        }
    }

    /// Whether mouse mode is switched on, even if it waits.
    pub fn mouse_mode(&self) -> bool {
        self.mouse
    }

    pub fn set_mouse_mode(&mut self, on: bool) {
        self.mouse = on;
        self.update_clicks();
    }

    pub fn set_mouse_waits(&mut self, waits: bool) {
        self.mouse_waits = waits;
        self.update_clicks();
    }

    /// True while the sticks should move the pointer.
    pub fn mouse_works(&self) -> bool {
        self.mouse && !self.mouse_waits
    }

    fn update_clicks(&mut self) {
        if !self.mouse_works() {
            self.let_go_of_clicks(|_, _| true);
        }
    }

    fn let_go_of_clicks(&mut self, which: impl Fn(u32, &str) -> bool) {
        let output = &mut self.output;
        self.clicks.retain(|&(pad, name, button)| {
            let up = which(pad, name);
            if up {
                output.mouse_button(button, false);
            }
            !up
        });
    }

    /// True while the activate button is held.
    pub fn is_active(&self) -> bool {
        self.active.is_some()
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    pub fn set_config(&mut self, config: Config) {
        self.cancel();
        self.config = config;
    }

    pub fn press(&mut self, pad: u32, button: &'static str, now: Instant) {
        if button == self.config.activate {
            if self.active.is_none() && !self.output.blocked(&self.config) {
                self.active = Some(pad);
            }
            return;
        }
        if self.active != Some(pad) {
            if let Some(click) = mouse_button(button).filter(|_| self.mouse_works())
                // Two controllers cannot press the same mouse button twice.
                && !self.clicks.iter().any(|(_, _, held)| *held == click)
            {
                self.clicks.push((pad, button, click));
                self.output.mouse_button(click, true);
            }
            return;
        }
        let action = match self.config.buttons.get(button) {
            None | Some(Action::None) => return,
            Some(action) => action.clone(),
        };
        self.repeat = None;
        if matches!(action, Action::NextWindow | Action::PreviousWindow) {
            self.switching = true;
            self.output.switch_window(action == Action::NextWindow);
            return;
        }
        self.commit();
        if action == Action::MouseMode {
            self.set_mouse_mode(!self.mouse);
        }
        self.output.run(&action);
        if let Some(every) = repeat_every(&action) {
            self.repeat = Some(Repeat {
                button,
                action,
                every,
                next: now + REPEAT_DELAY,
            });
        }
    }

    pub fn release(&mut self, pad: u32, button: &'static str) {
        self.let_go_of_clicks(|p, b| p == pad && b == button);
        if self.active != Some(pad) {
            return;
        }
        if button == self.config.activate {
            self.deactivate();
        } else if self.repeat.as_ref().is_some_and(|r| r.button == button) {
            self.repeat = None;
        }
    }

    /// Repeats volume and brightness while their button is held.
    pub fn tick(&mut self, now: Instant) {
        if let Some(r) = self.repeat.as_mut().filter(|r| now >= r.next) {
            r.next = now + r.every;
            self.output.run(&r.action);
        }
    }

    pub fn disconnect(&mut self, pad: u32) {
        self.let_go_of_clicks(|p, _| p == pad);
        if self.active == Some(pad) {
            self.deactivate();
        }
    }

    /// Lets go of everything, so no key or mouse button stays held down.
    pub fn cancel(&mut self) {
        self.let_go_of_clicks(|_, _| true);
        self.deactivate();
    }

    fn deactivate(&mut self) {
        self.commit();
        self.active = None;
        self.repeat = None;
    }

    fn commit(&mut self) {
        if std::mem::take(&mut self.switching) {
            self.output.commit_window();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Default)]
    struct Fake {
        log: Vec<String>,
        blocked: bool,
    }

    impl Output for Fake {
        fn run(&mut self, action: &Action) {
            self.log.push(format!("{action:?}"));
        }
        fn switch_window(&mut self, forward: bool) {
            self.log.push(if forward { "next" } else { "previous" }.into());
        }
        fn commit_window(&mut self) {
            self.log.push("commit".into());
        }
        fn mouse_button(&mut self, button: MouseButton, down: bool) {
            self.log
                .push(format!("{button:?} {}", if down { "down" } else { "up" }));
        }
        fn blocked(&mut self, _: &Config) -> bool {
            self.blocked
        }
    }

    fn engine() -> (Engine<Fake>, Instant) {
        (Engine::new(Config::default(), Fake::default()), Instant::now())
    }

    #[test]
    fn buttons_do_nothing_without_activate() {
        let (mut e, t) = engine();
        e.press(1, "a", t);
        e.press(1, "rt", t);
        assert!(e.output.log.is_empty());
    }

    #[test]
    fn button_acts_only_while_activate_is_held() {
        let (mut e, t) = engine();
        e.press(1, "view", t);
        e.press(1, "a", t);
        e.release(1, "a");
        e.release(1, "view");
        e.press(1, "a", t);
        assert_eq!(e.output.log, ["PlayPause"]);
    }

    #[test]
    fn stays_off_during_a_game() {
        let (mut e, t) = engine();
        e.output.blocked = true;
        e.press(1, "view", t);
        e.press(1, "a", t);
        assert!(e.output.log.is_empty());
    }

    #[test]
    fn a_second_controller_is_ignored() {
        let (mut e, t) = engine();
        e.press(1, "view", t);
        e.press(2, "a", t);
        e.release(2, "view");
        e.press(1, "b", t);
        assert_eq!(e.output.log, ["Mute"]);
    }

    #[test]
    fn window_is_chosen_when_activate_is_released() {
        let (mut e, t) = engine();
        e.press(1, "view", t);
        e.press(1, "rt", t);
        e.press(1, "rt", t);
        e.press(1, "lt", t);
        assert_eq!(e.output.log, ["next", "next", "previous"]);
        e.release(1, "view");
        assert_eq!(e.output.log.last().unwrap(), "commit");
    }

    #[test]
    fn window_is_chosen_before_another_action() {
        let (mut e, t) = engine();
        e.press(1, "view", t);
        e.press(1, "rt", t);
        e.press(1, "a", t);
        e.release(1, "view");
        assert_eq!(e.output.log, ["next", "commit", "PlayPause"]);
    }

    #[test]
    fn disconnecting_or_changing_buttons_lets_go() {
        let (mut e, t) = engine();
        e.press(1, "view", t);
        e.press(1, "rt", t);
        e.disconnect(1);
        e.press(1, "view", t);
        e.press(1, "rt", t);
        e.set_config(Config::default());
        e.press(1, "a", t);
        assert_eq!(e.output.log, ["next", "commit", "next", "commit"]);
    }

    #[test]
    fn volume_repeats_only_while_held() {
        let (mut e, t) = engine();
        let at = |ms| t + Duration::from_millis(ms);
        e.press(1, "view", t);
        e.press(1, "up", t);
        e.tick(at(399));
        assert_eq!(e.output.log.len(), 1);
        e.tick(at(400));
        e.tick(at(450));
        e.tick(at(500));
        assert_eq!(e.output.log.len(), 3);
        e.release(1, "up");
        e.tick(at(9000));
        assert_eq!(e.output.log.len(), 3);
    }

    #[test]
    fn releasing_activate_stops_repeating() {
        let (mut e, t) = engine();
        e.press(1, "view", t);
        e.press(1, "up", t);
        e.release(1, "view");
        e.tick(t + Duration::from_secs(9));
        assert_eq!(e.output.log.len(), 1);
    }

    #[test]
    fn play_pause_does_not_repeat() {
        let (mut e, t) = engine();
        e.press(1, "view", t);
        e.press(1, "a", t);
        e.tick(t + Duration::from_secs(9));
        assert_eq!(e.output.log.len(), 1);
    }

    #[test]
    fn mouse_mode_is_switched_like_any_other_action() {
        let (mut e, t) = engine();
        e.press(1, "lb", t);
        assert!(!e.mouse_works() && e.output.log.is_empty());
        for on in [true, false] {
            e.press(1, "view", t);
            e.press(1, "rs", t);
            e.release(1, "view");
            assert_eq!(e.mouse_mode(), on);
        }
        assert_eq!(e.output.log, ["MouseMode", "MouseMode"]);
    }

    #[test]
    fn mouse_buttons_stay_down_for_dragging() {
        let (mut e, t) = engine();
        e.set_mouse_mode(true);
        e.press(1, "lb", t);
        e.press(1, "rb", t);
        e.press(1, "a", t);
        assert_eq!(e.output.log, ["Left down", "Right down"]);
        e.release(1, "rb");
        e.release(1, "lb");
        assert_eq!(e.output.log[2..], ["Right up", "Left up"]);
    }

    #[test]
    fn activate_keeps_the_normal_actions_in_mouse_mode() {
        let (mut e, t) = engine();
        e.set_mouse_mode(true);
        e.press(1, "view", t);
        e.press(1, "lb", t);
        e.release(1, "lb");
        e.release(1, "view");
        assert_eq!(e.output.log, ["PreviousTrack"]);
    }

    #[test]
    fn a_drag_survives_the_activate_button() {
        let (mut e, t) = engine();
        e.set_mouse_mode(true);
        e.press(1, "lb", t);
        e.press(1, "view", t);
        e.release(1, "view");
        assert_eq!(e.output.log, ["Left down"]);
        e.release(1, "lb");
        assert_eq!(e.output.log, ["Left down", "Left up"]);
    }

    #[test]
    fn no_mouse_button_stays_stuck() {
        let stops: [fn(&mut Engine<Fake>); 5] = [
            |e| e.set_mouse_mode(false),
            |e| e.set_mouse_waits(true),
            |e| e.disconnect(1),
            |e| e.cancel(),
            |e| e.set_config(Config::default()),
        ];
        for stop in stops {
            let (mut e, t) = engine();
            e.set_mouse_mode(true);
            e.press(1, "lb", t);
            stop(&mut e);
            e.release(1, "lb");
            assert_eq!(e.output.log, ["Left down", "Left up"]);
        }
    }

    #[test]
    fn mouse_mode_waits_during_a_game_and_comes_back() {
        let (mut e, t) = engine();
        e.set_mouse_mode(true);
        e.set_mouse_waits(true);
        e.press(1, "lb", t);
        e.release(1, "lb");
        assert!(e.mouse_mode() && !e.mouse_works() && e.output.log.is_empty());
        e.set_mouse_waits(false);
        e.press(1, "lb", t);
        assert_eq!(e.output.log, ["Left down"]);
    }

    #[test]
    fn two_controllers_share_one_mouse_button() {
        let (mut e, t) = engine();
        e.set_mouse_mode(true);
        e.press(1, "lb", t);
        e.press(2, "lb", t);
        e.release(2, "lb");
        assert_eq!(e.output.log, ["Left down"]);
        e.release(1, "lb");
        assert_eq!(e.output.log, ["Left down", "Left up"]);
    }
}
