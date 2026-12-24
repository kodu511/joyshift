/** A value on a spring. It overshoots a little, then settles. */
export class Spring {
  constructor(stiffness, damping, value = 0) {
    Object.assign(this, { stiffness, damping, value, speed: 0, target: value });
  }
  push(speed) { this.speed += speed; }
  step(dt) {
    this.speed += ((this.target - this.value) * this.stiffness - this.speed * this.damping) * dt;
    this.value += this.speed * dt;
    return this.value;
  }
}

export const STEP = 1 / 240;

/** Runs `step` a whole number of times, so springs behave the same at any frame rate. */
export function fixedSteps(step) {
  let owed = 0;
  return seconds => {
    owed = Math.min(owed + seconds, 0.1);
    while (owed >= STEP) { step(STEP); owed -= STEP; }
  };
}
