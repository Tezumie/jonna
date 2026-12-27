// Two of a new chat's effects (D587), both a field of pixel specks (`core/effects/flurry.ts`):
// snow, which falls, hops a cell now and then and flutters around the pointer, and drift, the
// quiet one for most of the year. They never finish, so they draw only while the chat shows,
// and for people who asked their system for less motion they hold still until a click.
import { DRIFT, Flurry, type FlurrySettings, SNOW } from "../../core/effects/flurry";
import type { IconName } from "../../ui/Icon";
import type { ChatEffect, RunningEffect } from "./chatEffects";

/** One cell of the grid, in CSS pixels (the fireworks' too). */
const PIXEL = 3;
/** How long a click keeps things moving for someone who asked for less motion. */
const CALM_AWAKE_MS = 2500;

function flurryEffect(
  id: string,
  label: string,
  icon: IconName,
  settings: FlurrySettings,
): ChatEffect {
  return {
    id,
    label,
    icon,
    start(canvas, { colors, ink, calm }): RunningEffect {
      const model = new Flurry(settings, colors.length);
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
        for (const m of model.motes) {
          context.fillStyle = m.color >= 0 ? (colors[m.color] ?? ink) : ink;
          context.globalAlpha = Flurry.glow(m, settings.twinkle);
          context.fillRect(
            Math.round(m.x / PIXEL) * PIXEL,
            Math.round(m.y / PIXEL) * PIXEL,
            PIXEL * m.size,
            PIXEL * m.size,
          );
        }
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
        model.point(pointer, dt);
        model.step(dt, canvas.clientWidth, canvas.clientHeight);
        draw();
        if (calm && now > awakeUntil) return;
        frame = requestAnimationFrame(tick);
      };
      function run(): void {
        if (frame || disposed) return;
        clearTimeout(wait);
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
      // Less motion: one still picture (a few steps in, so it isn't an empty sky).
      if (calm) {
        for (let i = 0; i < 40; i++) model.step(0.05, canvas.clientWidth, canvas.clientHeight);
        draw();
      } else run();
      return {
        click(x, y) {
          model.puff(x, y);
          awakeUntil = performance.now() + CALM_AWAKE_MS;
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

export const snow = flurryEffect("snow", "Snow", "snowflake", SNOW);
export const drift = flurryEffect("drift", "Drift", "orbit", DRIFT);
