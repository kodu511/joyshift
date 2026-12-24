//! Turns sound into vibration strength. Knows nothing about Windows.

use std::f32::consts::{FRAC_1_SQRT_2, TAU};

/// How strongly each motor should run, from 0 to 1.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Motors {
    /// The heavy motor, for bass.
    pub low: f32,
    /// The light motor, for the start of a beat.
    pub high: f32,
}

/// Bass drums and low bass notes sit below this. Most speech sits above it.
const BASS_HZ: f32 = 75.0;
/// Sound quieter than this counts as silence.
const SILENCE: f32 = 0.002;
/// Share of the overall loudness that bass must reach before the motors start.
const START: f32 = 0.12;
/// Share at which the motors run at full strength.
const FULL: f32 = 0.55;
/// Motors do not turn at all below about this strength.
const WEAKEST: f32 = 0.12;

/// A second-order low-pass filter.
#[derive(Default)]
struct LowPass {
    b: f32,
    a1: f32,
    a2: f32,
    z1: f32,
    z2: f32,
}

impl LowPass {
    fn new(cutoff: f32, rate: f32) -> Self {
        let w = TAU * cutoff / rate;
        let alpha = w.sin() / (2.0 * FRAC_1_SQRT_2);
        let a0 = 1.0 + alpha;
        Self {
            b: (1.0 - w.cos()) / 2.0 / a0,
            a1: -2.0 * w.cos() / a0,
            a2: (1.0 - alpha) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    fn run(&mut self, x: f32) -> f32 {
        let y = self.b * x + self.z1;
        self.z1 = 2.0 * self.b * x - self.a1 * y + self.z2;
        self.z2 = self.b * x - self.a2 * y;
        y
    }
}

/// Follows a level, with separate speeds for rising and falling.
struct Follower {
    level: f32,
    rise: f32,
    fall: f32,
}

impl Follower {
    fn new(rise_seconds: f32, fall_seconds: f32, rate: f32) -> Self {
        let speed = |seconds: f32| 1.0 - (-1.0 / (seconds * rate)).exp();
        Self {
            level: 0.0,
            rise: speed(rise_seconds),
            fall: speed(fall_seconds),
        }
    }

    fn run(&mut self, x: f32) {
        let speed = if x > self.level { self.rise } else { self.fall };
        self.level += (x - self.level) * speed;
    }
}

pub struct Bass {
    filters: [LowPass; 2],
    /// The bass right now.
    now: Follower,
    /// The bass over the last moments, so a steady hum fades and beats stand out.
    usual: Follower,
    /// The loudness of everything, so quiet playback feels the same as loud.
    overall: Follower,
}

impl Bass {
    pub fn new(rate: f32) -> Self {
        Self {
            filters: [LowPass::new(BASS_HZ, rate), LowPass::new(BASS_HZ, rate)],
            now: Follower::new(0.004, 0.07, rate),
            usual: Follower::new(0.4, 0.4, rate),
            overall: Follower::new(0.02, 3.0, rate),
        }
    }

    /// Takes the next mono samples and returns the strength at their end.
    pub fn feed(&mut self, samples: impl Iterator<Item = f32>) -> Motors {
        for x in samples {
            let bass = self.filters.iter_mut().fold(x, |x, f| f.run(x)).abs();
            self.now.run(bass);
            self.usual.run(bass);
            self.overall.run(x.abs());
        }
        if self.overall.level < SILENCE {
            return Motors::default();
        }
        let share = |level: f32| (level / self.overall.level - START) / (FULL - START);
        Motors {
            low: motor(share(self.now.level - 0.4 * self.usual.level)),
            high: motor(share(self.now.level - 1.6 * self.usual.level) * 0.6),
        }
    }
}

fn motor(strength: f32) -> f32 {
    if strength <= 0.0 {
        0.0
    } else {
        WEAKEST + (1.0 - WEAKEST) * strength.min(1.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const RATE: f32 = 48000.0;
    const BLOCK: usize = 480; // 10 ms

    fn play(seconds: f32, sound: impl Fn(f32) -> f32) -> Vec<Motors> {
        let samples: Vec<f32> = (0..(seconds * RATE) as usize).map(|i| sound(i as f32 / RATE)).collect();
        let mut bass = Bass::new(RATE);
        samples.chunks(BLOCK).map(|c| bass.feed(c.iter().copied())).collect()
    }

    /// A drum hit twice a second.
    fn kick(t: f32) -> f32 {
        let t = t % 0.5;
        0.7 * (-t * 14.0).exp() * (TAU * 55.0 * t).sin()
    }

    /// A voice-like sound: 140 Hz with overtones, in syllables.
    fn voice(t: f32) -> f32 {
        let tone: f32 = (1..12).map(|n| (TAU * 140.0 * n as f32 * t).sin() / n as f32).sum();
        0.25 * tone * (TAU * 2.0 * t).sin().max(0.0)
    }

    /// Strongest value from `from` to `to` seconds after each beat, once settled.
    fn around_beats(motors: &[Motors], from: f32, to: f32, pick: fn(&Motors) -> f32) -> Vec<f32> {
        motors[100..]
            .chunks_exact(50)
            .map(|beat| {
                let part = &beat[(from * 100.0) as usize..(to * 100.0) as usize];
                part.iter().map(pick).fold(0.0, f32::max)
            })
            .collect()
    }

    #[test]
    fn each_drum_hit_is_felt_and_ends_before_the_next() {
        let motors = play(5.0, |t| kick(t) + 0.3 * voice(t));
        let hits = around_beats(&motors, 0.0, 0.1, |m| m.low);
        let gaps = around_beats(&motors, 0.4, 0.5, |m| m.low);
        assert!(hits.iter().all(|&s| s > 0.6), "hits {hits:?}");
        assert!(gaps.iter().all(|&s| s < 0.2), "gaps {gaps:?}");
        let punch = around_beats(&motors, 0.0, 0.1, |m| m.high);
        assert!(punch.iter().all(|&s| s > 0.2), "punch {punch:?}");
    }

    #[test]
    fn quiet_playback_feels_like_loud_playback() {
        let strongest = |volume: f32| {
            play(4.0, |t| volume * kick(t))[100..]
                .iter()
                .map(|m| m.low)
                .fold(0.0, f32::max)
        };
        assert!((strongest(1.0) - strongest(0.05)).abs() < 0.05);
    }

    #[test]
    fn speech_does_not_set_it_off() {
        let felt = play(4.0, voice).iter().skip(20).filter(|m| m.low > 0.0).count();
        assert_eq!(felt, 0);
    }

    #[test]
    fn silence_and_faint_noise_do_nothing() {
        assert!(play(1.0, |_| 0.0).iter().all(|m| *m == Motors::default()));
        assert!(
            play(1.0, |t| 0.001 * (TAU * 50.0 * t).sin())
                .iter()
                .all(|m| *m == Motors::default())
        );
    }

    #[test]
    fn stays_in_range_when_sound_is_too_loud() {
        for m in play(2.0, |t| 8.0 * kick(t)) {
            assert!((0.0..=1.0).contains(&m.low) && (0.0..=1.0).contains(&m.high));
        }
    }
}
