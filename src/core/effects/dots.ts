// A quiet grid of dots, as numbers (D587): the effect for most of the year. The dots stand
// still, barely there; a slow wave of light crosses them, they lift a little near the pointer,
// and a click sends one ring outward. No DOM and no clock: the caller asks how bright each dot
// is at a time.

/** Dots are this far apart, in CSS pixels. */
export const DOT_GAP = 26;
/** A dot at rest, and the most the wave, the pointer and a ring each add (opacity, 0 to 1). */
const REST = 0.035;
const WAVE = 0.085;
const NEAR = 0.2;
const RING = 0.26;
/** How far the pointer reaches. */
const REACH = 130;
/** A ring's speed (pixels a second), width and life (seconds). */
const RING_SPEED = 260;
const RING_WIDTH = 34;
const RING_LIFE = 2.2;

export interface Ripple {
  x: number;
  y: number;
  /** Seconds since the click. */
  age: number;
}

export class Dots {
  ripples: Ripple[] = [];
  time = 0;
  pointer: { x: number; y: number } | null = null;

  /** A ring starts here. */
  ripple(x: number, y: number): void {
    this.ripples.push({ x, y, age: 0 });
    if (this.ripples.length > 6) this.ripples.shift();
  }

  step(dt: number): void {
    const step = Math.min(dt, 0.1);
    this.time += step;
    for (const r of this.ripples) r.age += step;
    this.ripples = this.ripples.filter((r) => r.age < RING_LIFE);
  }

  /** A ring is still on its way: draw every frame instead of now and then. */
  get lively(): boolean {
    return this.ripples.length > 0;
  }

  /** How bright the dot at (x, y) is now, 0 to 1. */
  glow(x: number, y: number): number {
    // Two slow waves at different angles: where both are high, a soft patch of light passes.
    const a = Math.sin(x * 0.0042 + y * 0.0031 - this.time * 0.32);
    const b = Math.sin(x * -0.0027 + y * 0.0049 + this.time * 0.21 + 1.7);
    const wave = Math.max(0, (a + b) / 2);
    let glow = REST + WAVE * wave * wave;
    const p = this.pointer;
    if (p) {
      const d = Math.hypot(x - p.x, y - p.y);
      if (d < REACH) glow += NEAR * (1 - d / REACH) ** 2;
    }
    for (const r of this.ripples) {
      const off = Math.abs(Math.hypot(x - r.x, y - r.y) - r.age * RING_SPEED);
      if (off < RING_WIDTH) glow += RING * (1 - off / RING_WIDTH) * (1 - r.age / RING_LIFE);
    }
    return Math.min(1, glow);
  }
}
