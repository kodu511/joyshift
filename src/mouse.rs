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

#[derive(Default)]
pub struct Mouse {
    last: Option<Instant>,
    trigger: Option<Instant>,
    /// Movement too small to send yet.
    pointer: [f32; 2],
    wheel: [f32; 2],
}

impl Mouse {
    /// Takes each stick as right and down, from -1 to 1. While `trigger` is held the sticks scroll.
    /// `sensitivity` is in percent and only changes the pointer.
    pub fn update(&mut self, now: Instant, sticks: &[[f32; 2]], trigger: bool, sensitivity: u8) -> Motion {
        let passed = self.last.map_or(Duration::ZERO, |last| now - last).min(LONGEST_STEP);
        self.last = Some(now);
        if trigger {
            self.trigger = Some(now);
        }
        let scrolling = self.trigger.is_some_and(|t| now - t < TRIGGER_GRACE);

        // With several sticks, the one pushed furthest counts.
        let furthest = |a: &&[f32; 2], b: &&[f32; 2]| a[0].hypot(a[1]).total_cmp(&b[0].hypot(b[1]));
        let ([x, y], far) = push(sticks.iter().max_by(furthest).copied().unwrap_or_default());
        let mut motion = Motion::default();
        if scrolling {
            self.pointer = [0.0; 2];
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
        } else {
            self.wheel = [0.0; 2];
            let speed = pointer_speed(far, sensitivity);
            for (i, part) in [x, y].into_iter().enumerate() {
                self.pointer[i] += part * speed * passed.as_secs_f32();
                let pixels = self.pointer[i].trunc();
                self.pointer[i] -= pixels;
                motion.pointer[i] = pixels as i32;
            }
        }
        motion
    }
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

    /// Holds the sticks for one second and adds up what happens.
    fn second(sticks: &[[f32; 2]], trigger: impl Fn(u64) -> bool) -> Motion {
        let (mut mouse, start, mut sum) = (Mouse::default(), Instant::now(), Motion::default());
        for ms in (0..=1000).step_by(8) {
            let m = mouse.update(start + Duration::from_millis(ms), sticks, trigger(ms), 50);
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
        assert!(near(up.wheel[1], WHEEL_SPEED), "{up:?}");
        assert!(near(second(&[[0.0, 1.0]], |_| true).wheel[1], -WHEEL_SPEED));
        assert!(near(second(&[[1.0, 0.0]], |_| true).wheel[0], WHEEL_SPEED));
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
        assert!(near(m.wheel[1], WHEEL_SPEED), "{m:?}");
    }

    #[test]
    fn letting_go_of_the_trigger_moves_the_pointer_again() {
        let m = second(&[[1.0, 0.0]], |ms| ms < 400);
        assert!(m.wheel[0] > 0 && m.pointer[0] > 0);
    }

    #[test]
    fn a_long_wait_does_not_make_the_pointer_jump() {
        let (mut mouse, start) = (Mouse::default(), Instant::now());
        mouse.update(start, &[[1.0, 0.0]], false, 50);
        let m = mouse.update(start + Duration::from_secs(5), &[[1.0, 0.0]], false, 50);
        assert!(m.pointer[0] <= 100, "{m:?}");
    }
}
