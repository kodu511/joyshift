// A slider whose thumb hangs on a spring: it lags behind the hand, stretches
// as it moves, and swings a little when it stops.
import { Spring, fixedSteps } from './physics.js';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class Slider {
  /**
   * `stops` is how many places the thumb can rest at, or 0 for anywhere.
   * `change(value, done)` gets a stop's number, or a value from 0 to 1. `text(value)` says it in words.
   */
  constructor(track, { stops = 0, value, change, text, calm }) {
    Object.assign(this, { track, stops, change, text, calm, thumb: track.querySelector('.thumb'), spring: new Spring(420, 19), held: null, running: false });
    track.setAttribute('aria-valuemin', 0); track.setAttribute('aria-valuemax', stops ? stops - 1 : 100);
    this.set(value);
    this.spring.value = this.spring.target;
    this.place();
    track.addEventListener('pointerdown', e => { track.setPointerCapture(e.pointerId); this.held = { x: e.clientX, grip: this.gripAt(e), moved: false }; this.drag(e); });
    track.addEventListener('pointermove', e => { if (this.held) { this.held.moved ||= Math.abs(e.clientX - this.held.x) > 3; this.drag(e); } });
    for (const type of ['pointerup', 'pointercancel']) track.addEventListener(type, () => { if (this.held) { this.held = null; this.pick(this.near(this.spring.target), true); } });
    track.addEventListener('keydown', e => {
      const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (by) { e.preventDefault(); this.pick(clamp(this.value + by * (stops ? 1 : 0.05), 0, stops ? stops - 1 : 1), true); }
    });
    new ResizeObserver(() => this.place()).observe(track);
  }

  get room() { return this.track.clientWidth - this.thumb.offsetWidth - 2 * this.thumb.offsetLeft; }
  /** Where on the thumb it was taken hold of, so that it doesn't jump to the pointer. */
  gripAt(e) {
    const from = this.thumb.getBoundingClientRect(), width = this.thumb.offsetWidth;
    return e.clientX >= from.left && e.clientX <= from.right ? clamp(e.clientX - from.left, 0, width) : width / 2;
  }
  near(place) { const v = clamp(place, 0, 1); return this.stops ? Math.round(v * (this.stops - 1)) : v; }

  drag(e) {
    const at = (e.clientX - this.track.getBoundingClientRect().left - this.thumb.offsetLeft - this.held.grip) / this.room;
    // Past the ends it only gives a little.
    const over = at < 0 ? at : at > 1 ? at - 1 : 0;
    this.spring.target = clamp(at, 0, 1) + Math.sign(over) * 0.12 * (1 - Math.exp(-Math.abs(over) * 4));
    if (!this.stops) this.pick(this.near(at), false);
    this.run();
  }
  pick(value, done) {
    const same = value === this.value;
    this.set(value, !done);
    if (!same || !this.stops) this.change(value, done);
  }
  /** Moves the thumb to a value without reporting it. */
  set(value, held = false) {
    this.value = value;
    if (!held) this.spring.target = this.stops ? value / (this.stops - 1) : value;
    this.track.setAttribute('aria-valuenow', this.stops ? value : Math.round(value * 100));
    this.track.setAttribute('aria-valuetext', this.text(value));
    this.run();
  }

  place() {
    const s = this.spring, speed = Math.min(1, Math.abs(s.speed) / 9);
    this.thumb.style.transform = `translateX(${(s.value * this.room).toFixed(2)}px) scale(${(1 + speed * 0.28).toFixed(3)}, ${(1 - speed * 0.2).toFixed(3)})`;
  }
  run() {
    if (this.calm.matches) { this.spring.value = this.spring.target; this.spring.speed = 0; this.place(); return; }
    if (this.running) return;
    this.running = true;
    let before = performance.now();
    const steps = fixedSteps(dt => this.spring.step(dt)), frame = now => {
      steps(Math.max(0, now - before) / 1000); before = now;
      const s = this.spring;
      this.running = !!this.held || Math.abs(s.speed) > 0.002 || Math.abs(s.target - s.value) > 0.0005;
      if (!this.running) s.value = s.target;
      this.place();
      if (this.running) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
}
