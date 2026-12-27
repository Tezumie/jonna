// Fireworks, as numbers (D585): rockets that rise and burst into sparks that fall and fade.
// No DOM and no clock of its own: the caller steps it and draws what it holds. One of the
// effects a new chat's background can play (`extensions/agent/chatEffects.ts`).

export interface Rocket {
  x: number;
  y: number;
  /** Pixels a second: most lean a little to one side. */
  vx: number;
  /** Pixels a second, upward negative: it slows as it climbs. */
  vy: number;
  /** About how high it gets before it bursts, at the top of its arc. */
  targetY: number;
  /** Which of the caller's colors. */
  color: number;
}

export interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Seconds lived, of `life`. */
  age: number;
  life: number;
  color: number;
  /** How much harder than usual it falls (a willow's strands). */
  fall?: number;
  /** The age at which it bursts again into a small ring (a crossette's arms). */
  split?: number;
}

/** The shapes a burst takes. */
export const FIREWORK_STYLES = ["peony", "ring", "willow", "star", "crossette"] as const;
export type FireworkStyle = (typeof FIREWORK_STYLES)[number];

/** A rectangle in the area's own pixels. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** How far outside a box to keep, so a burst's edge doesn't reach into it either. */
const CLEAR = 30;
const inside = (b: Box, x: number, y: number, margin: number): boolean =>
  x > b.left - margin && x < b.right + margin && y > b.top - margin && y < b.bottom + margin;

/** A number in [0, 1), as Math.random gives: passed in so tests can fix it. */
export type Random = () => number;

const GRAVITY = 110;
/** Speed kept each second: sparks slow as they spread. */
const DRAG = 0.12;
/** What slows a rocket on its way up, so it arcs and hangs before it bursts. */
const ROCKET_GRAVITY = 520;
/** It bursts just before it would stop climbing. */
const BURST_SPEED = 45;
/** The most a rocket leans, in pixels a second sideways. */
const LEAN = 75;
/** Never more than this many sparks at once, however fast the clicks come. */
export const MAX_SPARKS = 900;

export class Fireworks {
  rockets: Rocket[] = [];
  sparks: Spark[] = [];

  constructor(
    private readonly colors: number,
    private readonly random: Random = Math.random,
  ) {}

  /** Nothing left to draw. */
  get idle(): boolean {
    return this.rockets.length === 0 && this.sparks.length === 0;
  }

  /**
   * A rocket from the bottom edge, to burst anywhere across the area's upper part. `avoid` is
   * a box to keep bursts out of when there is room around it (the chat's cards and message
   * box): above it or beside it, rather than over it.
   */
  launch(width: number, height: number, avoid?: Box): void {
    if (width <= 0 || height <= 0) return;
    let targetX = 0;
    let targetY = 0;
    // A few tries at a spot outside the box; the last try stands wherever it is.
    for (let tries = 0; tries < 8; tries++) {
      targetX = width * (0.06 + this.random() * 0.88);
      targetY = height * (0.08 + this.random() * 0.5);
      if (!avoid || !inside(avoid, targetX, targetY, CLEAR)) break;
    }
    // Fast enough off the ground to run out of speed at that height.
    const vy = -Math.sqrt(2 * ROCKET_GRAVITY * (height - targetY) + BURST_SPEED ** 2);
    // One in four goes almost straight up; the rest lean left or right.
    const lean = (this.random() * 2 - 1) * LEAN * (this.random() < 0.25 ? 0.12 : 1);
    // It starts where its lean will bring it to that spot.
    const climb = (-vy - BURST_SPEED) / ROCKET_GRAVITY;
    this.rockets.push({
      x: targetX - lean * climb,
      y: height,
      vx: lean,
      vy,
      targetY,
      color: this.pickColor(),
    });
  }

  /**
   * A burst right there (a click, or a rocket at its height), in one of FIREWORK_STYLES and
   * from the smallest size up to half as large again. Both are picked here unless given.
   */
  burst(
    x: number,
    y: number,
    color = this.pickColor(),
    style: FireworkStyle = FIREWORK_STYLES[
      Math.floor(this.random() * FIREWORK_STYLES.length) % FIREWORK_STYLES.length
    ] ?? "peony",
    scale = 1 + this.random() * 0.5,
  ): void {
    const size = Math.min(1.5, Math.max(1, scale));
    const speed = (150 + this.random() * 90) * size;
    const count = Math.round((40 + Math.floor(this.random() * 16)) * size);
    const second =
      this.colors > 1
        ? (color + 1 + Math.floor(this.random() * (this.colors - 1))) % this.colors
        : color;
    const at = { x, y };
    if (style === "ring") {
      // One clean circle, and a small one inside it.
      this.ring(at, count, speed, 0, 1, color);
      this.ring(at, Math.floor(count / 3), speed * 0.3, 0, 0.7, second);
    } else if (style === "willow") {
      // Slow and long-lived: the sparks droop into hanging strands.
      this.ring(at, count, speed * 0.6, 0.35, 2.2, color, { fall: 1.8 });
    } else if (style === "star") {
      // Spokes: sparks strung out along a few directions.
      const spokes = 6 + Math.floor(this.random() * 3);
      const turn = this.random() * Math.PI * 2;
      for (let k = 0; k < 6; k++)
        this.ring(at, spokes, speed * (0.25 + k * 0.17), 0, 1 + k * 0.05, k < 2 ? second : color, {
          turn,
        });
    } else if (style === "crossette") {
      // A few heavy sparks that each burst again on their way out.
      this.ring(at, 6 + Math.floor(this.random() * 3), speed * 0.75, 0.1, 0.45, color, {
        split: 0.4,
      });
      this.ring(at, Math.floor(count / 3), speed * 0.35, 0.4, 0.7, second);
    } else {
      // Peony: an even outer ring, a slower inner one in another color, a few thrown wide.
      this.ring(at, count, speed, 0.12, 1.1, color);
      this.ring(at, Math.floor(count / 2), speed * 0.5, 0.3, 0.8, second);
      this.ring(at, 8, speed * 1.35, 0.9, 1.5, color);
    }
  }

  /** `count` sparks around a point: `spread` is how uneven their speed is, 0 a clean ring. */
  private ring(
    at: { x: number; y: number },
    count: number,
    speed: number,
    spread: number,
    life: number,
    color: number,
    more: { fall?: number; split?: number; turn?: number } = {},
  ): void {
    const n = Math.min(count, MAX_SPARKS - this.sparks.length);
    const turn = more.turn ?? this.random() * Math.PI * 2;
    for (let i = 0; i < n; i++) {
      const angle = turn + (i / count) * Math.PI * 2;
      const v = speed * (1 - spread * this.random());
      this.sparks.push({
        x: at.x,
        y: at.y,
        vx: Math.cos(angle) * v,
        vy: Math.sin(angle) * v,
        age: 0,
        life: life * (0.75 + this.random() * 0.5),
        color,
        ...(more.fall !== undefined && { fall: more.fall }),
        ...(more.split !== undefined && { split: more.split }),
      });
    }
  }

  /** `dt` seconds on. A long gap (a hidden tab coming back) counts as a short one. */
  step(dt: number): void {
    const t = Math.min(Math.max(dt, 0), 0.05);
    const flying: Rocket[] = [];
    for (const r of this.rockets) {
      r.vy += ROCKET_GRAVITY * t;
      r.x += r.vx * t;
      r.y += r.vy * t;
      if (r.vy >= -BURST_SPEED) this.burst(r.x, r.y, r.color);
      else flying.push(r);
    }
    this.rockets = flying;
    const slow = DRAG ** t;
    const alive: Spark[] = [];
    const again: Spark[] = [];
    for (const s of this.sparks) {
      s.age += t;
      if (s.split !== undefined && s.age >= s.split) {
        again.push(s);
        continue;
      }
      if (s.age >= s.life) continue;
      s.vx *= slow;
      s.vy = s.vy * slow + GRAVITY * (s.fall ?? 1) * t;
      s.x += s.vx * t;
      s.y += s.vy * t;
      alive.push(s);
    }
    this.sparks = alive;
    for (const s of again) this.ring(s, 12, 70, 0.2, 0.7, s.color);
  }

  /** How bright a spark is now: 1 new, 0 gone, fading faster at the end. */
  static glow(s: Spark): number {
    const left = 1 - s.age / s.life;
    return left <= 0 ? 0 : Math.min(1, left * 1.6);
  }

  private pickColor(): number {
    return this.colors > 0 ? Math.floor(this.random() * this.colors) % this.colors : 0;
  }
}
