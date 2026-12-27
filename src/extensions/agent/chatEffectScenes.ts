// Two of a new chat's effects (D587). Snow: small dim specks that fall, hop a pixel now and
// then and flutter around the pointer (`core/effects/flurry.ts`). Dots, for most of the year:
// a still grid, barely there, with a slow wave of light, a lift near the pointer and a ring
// from a click (`core/effects/dots.ts`). Neither finishes, so they draw only while the chat
// shows, and for people who asked their system for less motion they hold still until a click.
import { DOT_GAP, Dots } from "../../core/effects/dots";
import { Flurry, SNOW } from "../../core/effects/flurry";
import type { IconName } from "../../ui/Icon";
import type { ChatEffect, RunningEffect } from "./chatEffects";

/** How long a click keeps things moving for someone who asked for less motion. */
const CALM_AWAKE_MS = 2500;
/** The dots change slowly: this many frames a second is plenty unless a ring is passing. */
const DOTS_FPS = 15;
/** A dot's side, in CSS pixels. */
const DOT = 2;

interface Scene {
  /** Moves the scene on by `dt` seconds in an area this large. */
  step(dt: number, width: number, height: number): void;
  draw(context: CanvasRenderingContext2D, width: number, height: number): void;
  click(x: number, y: number): void;
  point(at: { x: number; y: number } | null, dt: number): void;
  /** Milliseconds to leave between frames now (0: every frame). */
  pause(): number;
}

/** The loop both effects share: fit the canvas, step, draw, and rest while out of sight. */
function sceneEffect(
  id: string,
  label: string,
  icon: IconName,
  make: (colors: readonly string[], ink: string) => Scene,
): ChatEffect {
  return {
    id,
    label,
    icon,
    start(canvas, { colors, ink, calm }): RunningEffect {
      const scene = make(colors, ink);
      const context = canvas.getContext("2d");
      let frame = 0;
      let wait: ReturnType<typeof setTimeout> | undefined;
      let last = 0;
      let disposed = false;
      let awakeUntil = 0;
      let pointer: { x: number; y: number } | null = null;
      const draw = () => {
        if (!context) return;
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        const ratio = window.devicePixelRatio || 1;
        const w = Math.round(width * ratio);
        const hgt = Math.round(height * ratio);
        if (canvas.width !== w || canvas.height !== hgt) {
          canvas.width = w;
          canvas.height = hgt;
        }
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.clearRect(0, 0, width, height);
        scene.draw(context, width, height);
        context.globalAlpha = 1;
      };
      const tick = (now: number) => {
        frame = 0;
        if (disposed) return;
        // Not on screen: look again in a while instead of drawing.
        if (!canvas.offsetParent || document.hidden) {
          wait = setTimeout(run, 600);
          return;
        }
        const dt = (now - last) / 1000;
        last = now;
        scene.point(pointer, dt);
        scene.step(dt, canvas.clientWidth, canvas.clientHeight);
        draw();
        if (calm && now > awakeUntil) return;
        const pause = scene.pause();
        if (pause > 0) wait = setTimeout(next, pause);
        else next();
      };
      function next(): void {
        if (frame || disposed) return;
        frame = requestAnimationFrame(tick);
      }
      function run(): void {
        if (frame || disposed) return;
        clearTimeout(wait);
        last = performance.now();
        next();
      }
      // Less motion: one still picture (a few steps in, so it isn't an empty sky).
      if (calm) {
        for (let i = 0; i < 40; i++) scene.step(0.05, canvas.clientWidth, canvas.clientHeight);
        draw();
      } else run();
      return {
        click(x, y) {
          scene.click(x, y);
          awakeUntil = performance.now() + CALM_AWAKE_MS;
          clearTimeout(wait);
          run();
        },
        pointer(at) {
          pointer = at;
        },
        dispose() {
          disposed = true;
          clearTimeout(wait);
          cancelAnimationFrame(frame);
          context?.clearRect(0, 0, canvas.width, canvas.height);
        },
      };
    },
  };
}

export const snow = sceneEffect("snow", "Snow", "snowflake", (_colors, ink) => {
  const model = new Flurry(SNOW, 0);
  return {
    step: (dt, width, height) => model.step(dt, width, height),
    draw(context) {
      context.fillStyle = ink;
      for (const m of model.motes) {
        context.globalAlpha = Flurry.glow(m, SNOW.twinkle);
        context.fillRect(Math.round(m.x), Math.round(m.y), m.size, m.size);
      }
    },
    click: (x, y) => model.puff(x, y),
    point: (at, dt) => model.point(at, dt),
    pause: () => 0,
  };
});

export const dots = sceneEffect("dots", "Dots", "grip", (_colors, ink) => {
  const model = new Dots();
  return {
    step: (dt) => model.step(dt),
    draw(context, width, height) {
      context.fillStyle = ink;
      // The grid is centered, so it reads the same at any width.
      const left = ((width % DOT_GAP) + DOT_GAP) / 2;
      const top = ((height % DOT_GAP) + DOT_GAP) / 2;
      for (let y = top; y < height; y += DOT_GAP) {
        for (let x = left; x < width; x += DOT_GAP) {
          context.globalAlpha = model.glow(x, y);
          context.fillRect(Math.round(x), Math.round(y), DOT, DOT);
        }
      }
    },
    click: (x, y) => model.ripple(x, y),
    point(at) {
      model.pointer = at;
    },
    // A passing ring, or the pointer over the chat, is drawn every frame.
    pause: () => (model.lively || model.pointer ? 0 : 1000 / DOTS_FPS),
  };
});
