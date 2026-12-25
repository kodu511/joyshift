//! Short, soft pulses that the hands feel as ticks. Knows nothing about Windows.

use std::time::{Duration, Instant};

/// The motors need about this long to start turning. Longer would feel like a buzz.
const LENGTH: Duration = Duration::from_millis(35);
/// The strongest tap on each side. The left motor is the heavier one, so it needs less.
const STRONGEST: [f32; 2] = [0.5, 0.7];

/// The left side is 0 and the right side is 1.
#[derive(Default)]
pub struct Taps([Option<(f32, Instant)>; 2]);

impl Taps {
    /// Plays one tap, with a strength from 0 to 1.
    pub fn tap(&mut self, side: usize, strength: f32, now: Instant) {
        self.0[side] = Some((strength.clamp(0.0, 1.0) * STRONGEST[side], now + LENGTH));
    }

    /// What each motor should do now, from 0 to 1.
    pub fn motors(&self, now: Instant) -> [f32; 2] {
        self.0
            .map(|tap| tap.filter(|(_, end)| now < *end).map_or(0.0, |(strength, _)| strength))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tap_stays_on_its_side_and_ends() {
        let (mut taps, now) = (Taps::default(), Instant::now());
        assert_eq!(taps.motors(now), [0.0; 2]);
        taps.tap(1, 0.5, now);
        let [left, right] = taps.motors(now);
        assert!(left == 0.0 && right > 0.0);
        assert_eq!(taps.motors(now + LENGTH), [0.0; 2]);
    }

    #[test]
    fn a_tap_is_never_too_strong() {
        let (mut taps, now) = (Taps::default(), Instant::now());
        taps.tap(0, 9.0, now);
        assert_eq!(taps.motors(now), [STRONGEST[0], 0.0]);
    }
}
