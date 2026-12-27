// A field of small drifting specks, as numbers (D587): snow that falls and flutters around
// the pointer, or a few quiet motes that float. No DOM and no clock: the caller steps it and
// draws what it holds. Two of a new chat's effects are this with different settings
// (`extensions/agent/chatEffectScenes.ts`).

export interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** The speed it settles back to when nothing pushes it. */
  baseX: number;
  baseY: number;
  /** Cells wide (1 or 2): nearer ones are larger and faster. */
  size: number;
  /** 0 to 1: how strongly it is drawn now. */
  glow: number;
  /** Where it is in its twinkle, and how fast that runs. */
  phase: number;
  pace: number;
  /** Seconds until it next hops sideways a cell or two (the pixel "glitch"). */
  hop: number;
  /** Which of the caller's colors, or -1 for the plain ink. */
  color: number;
}

export interface FlurrySettings {
  /** Motes per 10,000 square pixels, and the most there may be. */
  density: number;
  max: number;
  /** Fall speed, pixels a second (nearest motes fall at the top of it). Negative rises. */
  fall: readonly [number, number];
  /** How far a mote's own sideways speed may be from still, pixels a second. */
  wander: number;
  /** The wind's strength, pixels a second: it swells and turns slowly. */
  gust: number;
  /** 0 to 1: how much a mote's glow comes and goes. */
  twinkle: number;
  /** About how many seconds between a mote's sideways hops; 0: none. */
  hop: number;
  /** How far the pointer reaches, and how hard it stirs. */
  reach: number;
  stir: number;
  /** The share of motes drawn in one of the caller's colors instead of ink. */
  tinted: number;
}

export const SNOW: FlurrySettings = {
  density: 1.1,
  max: 170,
  fall: [16, 58],
  wander: 9,
  gust: 16,
  twinkle: 0.25,
  hop: 2.4,
  reach: 150,
  stir: 95,
  tinted: 0,
};

export const DRIFT: FlurrySettings = {
  density: 0.32,
  max: 60,
  fall: [-7, -2],
  wander: 5,
  gust: 3,
  twinkle: 0.85,
  hop: 0,
  reach: 130,
  stir: 30,
  tinted: 0.2,
};

const between = (min: number, max: number): number => min + Math.random() * (max - min);

export class Flurry {
  motes: Mote[] = [];
  private time = Math.random() * 100;
  private pointer: { x: number; y: number; vx: number; vy: number } | null = null;

  constructor(
    private readonly settings: FlurrySettings,
    private readonly colors: number,
  ) {}

  private mote(width: number, height: number, anywhere: boolean): Mote {
    const s = this.settings;
    const near = Math.random();
    const fall = s.fall[0] + (s.fall[1] - s.fall[0]) * near;
    const rising = fall < 0;
    return {
      x: Math.random() * width,
      y: anywhere ? Math.random() * height : rising ? height + 4 : -4,
      vx: 0,
      vy: fall,
      baseX: between(-s.wander, s.wander),
      baseY: fall,
      size: near > 0.72 ? 2 : 1,
      glow: 0.35 + near * 0.55,
      phase: Math.random() * Math.PI * 2,
      pace: between(0.5, 1.8),
      hop: s.hop ? between(0.2, s.hop * 2) : Number.POSITIVE_INFINITY,
      color:
        Math.random() < s.tinted && this.colors > 0 ? Math.floor(Math.random() * this.colors) : -1,
    };
  }

  /** Where the pointer is now (null: gone). Its speed pushes the motes it passes. */
  point(at: { x: number; y: number } | null, dt: number): void {
    if (!at) {
      this.pointer = null;
      return;
    }
    const was = this.pointer;
    const span = Math.max(dt, 1 / 120);
    this.pointer = {
      x: at.x,
      y: at.y,
      vx: was ? (at.x - was.x) / span : 0,
      vy: was ? (at.y - was.y) / span : 0,
    };
  }

  /** A puff from a point: the motes near it are thrown outward. */
  puff(x: number, y: number): void {
    for (const m of this.motes) {
      const dx = m.x - x;
      const dy = m.y - y;
      const d = Math.hypot(dx, dy) || 1;
      if (d > 220) continue;
      const push = (1 - d / 220) * 260;
      m.vx += (dx / d) * push;
      m.vy += (dy / d) * push;
    }
  }

  step(dt: number, width: number, height: number): void {
    const s = this.settings;
    if (width <= 0 || height <= 0) return;
    const step = Math.min(dt, 0.05);
    this.time += step;
    const wanted = Math.min(s.max, Math.round(((width * height) / 10000) * s.density));
    while (this.motes.length < wanted) this.motes.push(this.mote(width, height, true));
    if (this.motes.length > wanted) this.motes.length = wanted;
    const t = this.time;
    const wind = (Math.sin(t * 0.23) + Math.sin(t * 0.71 + 1.3) * 0.5) * s.gust;
    const p = this.pointer;
    // The pointer's own speed fades when it rests: it stirs, it doesn't hold.
    if (p) {
      p.vx *= Math.max(0, 1 - step * 6);
      p.vy *= Math.max(0, 1 - step * 6);
    }
    const ease = Math.min(1, step * 1.8);
    for (let i = 0; i < this.motes.length; i++) {
      const m = this.motes[i];
      if (!m) continue;
      let targetX =
        m.baseX + wind * (0.5 + m.size * 0.25) + Math.sin(t * m.pace + m.phase) * s.wander;
      let targetY = m.baseY;
      if (p) {
        const dx = m.x - p.x;
        const dy = m.y - p.y;
        const d = Math.hypot(dx, dy) || 1;
        if (d < s.reach) {
          const f = (1 - d / s.reach) ** 2;
          // Around the pointer the air turns (each mote its own way) and gives way a little,
          // and a moving pointer drags what it passes.
          const turn = m.phase > Math.PI ? 1 : -1;
          targetX += ((-dy / d) * turn * s.stir + (dx / d) * s.stir * 0.45) * f + p.vx * f * 0.35;
          targetY += ((dx / d) * turn * s.stir + (dy / d) * s.stir * 0.45) * f + p.vy * f * 0.35;
        }
      }
      m.vx += (targetX - m.vx) * ease;
      m.vy += (targetY - m.vy) * ease;
      m.x += m.vx * step;
      m.y += m.vy * step;
      m.hop -= step;
      if (m.hop <= 0) {
        m.x += (Math.random() < 0.5 ? -1 : 1) * between(3, 7);
        m.hop = between(s.hop * 0.4, s.hop * 1.8);
      }
      m.phase += step * m.pace * 0.6;
      if (m.x < -6) m.x += width + 12;
      else if (m.x > width + 6) m.x -= width + 12;
      if (m.y > height + 6 || m.y < -6) {
        const fresh = this.mote(width, height, false);
        this.motes[i] = fresh;
      }
    }
  }

  /** How strongly to draw a mote now, 0 to 1. */
  static glow(m: Mote, twinkle: number): number {
    return m.glow * (1 - twinkle + twinkle * (0.5 + 0.5 * Math.sin(m.phase * 3)));
  }
}
