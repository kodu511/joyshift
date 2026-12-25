//! Turns stick positions into pointer movement and scrolling. Knows nothing about Windows.

use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum MouseButton {
    Left,
    Right,
}

/// What the mouse should do now.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Motion {
    /// Right and down, in pixels.
    pub pointer: [i32; 2],
    /// Right and up, in Windows wheel units. One click of a real wheel is 120.
    pub wheel: [i32; 2],
    /// A tap to feel now: its side, left 0 or right 1, and how strong it is, up to 1.
    pub tap: Option<(usize, f32)>,
}

/// Sticks never rest exactly in the middle, so this much is ignored.
const DEAD_ZONE: f32 = 0.15;
/// Pixels per second at the middle sensitivity, before Windows adds its own pointer acceleration.
/// The steady part rules small pushes, for aiming. The fast part takes over further out.
const POINTER_STEADY: f32 = 350.0;
const POINTER_FAST: f32 = 1650.0;
/// Wheel units per second with a stick pushed all the way.
const WHEEL_SPEED: f32 = 3000.0;
/// Scrolling is sent in steps of an eighth of a click, as some programs ignore smaller ones.
const WHEEL_STEP: f32 = 15.0;
/// Scrolling goes on this long after the trigger is let go, because a
/// controller with turbo turned on lets go of it many times a second.
const TRIGGER_GRACE: Duration = Duration::from_millis(120);
/// Keeps the pointer from jumping if the program was held up.
const LONGEST_STEP: Duration = Duration::from_millis(50);

/// Scrolling starts this long after a trigger goes down, so that pulling both does not scroll first.
const TRIGGER_WAIT: Duration = Duration::from_millis(80);
/// A tap is felt each time this much is scrolled, one click of a real wheel, or this many pixels are moved.
const WHEEL_TAP: f32 = 120.0;
const POINTER_TAP: f32 = 150.0;
/// Pointer taps are softer than scroll taps, as they come with every movement.
const POINTER_TAP_STRENGTH: f32 = 0.5;
/// Taps closer together than this would blur into a buzz.
const TAP_GAP: Duration = Duration::from_millis(75);

/// A trigger that is held, from when to when, and its side.
#[derive(Clone, Copy)]
struct Hold {
    since: Instant,
    last: Instant,
    side: usize,
}

#[derive(Default)]
pub struct Mouse {
    last: Option<Instant>,
    trigger: Option<Hold>,
    /// When both triggers were last held. That is not for the mouse.
    both: Option<Instant>,
    /// Movement too small to send yet.
    pointer: [f32; 2],
    wheel: [f32; 2],
    /// How far things moved since the last tap, and when that was.
    travel: f32,
    tapped: Option<Instant>,
}

impl Mouse {
    /// Takes the left and right stick of each controller in turn, as right and down, from -1 to 1.
    /// The sticks scroll while one trigger, left or right, is held. `speeds` has the pointer speed
    /// for the left and the right stick, in percent.
    pub fn update(&mut self, now: Instant, sticks: &[[f32; 2]], triggers: [bool; 2], speeds: [u8; 2]) -> Motion {
        let passed = self.last.map_or(Duration::ZERO, |last| now - last).min(LONGEST_STEP);
        self.last = Some(now);

        let recent = |then: Instant| now - then < TRIGGER_GRACE;
        self.trigger = self.trigger.filter(|hold| recent(hold.last));
        if let Some(side) = triggers.iter().position(|held| *held) {
            let since = self.trigger.map_or(now, |hold| hold.since);
            self.trigger = Some(Hold { since, last: now, side });
        }
        self.both = self.both.filter(|then| recent(*then));
        if triggers == [true; 2] || self.both.is_some() && triggers != [false; 2] {
            self.both = Some(now);
        }
        if self.both.is_some() {
            self.trigger = None;
            self.stop();
            return Motion::default();
        }

        // With several sticks, the one pushed furthest counts.
        let furthest = |a: &(usize, &[f32; 2]), b: &(usize, &[f32; 2])| {
            let far = |stick: &[f32; 2]| stick[0].hypot(stick[1]);
            far(a.1).total_cmp(&far(b.1))
        };
        let (stick, position) = sticks
            .iter()
            .enumerate()
            .max_by(furthest)
            .map_or((0, [0.0; 2]), |(i, stick)| (i % 2, *stick));
        let ([x, y], far) = push(position);
        let mut motion = Motion::default();
        if let Some(hold) = self.trigger {
            self.pointer = [0.0; 2];
            if now - hold.since < TRIGGER_WAIT {
                self.stop();
                return motion;
            }
            // Only one direction at a time, so that a page does not slide sideways.
            let [x, y] = [x, y].map(|part| part * far.powf(1.7));
            let amount = if x.abs() > y.abs() { [x, 0.0] } else { [0.0, -y] };
            for i in 0..2 {
                if amount[i] == 0.0 {
                    self.wheel[i] = 0.0;
                }
                self.wheel[i] += amount[i] * WHEEL_SPEED * passed.as_secs_f32();
                let steps = (self.wheel[i] / WHEEL_STEP).trunc() * WHEEL_STEP;
                self.wheel[i] -= steps;
                motion.wheel[i] = steps as i32;
            }
            let part = length(motion.wheel) / WHEEL_TAP;
            motion.tap = self.tap(now, part).then_some((hold.side, 1.0));
        } else {
            self.wheel = [0.0; 2];
            let speed = pointer_speed(far, speeds[stick]);
            for (i, part) in [x, y].into_iter().enumerate() {
                self.pointer[i] += part * speed * passed.as_secs_f32();
                let pixels = self.pointer[i].trunc();
                self.pointer[i] -= pixels;
                motion.pointer[i] = pixels as i32;
            }
            let part = length(motion.pointer) / POINTER_TAP;
            motion.tap = self.tap(now, part).then_some((stick, POINTER_TAP_STRENGTH));
        }
        if far == 0.0 {
            self.travel = 0.0;
        }
        motion
    }

    fn stop(&mut self) {
        self.pointer = [0.0; 2];
        self.wheel = [0.0; 2];
        self.travel = 0.0;
    }

    /// Adds `part` of the way to the next tap, and says whether it is time for one.
    fn tap(&mut self, now: Instant, part: f32) -> bool {
        self.travel += part;
        let due = self.travel >= 1.0 && self.tapped.is_none_or(|then| now - then >= TAP_GAP);
        if due {
            self.travel = 0.0;
            self.tapped = Some(now);
        }
        due
    }
}

fn length([x, y]: [i32; 2]) -> f32 {
    (x as f32).hypot(y as f32)
}

/// Splits a stick into its direction and how far it is pushed, from 0 at the dead zone to 1.
fn push([x, y]: [f32; 2]) -> ([f32; 2], f32) {
    let far = x.hypot(y);
    if far <= DEAD_ZONE {
        return ([0.0; 2], 0.0);
    }
    ([x / far, y / far], (far.min(1.0) - DEAD_ZONE) / (1.0 - DEAD_ZONE))
}

/// Pixels per second for a push from 0 to 1.
fn pointer_speed(far: f32, sensitivity: u8) -> f32 {
    // Every 35 percent doubles the speed. Small pushes change less, so that aiming stays possible.
    let scale = 2f32.powf((f32::from(sensitivity) - 50.0) / 35.0);
    POINTER_STEADY * scale.sqrt() * far + POINTER_FAST * scale * far.powi(3)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How far a full push scrolls in the test second, after the wait.
    const SCROLLED: f32 = WHEEL_SPEED * 0.928;

    /// Holds the sticks for one second and adds up what happens.
    fn second(sticks: &[[f32; 2]], trigger: impl Fn(u64) -> bool) -> Motion {
        let (mut mouse, start, mut sum) = (Mouse::default(), Instant::now(), Motion::default());
        for ms in (0..=1000).step_by(8) {
            let m = mouse.update(start + Duration::from_millis(ms), sticks, [trigger(ms), false], [50; 2]);
            for i in 0..2 {
                sum.pointer[i] += m.pointer[i];
                sum.wheel[i] += m.wheel[i];
            }
        }
        sum
    }

    fn near(value: i32, wanted: f32) -> bool {
        (value as f32 - wanted).abs() <= WHEEL_STEP
    }

    #[test]
    fn either_stick_moves_the_pointer() {
        for sticks in [[[1.0, 0.0], [0.0; 2]], [[0.0; 2], [1.0, 0.0]]] {
            let m = second(&sticks, |_| false);
            assert!(
                near(m.pointer[0], POINTER_STEADY + POINTER_FAST) && m.pointer[1] == 0,
                "{m:?}"
            );
            assert_eq!(m.wheel, [0; 2]);
        }
        assert!(second(&[[0.0, 1.0]], |_| false).pointer[1] > 0, "down is down");
    }

    #[test]
    fn a_resting_stick_does_nothing() {
        for trigger in [false, true] {
            assert_eq!(second(&[[0.08, -0.1], [0.0; 2]], |_| trigger), Motion::default());
        }
        assert_eq!(second(&[], |_| false), Motion::default());
    }

    #[test]
    fn a_gentle_push_is_slow_but_not_lost() {
        let slow = second(&[[0.25, 0.0]], |_| false).pointer[0];
        assert!((10..100).contains(&slow), "{slow}");
    }

    #[test]
    fn the_pointer_speeds_up_further_out() {
        let speed = |far| pointer_speed(far, 50);
        assert!(speed(0.2) < 100.0, "slow enough to aim");
        assert!(speed(1.0) > 4.0 * speed(0.5), "faster than in step with the stick");
    }

    #[test]
    fn sensitivity_changes_far_pushes_more_than_small_ones() {
        let gain = |far| pointer_speed(far, 100) / pointer_speed(far, 50);
        assert!(gain(1.0) > 2.5 && gain(0.1) < 1.8);
        let speeds: Vec<_> = (0..=100).map(|s| pointer_speed(0.5, s)).collect();
        assert!(speeds.is_sorted() && speeds[0] > 0.0);
    }

    #[test]
    fn a_corner_is_not_faster() {
        let ([x, y], far) = push([1.0, 1.0]);
        assert!((x.hypot(y) - 1.0).abs() < 0.001 && far == 1.0);
    }

    #[test]
    fn a_held_trigger_scrolls_instead() {
        let up = second(&[[0.0, -1.0]], |_| true);
        assert_eq!(up.pointer, [0; 2]);
        assert!(near(up.wheel[1], SCROLLED), "{up:?}");
        assert!(near(second(&[[0.0, 1.0]], |_| true).wheel[1], -SCROLLED));
        assert!(near(second(&[[1.0, 0.0]], |_| true).wheel[0], SCROLLED));
    }

    #[test]
    fn a_further_push_scrolls_faster() {
        let speed = |y| second(&[[0.0, y]], |_| true).wheel[1];
        assert!(0 < speed(-0.4) && speed(-0.4) < speed(-0.7) && speed(-0.7) < speed(-1.0));
    }

    #[test]
    fn scrolling_goes_one_way_at_a_time() {
        assert_eq!(second(&[[0.3, -0.9]], |_| true).wheel[0], 0);
    }

    #[test]
    fn a_turbo_trigger_still_scrolls_smoothly() {
        let m = second(&[[0.0, -1.0]], |ms| ms % 50 < 16);
        assert_eq!(m.pointer, [0; 2]);
        assert!(near(m.wheel[1], SCROLLED), "{m:?}");
    }

    #[test]
    fn letting_go_of_the_trigger_moves_the_pointer_again() {
        let m = second(&[[1.0, 0.0]], |ms| ms < 400);
        assert!(m.wheel[0] > 0 && m.pointer[0] > 0);
    }

    #[test]
    fn a_long_wait_does_not_make_the_pointer_jump() {
        let (mut mouse, start) = (Mouse::default(), Instant::now());
        mouse.update(start, &[[1.0, 0.0]], [false; 2], [50; 2]);
        let m = mouse.update(start + Duration::from_secs(5), &[[1.0, 0.0]], [false; 2], [50; 2]);
        assert!(m.pointer[0] <= 100, "{m:?}");
    }

    /// Plays one second and lists the taps.
    fn taps(sticks: &[[f32; 2]], triggers: [bool; 2]) -> Vec<(u64, usize, f32)> {
        let (mut mouse, start) = (Mouse::default(), Instant::now());
        let play = |ms| {
            let m = mouse.update(start + Duration::from_millis(ms), sticks, triggers, [50; 2]);
            m.tap.map(|(side, strength)| (ms, side, strength))
        };
        (0..=1000).step_by(8).filter_map(play).collect()
    }

    #[test]
    fn scroll_taps_are_on_the_side_of_the_trigger() {
        for (side, triggers) in [[true, false], [false, true]].into_iter().enumerate() {
            let taps = taps(&[[0.0, -0.6]], triggers);
            assert!(taps.len() > 2 && taps.iter().all(|t| t.1 == side), "{taps:?}");
        }
    }

    #[test]
    fn faster_scrolling_taps_more_often_without_a_buzz() {
        let of = |y| taps(&[[0.0, y]], [true, false]);
        assert!(of(-0.4).len() < of(-0.7).len() && of(-0.7).len() < of(-1.0).len());
        assert!(of(-1.0).windows(2).all(|w| w[1].0 - w[0].0 >= 75));
    }

    #[test]
    fn pointer_taps_are_softer_and_on_the_side_of_the_stick() {
        let taps = taps(&[[0.0; 2], [1.0, 0.0]], [false; 2]);
        assert!(
            !taps.is_empty() && taps.iter().all(|t| t.1 == 1 && t.2 < 1.0),
            "{taps:?}"
        );
    }

    #[test]
    fn small_careful_movements_are_not_felt() {
        assert!(taps(&[[0.3, 0.0]], [false; 2]).is_empty());
        assert!(taps(&[[0.0; 2]], [true, false]).is_empty());
    }

    #[test]
    fn each_stick_has_its_own_speed() {
        let moved = |sticks: &[[f32; 2]]| {
            let (mut mouse, start) = (Mouse::default(), Instant::now());
            let step = |ms| mouse.update(start + Duration::from_millis(ms), sticks, [false; 2], [80, 10]);
            (0..=400).step_by(8).map(step).map(|m| m.pointer[0]).sum::<i32>()
        };
        let (left, right) = (moved(&[[1.0, 0.0], [0.0; 2]]), moved(&[[0.0; 2], [1.0, 0.0]]));
        assert!(right > 0 && left > 3 * right, "{left} {right}");
    }

    #[test]
    fn both_triggers_do_nothing_until_both_are_let_go() {
        let (mut mouse, start) = (Mouse::default(), Instant::now());
        // The second trigger follows the first within the wait. Then one is let go before the other.
        let triggers = |ms| match ms {
            0..60 => [true, false],
            60..500 => [true, true],
            500..700 => [false, true],
            _ => [false, false],
        };
        let mut moved = None;
        for ms in (0..1500).step_by(8) {
            let m = mouse.update(start + Duration::from_millis(ms), &[[1.0, 0.0]], triggers(ms), [50; 2]);
            assert_eq!((m.wheel, ms < 700 && m.pointer != [0; 2]), ([0; 2], false), "at {ms}");
            if m.pointer != [0; 2] {
                moved.get_or_insert(ms);
            }
        }
        assert!(moved.is_some_and(|ms| ms < 900), "the pointer works again: {moved:?}");
    }
}
