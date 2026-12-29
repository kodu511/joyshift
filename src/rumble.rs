//! Turns sound into vibration strength. Knows nothing about Windows.

use std::f32::consts::{FRAC_1_SQRT_2, TAU};

use crate::config::SoundMode;

/// How strongly each motor should run, from 0 to 1.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Motors {
    /// The heavy motor: bass drums as punches, bass notes as a softer hum.
    pub low: f32,
    /// The light motor: the snap of drums and cymbals.
    pub high: f32,
}

/// Bass drums and low bass notes sit below this. Most speech sits above it.
const BASS_HZ: f32 = 75.0;
/// Snares, claps and cymbals are strong above this.
const TREBLE_HZ: f32 = 2500.0;
/// Sound quieter than this counts as silence.
const SILENCE: f32 = 0.002;
/// Share of the overall loudness that bass must reach before the motors start.
const START: f32 = 0.15;
/// How strongly a held bass note runs, compared with a drum hit.
const HUM: f32 = 0.42;
/// The light motor only joins in this many seconds after a drum hit, so the sharp sounds in speech do nothing.
const IN_MUSIC: f32 = 2.0;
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

/// Finds sudden rises in a level. Each gives one hit, which holds for a moment so
/// that the motor can get up to speed, then fades quickly so that the next one stands out.
struct Hits {
    now: Follower,
    usual: Follower,
    /// The loudest lately, so that hits feel the same in quiet and loud parts.
    loudest: Follower,
    /// How far `now` must rise above `usual`.
    jump: f32,
    hold: f32,
    fade: f32,
    /// Seconds before another hit can start.
    gap: f32,
    /// Seconds since the last hit started.
    since: f32,
    ready: bool,
    strength: f32,
    step: f32,
}

impl Hits {
    /// Takes one sample without its sign. Returns true when a hit starts.
    fn run(&mut self, x: f32, allowed: bool) -> bool {
        self.now.run(x);
        self.usual.run(x);
        self.loudest.run(self.now.level);
        self.since += self.step;
        let (now, usual, loudest) = (self.now.level, self.usual.level, self.loudest.level);
        self.ready |= now < usual * 1.15;
        let starts = allowed && self.ready && self.since > self.gap && now > usual * self.jump && now > loudest * 0.3;
        if starts {
            self.since = 0.0;
            self.ready = false;
            self.strength = 0.0;
        }
        if self.since < self.hold {
            // The hit is still growing.
            self.strength = self.strength.max(now / loudest);
        }
        starts
    }

    fn level(&self) -> f32 {
        // Differences in loudness are hard to feel, so weaker hits are lifted a little.
        self.strength.sqrt() * (-(self.since - self.hold).max(0.0) / self.fade).exp()
    }
}

pub struct Bass {
    mode: SoundMode,
    // Time spent in a continuous rumble, used to soften long scenes.
    sustained: f32,
    step: f32,
    bass: [LowPass; 2],
    treble: [LowPass; 2],
    drums: Hits,
    snaps: Hits,
    /// The loudness of everything, so quiet playback feels the same as loud.
    overall: Follower,
}

impl Bass {
    pub fn new(rate: f32, mode: SoundMode) -> Self {
        let hits = |now: [f32; 2], usual: [f32; 2], jump, [hold, fade, gap]: [f32; 3]| Hits {
            now: Follower::new(now[0], now[1], rate),
            usual: Follower::new(usual[0], usual[1], rate),
            loudest: Follower::new(0.002, 5.0, rate),
            jump,
            hold,
            fade,
            gap,
            since: f32::MAX,
            ready: true,
            strength: 0.0,
            step: 1.0 / rate,
        };
        // A lower cutoff keeps deep voices from setting off Movie mode.
        let cutoff = if mode == SoundMode::Movie { 62.0 } else { BASS_HZ };
        Self {
            mode,
            sustained: 0.0,
            step: 1.0 / rate,
            bass: [LowPass::new(cutoff, rate), LowPass::new(cutoff, rate)],
            treble: [LowPass::new(TREBLE_HZ, rate), LowPass::new(TREBLE_HZ, rate)],
            drums: match mode {
                SoundMode::Music => hits([0.004, 0.05], [0.09, 0.14], 1.35, [0.055, 0.06, 0.12]),
                SoundMode::Movie => hits([0.005, 0.04], [0.18, 0.09], 2.2, [0.05, 0.085, 0.1]),
            },
            snaps: hits([0.001, 0.02], [0.05, 0.1], 2.0, [0.03, 0.025, 0.08]),
            overall: Follower::new(0.005, if mode == SoundMode::Movie { 0.12 } else { 3.0 }, rate),
        }
    }

    /// Takes the next mono samples and returns the strength at their end.
    pub fn feed(&mut self, samples: impl Iterator<Item = f32>) -> Motors {
        for x in samples {
            self.overall.run(x.abs());
            let bass = self.bass.iter_mut().fold(x, |x, f| f.run(x)).abs();
            let treble = self.treble.iter_mut().fold(x, |x, f| x - f.run(x)).abs();
            let loud = self.overall.level > SILENCE;
            match self.mode {
                SoundMode::Music => {
                    let bassy = self.drums.now.level > self.overall.level * START;
                    self.drums.run(bass, loud && bassy);
                    self.snaps.run(treble, loud && self.drums.since < IN_MUSIC);
                }
                SoundMode::Movie => {
                    // Reject voices and isolated sharp sounds. The crack can come
                    // just before the bass, so track both onsets independently.
                    let deep = self.drums.now.level > self.overall.level * 0.32;
                    self.drums.run(bass, loud && deep);
                    self.snaps.run(treble, loud && treble > self.overall.level * 0.2);
                    if loud && deep {
                        self.sustained = (self.sustained + self.step).min(3.0);
                    } else {
                        self.sustained = (self.sustained - 4.0 * self.step).max(0.0);
                    }
                }
            }
        }
        if self.overall.level < SILENCE {
            return Motors::default();
        }
        if self.mode == SoundMode::Movie {
            return self.movie_motors();
        }
        let held = self.drums.usual.level;
        let hum = if held > self.overall.level * START {
            HUM * held / self.drums.loudest.level
        } else {
            0.0
        };
        Motors {
            low: motor(self.drums.level().max(hum)),
            // A drum hit also taps the light motor, which starts faster than the heavy one.
            high: motor((0.8 * self.snaps.level()).max(if self.drums.since < 0.035 {
                0.6 * self.drums.level()
            } else {
                0.0
            })),
        }
    }

    fn movie_motors(&self) -> Motors {
        // A brief crack and a deep hit must arrive within 35 ms of each other.
        let impact = self.drums.since < 0.5 && (self.drums.since - self.snaps.since).abs() <= 0.035;
        let hit = self.drums.level();
        let tap = if impact { self.snaps.level().min(hit) } else { 0.0 };

        // Fade in the rolling part over a quarter second, then gradually
        // reduce its strength during a long, steady engine or soundtrack.
        let build = (self.sustained / 0.25).min(1.0);
        let soften = 1.0 - 0.5 * (self.sustained / 3.0);
        let rumble = if self.drums.usual.level > self.overall.level * 0.32 {
            0.65 * build * soften * (self.drums.usual.level / self.drums.loudest.level).min(1.0)
        } else {
            0.0
        };
        Motors {
            low: motor((if impact { hit } else { 0.30 * hit }).max(rumble)),
            high: motor(0.8 * tap),
        }
    }
}

fn motor(strength: f32) -> f32 {
    if strength < 0.04 {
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
        play_mode(SoundMode::Music, seconds, sound)
    }

    fn play_mode(mode: SoundMode, seconds: f32, sound: impl Fn(f32) -> f32) -> Vec<Motors> {
        let samples: Vec<f32> = (0..(seconds * RATE) as usize).map(|i| sound(i as f32 / RATE)).collect();
        let mut bass = Bass::new(RATE, mode);
        samples.chunks(BLOCK).map(|c| bass.feed(c.iter().copied())).collect()
    }

    #[test]
    fn movie_impact_taps_then_fades_before_dialogue() {
        let motors = play_mode(SoundMode::Movie, 2.0, |t| {
            let time = t - 0.5;
            if time < 0.0 {
                voice(t)
            } else {
                0.6 * (-time * 9.0).exp() * (TAU * 48.0 * time).sin()
                    + 0.7 * (-time * 55.0).exp() * hiss(t)
                    + if time > 0.25 { voice(t) + snare(t) } else { 0.0 }
            }
        });
        assert!(motors[50..55].iter().any(|m| m.high > 0.4 && m.low > 0.6));
        assert!(motors[65..].iter().all(|m| m.high == 0.0));
        assert!(motors[110..].iter().all(|m| *m == Motors::default()));
    }

    #[test]
    fn movie_ignores_dialogue_and_sharp_sounds_without_bass() {
        for pitch in [80.0, 140.0] {
            let motors = play_mode(SoundMode::Movie, 3.0, |t| voiced(t, pitch) + snare(t));
            assert!(motors.iter().all(|m| *m == Motors::default()), "voice at {pitch} Hz");
        }
    }

    #[test]
    fn movie_engine_builds_softens_and_stops() {
        let motors = play_mode(SoundMode::Movie, 5.0, |t| {
            let volume = (t * 3.0).min(1.0) * (4.0 - t).clamp(0.0, 1.0);
            volume * 0.4 * (TAU * 45.0 * t).sin()
        });
        assert!(motors.iter().all(|m| m.high == 0.0));
        assert!(
            motors[60].low > motors[10].low,
            "early {:?}, built {:?}",
            motors[10],
            motors[60]
        );
        assert!(motors[250].low < motors[60].low && motors[250].low > 0.2);
        assert_eq!(motors[499], Motors::default());
    }

    /// A drum hit twice a second.
    fn kick(t: f32) -> f32 {
        let t = t % 0.5;
        0.7 * (-t * 14.0).exp() * (TAU * 55.0 * t).sin()
    }

    /// A voice-like sound: 140 Hz with overtones, in syllables.
    fn voice(t: f32) -> f32 {
        voiced(t, 140.0)
    }

    fn voiced(t: f32, pitch: f32) -> f32 {
        let tone: f32 = (1..12).map(|n| (TAU * pitch * n as f32 * t).sin() / n as f32).sum();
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

    /// Noise that fades within a few hundredths of a second, between the beats.
    fn snare(t: f32) -> f32 {
        let t = (t + 0.25) % 0.5;
        0.4 * (-t * 40.0).exp() * hiss(t)
    }

    fn hiss(t: f32) -> f32 {
        ((t * RATE).round() * 12.9898).sin() * 43758.547 % 1.0
    }

    #[test]
    fn drum_hits_stand_out_from_a_held_bass_note() {
        let motors = play(5.0, |t| kick(t) + 0.15 * (TAU * 45.0 * t).sin());
        let hits = around_beats(&motors, 0.0, 0.1, |m| m.low);
        let between = around_beats(&motors, 0.35, 0.45, |m| m.low);
        assert!(hits.iter().all(|&s| s > 0.8), "hits {hits:?}");
        assert!(between.iter().all(|&s| s > 0.0 && s < 0.5), "between {between:?}");
    }

    #[test]
    fn a_held_bass_note_hums_softly() {
        let motors = play(4.0, |t| 0.4 * (TAU * 50.0 * t).sin());
        assert!(
            motors[100..]
                .iter()
                .all(|m| m.low > 0.2 && m.low < 0.7 && m.high == 0.0)
        );
    }

    #[test]
    fn snares_tap_the_light_motor_only() {
        let motors = play(5.0, |t| kick(t) + snare(t));
        let taps = around_beats(&motors, 0.25, 0.33, |m| m.high);
        let heavy = around_beats(&motors, 0.27, 0.33, |m| m.low);
        assert!(taps.iter().all(|&s| s > 0.4), "taps {taps:?}");
        assert!(heavy.iter().all(|&s| s < 0.45), "heavy {heavy:?}");
    }

    #[test]
    fn sharp_sounds_in_speech_do_nothing() {
        let motors = play(4.0, |t| voice(t) + snare(t));
        assert!(motors[20..].iter().all(|m| m.high == 0.0));
    }

    /// Prints what a song-like loop does to the motors: cargo test shape -- --ignored --nocapture
    #[test]
    #[ignore = "for looking at, not a check"]
    fn shape() {
        let song = |t: f32| kick(t) + snare(t) + 0.2 * voice(t) + 0.12 * (TAU * 49.0 * t).sin();
        for m in &play(3.0, song)[200..260] {
            let bar = |v: f32| "#".repeat((v * 30.0) as usize);
            println!("{:30} | {}", bar(m.low), bar(m.high));
        }
    }

    #[test]
    fn fast_beats_stay_separate() {
        // Four hits a second, as in fast dance music.
        let motors = play(5.0, |t| {
            0.7 * (-(t % 0.25) * 18.0).exp() * (TAU * 55.0 * (t % 0.25)).sin()
        });
        for beat in motors[100..].chunks_exact(25) {
            let most = beat.iter().map(|m| m.low).fold(0.0, f32::max);
            let least = beat.iter().map(|m| m.low).fold(1.0, f32::min);
            assert!(most > 0.8 && least < 0.4, "{most} {least}");
        }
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
