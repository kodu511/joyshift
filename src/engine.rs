//! Decides what each button press means. Knows nothing about Windows.

use std::time::{Duration, Instant};

use crate::config::{Action, Config};

/// Carries out actions on the PC.
pub trait Output {
    fn run(&mut self, action: &Action);
    /// Opens the window switcher if needed and moves by one.
    fn switch_window(&mut self, forward: bool);
    /// Closes the switcher and goes to the selected window.
    fn commit_window(&mut self);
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
}

impl<O: Output> Engine<O> {
    pub fn new(config: Config, output: O) -> Self {
        Self {
            output,
            config,
            active: None,
            switching: false,
            repeat: None,
        }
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
        if self.active != Some(pad) {
            return;
        }
        if button == self.config.activate {
            self.cancel();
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
        if self.active == Some(pad) {
            self.cancel();
        }
    }

    /// Lets go of everything, so no key stays held down.
    pub fn cancel(&mut self) {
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
}
