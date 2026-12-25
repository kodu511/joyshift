//! Decides when the window switcher opens and how it moves. Knows nothing about Windows.

use std::time::{Duration, Instant};

/// Both triggers have to go down within this long of each other to count as one press.
const AT_ONCE: Duration = Duration::from_millis(300);
/// A trigger counts as held this long after it is let go, because a controller
/// with turbo turned on lets go of it many times a second.
const TRIGGER_GRACE: Duration = Duration::from_millis(120);

/// Notices when both triggers are pressed together.
#[derive(Default)]
pub struct Chord {
    /// When each trigger went down, and when it was last down.
    held: [Option<(Instant, Instant)>; 2],
    /// Both have to be let go before they count again.
    used: bool,
}

impl Chord {
    /// True once for each press of both triggers.
    pub fn update(&mut self, now: Instant, pulled: [bool; 2]) -> bool {
        for (held, pulled) in self.held.iter_mut().zip(pulled) {
            if pulled {
                held.get_or_insert((now, now)).1 = now;
            } else if held.is_some_and(|(_, last)| now - last > TRIGGER_GRACE) {
                *held = None;
            }
        }
        match self.held {
            [None, None] => self.used = false,
            [Some((a, _)), Some((b, _))] if !self.used && a.max(b) - a.min(b) <= AT_ONCE => {
                self.used = true;
                return true;
            }
            _ => {}
        }
        false
    }

    /// True from a press of both triggers until one is let go.
    pub fn is_down(&self) -> bool {
        self.used && self.held.iter().all(Option::is_some)
    }

    /// True from a press of both triggers until both are let go.
    pub fn is_held(&self) -> bool {
        self.used
    }
}

/// A stick starts to count here, and stops counting a little lower, so that it cannot flicker.
const PUSH_ON: f32 = 0.5;
const PUSH_OFF: f32 = 0.35;
/// How long a held stick waits before it keeps going, so that one flick moves by one.
const REPEAT_DELAY: Duration = Duration::from_millis(360);
/// Seconds between steps for the gentlest and the furthest push.
const REPEAT: [f32; 2] = [0.26, 0.1];

/// Turns a stick pushed left or right into steps.
pub struct Stepper {
    /// -1, 0 or 1.
    direction: i32,
    next: Instant,
}

impl Stepper {
    /// A stick that is already pushed waits before its first step, as it may have been moving the pointer.
    pub fn new(now: Instant, x: f32) -> Self {
        Self {
            direction: if x.abs() > PUSH_OFF { x.signum() as i32 } else { 0 },
            next: now + REPEAT_DELAY,
        }
    }

    /// Takes the stick from -1 to 1. Returns -1, 0 or 1.
    pub fn update(&mut self, now: Instant, x: f32) -> i32 {
        let limit = if self.direction == 0 { PUSH_ON } else { PUSH_OFF };
        let direction = if x.abs() > limit { x.signum() as i32 } else { 0 };
        if direction != self.direction {
            self.direction = direction;
            self.next = now + REPEAT_DELAY;
            return direction;
        }
        if direction == 0 || now < self.next {
            return 0;
        }
        let far = ((x.abs() - PUSH_ON) / (1.0 - PUSH_ON)).clamp(0.0, 1.0);
        self.next = now + Duration::from_secs_f32(REPEAT[0] + (REPEAT[1] - REPEAT[0]) * far);
        direction
    }
}

/// Swings per second, in radians, and how much of the swing is damped. 1 would never overshoot.
const SPRING_SPEED: f32 = 17.0;
const SPRING_DAMPING: f32 = 0.92;

/// Which window is chosen, and where the row of windows is on its way there.
pub struct Row {
    count: usize,
    chosen: usize,
    /// The window in the middle. In between two windows while the row moves.
    pub at: f32,
    speed: f32,
}

impl Row {
    pub fn new(count: usize) -> Self {
        Self {
            count,
            chosen: 0,
            at: 0.0,
            speed: 0.0,
        }
    }

    pub fn chosen(&self) -> usize {
        self.chosen
    }

    pub fn choose(&mut self, index: usize) {
        self.chosen = index;
    }

    /// Whether there are no more windows that way.
    pub fn is_last(&self, direction: i32) -> bool {
        self.chosen
            .checked_add_signed(direction as isize)
            .is_none_or(|next| next >= self.count)
    }

    pub fn step(&mut self, direction: i32) {
        if !self.is_last(direction) {
            self.chosen = self.chosen.saturating_add_signed(direction as isize);
        }
    }

    /// The end of the row gives a little and springs back.
    pub fn bump(&mut self, direction: i32) {
        self.speed = direction as f32 * 3.0;
    }

    pub fn advance(&mut self, seconds: f32) {
        // Small steps give the same movement at every screen refresh rate.
        let parts = (seconds / 0.002).ceil().max(1.0);
        let dt = seconds / parts;
        for _ in 0..parts as usize {
            let pull = (self.chosen as f32 - self.at) * SPRING_SPEED * SPRING_SPEED;
            self.speed += (pull - 2.0 * SPRING_DAMPING * SPRING_SPEED * self.speed) * dt;
            self.at += self.speed * dt;
        }
    }
}

/// Goes from 0 to 1, fast at first and then softly, without overshooting.
pub fn settle(seconds: f32, speed: f32) -> f32 {
    let t = (seconds * speed).max(0.0);
    1.0 - (1.0 + t) * (-t).exp()
}

pub type Point = [f32; 2];
/// Top left, top right, bottom right, bottom left.
pub type Corners = [Point; 4];
pub type Matrix = [[f32; 3]; 3];

pub fn mix(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

pub fn mix_corners(a: Corners, b: Corners, t: f32) -> Corners {
    std::array::from_fn(|i| [mix(a[i][0], b[i][0], t), mix(a[i][1], b[i][1], t)])
}

pub fn rectangle(left: f32, top: f32, width: f32, height: f32) -> Corners {
    [
        [left, top],
        [left + width, top],
        [left + width, top + height],
        [left, top + height],
    ]
}

/// The largest share of the screen that the chosen window takes, across and down.
const CARD: [f32; 2] = [0.56, 0.58];
/// The space between two windows, as a share of the screen's width.
const GAP: f32 = 0.012;
/// How far the windows at the sides are turned, in radians, and how much smaller they are.
const TURN: f32 = 0.3;
const SIDE: f32 = 0.8;
/// The middle of the row, as a share of the screen's height. The title goes below it.
const MIDDLE: f32 = 0.47;
/// The distance to the eye, in screen widths. Shorter makes turned windows look more slanted.
const EYE: f32 = 1.5;

/// Where a window is drawn.
#[derive(Clone, Copy, Debug)]
pub struct Place {
    pub corners: Corners,
    /// 1 in the middle, 0 from the next window on.
    pub near: f32,
    /// Fades out far to the side.
    pub alpha: f32,
}

/// The size a window gets in the middle of the row. Small windows stay as they are.
pub fn card_size(window: [f32; 2], screen: [f32; 2]) -> [f32; 2] {
    let [w, h] = window.map(|side| side.max(1.0));
    let scale = (screen[0] * CARD[0] / w).min(screen[1] * CARD[1] / h).min(1.0);
    [w * scale, h * scale]
}

/// Places every window for a row that is at `at`.
pub fn arrange(sizes: &[[f32; 2]], at: f32, screen: [f32; 2]) -> Vec<Place> {
    // Windows stand next to each other, so wide ones need more room.
    let mut middles = vec![0.0f32];
    for pair in sizes.windows(2) {
        let room = (pair[0][0] + pair[1][0]) / 2.0 * (1.0 + SIDE) / 2.0 + GAP * screen[0];
        middles.push(middles.last().unwrap() + room);
    }
    let last = sizes.len().saturating_sub(1);
    let left = (at.floor().max(0.0) as usize).min(last);
    let right = (left + 1).min(last);
    let view = if at < 0.0 || left == right {
        // Past an end, the row gives by a share of the screen.
        middles[left] + (at - left as f32) * screen[0] * 0.3
    } else {
        mix(middles[left], middles[right], at - left as f32)
    };
    sizes
        .iter()
        .enumerate()
        .map(|(i, &[w, h])| {
            let away = i as f32 - at;
            let side = away.clamp(-1.0, 1.0);
            // Eases in and out of the middle, so that turning has no hard start.
            let turned = side.abs() * side.abs() * (3.0 - 2.0 * side.abs());
            let scale = mix(1.0, SIDE, turned) * (1.0 - 0.05 * (away.abs() - 1.0).clamp(0.0, 4.0));
            let (sin, cos) = (TURN * turned * side.signum()).sin_cos();
            let eye = EYE * screen[0];
            let corner = |x: f32, y: f32| {
                let (x, y) = (x * w * scale / 2.0, y * h * scale / 2.0);
                // The edge away from the middle comes forward, as on a curved screen.
                let depth = eye / (eye - x * sin);
                [
                    screen[0] / 2.0 + (middles[i] - view) + x * cos * depth,
                    screen[1] * MIDDLE + y * depth,
                ]
            };
            Place {
                corners: [
                    corner(-1.0, -1.0),
                    corner(1.0, -1.0),
                    corner(1.0, 1.0),
                    corner(-1.0, 1.0),
                ],
                near: 1.0 - turned,
                alpha: (4.0 - away.abs()).clamp(0.0, 1.0),
            }
        })
        .collect()
}

/// The matrix that turns a point on the screen into a place on the window, from 0 to 1 each way.
/// None if the corners do not form a window.
pub fn screen_to_card(c: &Corners) -> Option<Matrix> {
    let [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = *c;
    let (dx1, dx2, sx) = (x1 - x2, x3 - x2, x0 - x1 + x2 - x3);
    let (dy1, dy2, sy) = (y1 - y2, y3 - y2, y0 - y1 + y2 - y3);
    let bottom = dx1 * dy2 - dx2 * dy1;
    if bottom.abs() < 1e-3 {
        return None;
    }
    let g = (sx * dy2 - dx2 * sy) / bottom;
    let h = (dx1 * sy - sx * dy1) / bottom;
    let m = [
        [x1 - x0 + g * x1, x3 - x0 + h * x3, x0],
        [y1 - y0 + g * y1, y3 - y0 + h * y3, y0],
        [g, h, 1.0],
    ];
    // The inverse, up to a factor.
    let minor = |r: usize, c: usize| {
        let (r1, r2, c1, c2) = ((r + 1) % 3, (r + 2) % 3, (c + 1) % 3, (c + 2) % 3);
        m[r1][c1] * m[r2][c2] - m[r1][c2] * m[r2][c1]
    };
    let mut inverse: Matrix = std::array::from_fn(|r| std::array::from_fn(|c| minor(c, r)));
    // The same factor in the middle of the window every time, so that matrices can be mixed.
    let middle = [(x0 + x1 + x2 + x3) / 4.0, (y0 + y1 + y2 + y3) / 4.0];
    let factor = inverse[2][0] * middle[0] + inverse[2][1] * middle[1] + inverse[2][2];
    if factor.abs() < 1e-9 {
        return None;
    }
    inverse.iter_mut().flatten().for_each(|v| *v /= factor);
    Some(inverse)
}

/// The haptics for a step: from one side of the controller to the other, the way the windows are gone through.
/// Each tap is a side (0 is left), a strength from 0 to 1 and when it starts.
pub fn sweep(direction: i32) -> [(usize, f32, Duration); 2] {
    let to = usize::from(direction > 0);
    [(1 - to, 0.35, Duration::ZERO), (to, 0.6, Duration::from_millis(55))]
}

/// The haptics for the end of the row: one firmer tap on the side that has no more windows.
pub fn bump(direction: i32) -> (usize, f32, Duration) {
    (usize::from(direction > 0), 0.85, Duration::ZERO)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: Duration = Duration::from_millis(1);
    const SCREEN: [f32; 2] = [1920.0, 1080.0];

    /// Runs a chord for `ms` with each trigger as given, and counts how often it goes off.
    fn chord(ms: u32, pulled: impl Fn(u32) -> [bool; 2]) -> usize {
        let (mut chord, start) = (Chord::default(), Instant::now());
        (0..ms)
            .step_by(8)
            .filter(|&t| chord.update(start + MS * t, pulled(t)))
            .count()
    }

    #[test]
    fn both_triggers_at_once_count_once() {
        assert_eq!(chord(2000, |t| [t > 100, t > 180]), 1);
        assert_eq!(chord(2000, |t| [t > 180, t > 100]), 1);
    }

    #[test]
    fn one_trigger_or_a_late_second_one_does_nothing() {
        assert_eq!(chord(2000, |t| [t > 100, false]), 0);
        assert_eq!(chord(2000, |t| [t > 100, t > 900]), 0);
    }

    #[test]
    fn a_second_press_counts_again() {
        assert_eq!(chord(2000, |t| [t % 1000 < 300; 2]), 2);
    }

    #[test]
    fn turbo_does_not_press_again() {
        assert_eq!(chord(3000, |t| [true, t % 100 < 50]), 1);
        assert_eq!(chord(3000, |t| [t % 90 < 45, t % 100 < 50]), 1);
    }

    #[test]
    fn it_is_down_until_a_trigger_is_let_go() {
        // The right trigger repeats by itself until it is let go for real.
        let (mut chord, start) = (Chord::default(), Instant::now());
        let mut down = vec![];
        for t in (0..2000).step_by(8) {
            chord.update(start + MS * t, [t < 1500, t < 1000 && t % 100 < 50]);
            down.push((t, chord.is_down()));
        }
        assert!(
            down.iter().all(|&(t, d)| d == (t < 1080) || (1000..1130).contains(&t)),
            "{down:?}"
        );
        assert!(!chord.is_held());
    }

    fn steps(ms: u32, stick: impl Fn(u32) -> f32) -> Vec<i32> {
        let start = Instant::now();
        let mut stepper = Stepper::new(start, stick(0));
        (0..ms)
            .step_by(8)
            .map(|t| stepper.update(start + MS * t, stick(t)))
            .filter(|&s| s != 0)
            .collect()
    }

    #[test]
    fn a_flick_moves_by_one() {
        assert_eq!(steps(1000, |t| if (100..300).contains(&t) { 1.0 } else { 0.0 }), [1]);
        assert_eq!(steps(1000, |t| if (100..300).contains(&t) { -0.7 } else { 0.0 }), [-1]);
    }

    #[test]
    fn a_held_stick_keeps_going_and_faster_when_pushed_further() {
        let far = |x| steps(2000, |t| if t < 50 { 0.0 } else { x }).len();
        assert!(far(0.55) >= 5 && far(1.0) >= 14 && far(1.0) > 2 * far(0.55));
        assert_eq!(far(0.3), 0);
    }

    #[test]
    fn a_wobbling_stick_does_not_step_twice() {
        assert_eq!(
            steps(340, |t| if t < 20 {
                0.0
            } else if t % 16 == 0 {
                0.52
            } else {
                0.45
            })
            .len(),
            1
        );
    }

    #[test]
    fn a_stick_already_pushed_waits_first() {
        assert_eq!(steps(300, |_| 1.0).len(), 0);
        assert!(steps(600, |_| 1.0).len() >= 2);
    }

    #[test]
    fn the_row_arrives_quickly_and_barely_overshoots() {
        let mut row = Row::new(3);
        row.step(1);
        let mut most: f32 = 0.0;
        for _ in 0..24 {
            row.advance(1.0 / 60.0);
            most = most.max(row.at);
        }
        assert!((row.at - 1.0).abs() < 0.02 && most < 1.02, "{} {most}", row.at);
    }

    #[test]
    fn the_row_moves_the_same_at_every_refresh_rate() {
        let at = |rate: usize| {
            let mut row = Row::new(2);
            row.step(1);
            (0..rate / 10).for_each(|_| row.advance(1.0 / rate as f32));
            row.at
        };
        assert!((at(60) - at(240)).abs() < 0.02);
    }

    #[test]
    fn the_end_of_the_row_gives_a_little_and_comes_back() {
        let mut row = Row::new(2);
        assert!(row.is_last(-1) && !row.is_last(1));
        row.step(-1);
        assert_eq!(row.chosen(), 0);
        row.bump(-1);
        let least = (0..30).fold(0.0f32, |least, _| {
            row.advance(1.0 / 60.0);
            least.min(row.at)
        });
        assert!((-0.2..-0.03).contains(&least), "{least}");
        assert!(row.at.abs() < 0.01);
    }

    #[test]
    fn the_chosen_window_is_flat_and_in_the_middle() {
        let sizes = [[900.0, 600.0], [400.0, 600.0], [1000.0, 560.0]];
        for i in 0..3 {
            let place = arrange(&sizes, i as f32, SCREEN)[i];
            let [[l, t], [r, _], [_, b], _] = place.corners;
            assert!(((l + r) / 2.0 - 960.0).abs() < 0.1);
            assert!((r - l - sizes[i][0]).abs() < 0.1 && (b - t - sizes[i][1]).abs() < 0.1);
            assert_eq!(place.near, 1.0);
        }
    }

    #[test]
    fn the_row_moves_without_jumps() {
        let sizes = [[900.0, 600.0], [400.0, 600.0], [1000.0, 560.0]];
        let left = |at: f32, i: usize| arrange(&sizes, at, SCREEN)[i].corners[0][0];
        for step in -20..220 {
            let at = step as f32 / 100.0;
            for i in 0..3 {
                let moved = left(at, i) - left(at + 0.01, i);
                assert!((0.0..30.0).contains(&moved), "window {i} at {at}: {moved}");
            }
        }
    }

    #[test]
    fn small_windows_are_not_blown_up() {
        assert_eq!(card_size([300.0, 200.0], SCREEN), [300.0, 200.0]);
        let [w, h] = card_size([1920.0, 1040.0], SCREEN);
        assert!(w <= 1920.0 * CARD[0] + 0.1 && h <= 1080.0 * CARD[1] + 0.1);
    }

    #[test]
    fn the_matrix_finds_every_corner() {
        let corners = arrange(&[[900.0, 600.0], [800.0, 500.0]], 0.0, SCREEN)[1].corners;
        let m = screen_to_card(&corners).unwrap();
        for ([x, y], wanted) in corners
            .into_iter()
            .zip([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]])
        {
            let [u, v, w] = m.map(|row| row[0] * x + row[1] * y + row[2]);
            assert!((u / w - wanted[0]).abs() < 0.001 && (v / w - wanted[1]).abs() < 0.001);
        }
        assert!(screen_to_card(&[[5.0, 5.0]; 4]).is_none());
    }

    #[test]
    fn haptics_go_the_way_of_the_step() {
        assert_eq!(sweep(1).map(|t| t.0), [0, 1]);
        assert_eq!(sweep(-1).map(|t| t.0), [1, 0]);
        assert_eq!((bump(1).0, bump(-1).0), (1, 0));
    }
}
