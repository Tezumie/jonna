// A new chat's background effect (D585): something small and seasonal behind the greeting,
// with a button in the title bar that turns it off and on (there only while a new chat is on
// screen somewhere). An effect is an entry in
// CHAT_EFFECTS: an id, a label, an icon for the button, and `start`, which draws on a canvas
// and may answer a click on empty space and follow the pointer. Adding one is adding an entry.
// Which one plays (D587): the calendar's (`core/effects/calendar.ts`: nothing most of the year,
// snow and fireworks in their weeks), or the one the person picked in the button's menu, which
// holds until the calendar next moves on. Off in that menu stays off whatever the calendar
// does. `agent.newChatEffect.enabled` off removes the effect and the button altogether.
//
// Only a chat with nothing in it shows it: the first message ends it. It draws only while
// something moves, stops while the chat is hidden, and launches nothing by itself for people
// who asked their system for less motion (a click still answers).

import { h, on } from "../../core/dom/index";
import { effectToPlay, seasonalEffect } from "../../core/effects/calendar";
import { type Box, Fireworks } from "../../core/effects/fireworks";
import { type Disposable, DisposableStore } from "../../core/lifecycle/index";
import { effect, signal } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import type { IconName } from "../../ui/Icon";
import { type MenuItem, showMenu } from "../../ui/Menu";
import type { WorkbenchServices } from "../../workbench/services";
import { setTitlebarAction } from "../../workbench/titlebarActions";
import { dots, snow } from "./chatEffectScenes";

export const EFFECT_ENABLED = "agent.newChatEffect.enabled";
export const EFFECT_PLAYING = "agent.newChatEffect.playing";
export const EFFECT_CHOICE = "agent.newChatEffect.effect";
/** The calendar's effect when the person picked theirs: the pick holds while it is still that. */
export const EFFECT_PICKED = "agent.newChatEffect.pickedDuring";

/** One running effect on a canvas. */
export interface RunningEffect extends Disposable {
  /** A click on empty space, in the canvas's own pixels (CSS pixels). */
  click?(x: number, y: number): void;
  /** Where the pointer is over the chat, in the canvas's pixels (null: it left). */
  pointer?(at: { x: number; y: number } | null): void;
}

export interface EffectOptions {
  /** The theme's effect colors, resolved. */
  colors: readonly string[];
  /** The theme's text color, for what should be plain (snow). */
  ink: string;
  /** Launch nothing unasked (the system asks for less motion). */
  calm: boolean;
  /** Where the chat's own things are now, in the canvas's pixels: best kept clear. */
  content(): Box | undefined;
}

export interface ChatEffect {
  id: string;
  label: string;
  icon: IconName;
  start(canvas: HTMLCanvasElement, options: EffectOptions): RunningEffect;
}

/** One cell of the fireworks' grid, in CSS pixels. */
const PIXEL = 3;
/** A spark's tail: this many squares, each this many seconds behind the last. */
const TAIL = 4;
const TAIL_STEP = 0.022;
const ROCKET_STEP = 0.012;

/** The tokens an effect may draw with (`tokens.css`). */
const COLOR_TOKENS = ["--effect-1", "--effect-2", "--effect-3", "--effect-4", "--effect-5"];

const fireworks: ChatEffect = {
  id: "fireworks",
  label: "Fireworks",
  icon: "rocket-firework",
  start(canvas, { colors, calm, content }) {
    const model = new Fireworks(colors.length);
    const context = canvas.getContext("2d");
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    let disposed = false;
    const size = () => ({ width: canvas.clientWidth, height: canvas.clientHeight });
    const fit = () => {
      const { width, height } = size();
      const ratio = window.devicePixelRatio || 1;
      const w = Math.round(width * ratio);
      const hgt = Math.round(height * ratio);
      if (canvas.width !== w || canvas.height !== hgt) {
        canvas.width = w;
        canvas.height = hgt;
      }
      context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    // Pixel art: everything is a square on a coarse grid. Each frame is drawn afresh (a
    // canvas faded a little per frame never quite empties, and old paths stayed as a haze):
    // a spark's tail is a few fainter squares back along the way it came.
    const snap = (v: number) => Math.round(v / PIXEL) * PIXEL;
    const dot = (x: number, y: number, cells = 1) =>
      context?.fillRect(snap(x), snap(y), PIXEL * cells, PIXEL * cells);
    const draw = () => {
      if (!context) return;
      const { width, height } = size();
      context.clearRect(0, 0, width, height);
      for (const r of model.rockets) {
        context.fillStyle = colors[r.color] ?? "";
        // Its streak lies back along its path, and shortens as it slows near the top.
        for (let k = 0; k < 5; k++) {
          context.globalAlpha = 0.9 - k * 0.18;
          dot(r.x - r.vx * k * ROCKET_STEP, r.y - r.vy * k * ROCKET_STEP);
        }
      }
      for (const p of model.sparks) {
        const glow = Fireworks.glow(p);
        // Dying sparks twinkle: some frames they aren't there.
        if (glow < 0.45 && Math.random() < 0.35) continue;
        context.fillStyle = colors[p.color] ?? "";
        for (let k = TAIL; k >= 1; k--) {
          context.globalAlpha = glow * (0.5 - k * 0.1);
          dot(p.x - p.vx * k * TAIL_STEP, p.y - p.vy * k * TAIL_STEP);
        }
        context.globalAlpha = glow;
        // New sparks are two cells wide: the burst opens bright, then thins out.
        dot(p.x, p.y, p.age < 0.12 ? 2 : 1);
      }
      context.globalAlpha = 1;
    };
    const tick = (now: number) => {
      frame = 0;
      if (disposed) return;
      model.step((now - last) / 1000);
      last = now;
      fit();
      draw();
      if (!model.idle) frame = requestAnimationFrame(tick);
    };
    const run = () => {
      if (frame || disposed) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };
    // Every couple of seconds, and none while the chat isn't on screen. Now and then two or
    // three go up one after another.
    const volley = new Set<ReturnType<typeof setTimeout>>();
    const launch = () => {
      const { width, height } = size();
      if (disposed || !canvas.offsetParent || document.hidden) return;
      model.launch(width, height, content());
      run();
    };
    const next = () => {
      if (disposed || calm) return;
      timer = setTimeout(
        () => {
          const roll = Math.random();
          const count = roll < 0.55 ? 1 : roll < 0.85 ? 2 : 3;
          launch();
          for (let i = 1; i < count; i++) {
            const later = setTimeout(
              () => {
                volley.delete(later);
                launch();
              },
              i * (180 + Math.random() * 320),
            );
            volley.add(later);
          }
          next();
        },
        1200 + Math.random() * 2300,
      );
    };
    next();
    return {
      click(x, y) {
        model.burst(x, y);
        run();
      },
      dispose() {
        disposed = true;
        clearTimeout(timer);
        for (const t of volley) clearTimeout(t);
        cancelAnimationFrame(frame);
        context?.clearRect(0, 0, canvas.width, canvas.height);
      },
    };
  },
};

/** Every effect the IDE has. Dots is in no season: it plays when picked. */
export const CHAT_EFFECTS: readonly ChatEffect[] = [dots, snow, fireworks];
const EFFECT_IDS = CHAT_EFFECTS.map((e) => e.id);

/** The calendar's effect today; looked at again every hour (registerChatEffects). */
const season = signal<string>(seasonalEffect(new Date()));

/** The effect to play now: the person's pick while it holds, the calendar's otherwise. */
export function chatEffectFor(choice: unknown, pickedDuring: unknown): ChatEffect | null {
  const id = effectToPlay(choice, pickedDuring, season.value, EFFECT_IDS);
  return CHAT_EFFECTS.find((e) => e.id === id) ?? null;
}

export interface BackdropDeps {
  /** A setting's value, read reactively. */
  setting(key: string): unknown;
}

/** The new chats on screen now: the title bar's button is there while there is one. */
const onScreen = new Set<ChatBackdrop>();
const onScreenCount = signal(0);

/** What a click on the chat must not be on to count as empty space. */
const BUSY_PARTS =
  "button, a, input, textarea, select, label, [contenteditable], [role='button'], .agent-composer, .agent-header, .agent-card, .ai-start";

/**
 * The effect's canvas in one chat view, behind all of it (`main` is the view's element);
 * the view says when the chat is fresh.
 */
export class ChatBackdrop implements Disposable {
  private readonly store = new DisposableStore();
  private readonly canvas = h("canvas", { class: "agent-effect", "aria-hidden": "true" });
  /** The chat's column is laid out and in view (its tab is the one shown). */
  private visible = false;
  private running: RunningEffect | null = null;
  private runningId = "";
  private fresh = false;

  constructor(
    private readonly main: HTMLElement,
    private readonly deps: BackdropDeps,
  ) {
    main.prepend(this.canvas);
    const seen = new IntersectionObserver((entries) => {
      this.visible = entries.some((e) => e.isIntersecting);
      this.count();
    });
    seen.observe(main);
    this.store.add({ dispose: () => seen.disconnect() });
    this.store.add(
      on(main, "click", (e) => {
        if (!this.running?.click || !(e.target instanceof Element)) return;
        if (e.target.closest(BUSY_PARTS)) return;
        // Not while text is being selected.
        if (!window.getSelection()?.isCollapsed) return;
        const box = this.canvas.getBoundingClientRect();
        this.running.click(e.clientX - box.left, e.clientY - box.top);
      }),
    );
    this.store.add(
      on(main, "mousemove", (e) => {
        if (!this.running?.pointer) return;
        const box = this.canvas.getBoundingClientRect();
        this.running.pointer({ x: e.clientX - box.left, y: e.clientY - box.top });
      }),
    );
    this.store.add(on(main, "mouseleave", () => this.running?.pointer?.(null)));
    this.store.add(
      effect(() => {
        deps.setting(EFFECT_ENABLED);
        deps.setting(EFFECT_PLAYING);
        deps.setting(EFFECT_CHOICE);
        deps.setting(EFFECT_PICKED);
        season.value;
        this.sync();
        return undefined;
      }),
    );
    this.store.add({ dispose: () => this.stop() });
  }

  /** The chat has nothing in it yet (or no longer). */
  setFresh(fresh: boolean): void {
    if (fresh === this.fresh) return;
    this.fresh = fresh;
    this.count();
    this.sync();
  }

  private count(): void {
    if (this.fresh && this.visible) onScreen.add(this);
    else onScreen.delete(this);
    onScreenCount.value = onScreen.size;
  }

  private sync(): void {
    const { setting } = this.deps;
    const enabled = setting(EFFECT_ENABLED) !== false;
    const playing = setting(EFFECT_PLAYING) !== false;
    const chosen = chatEffectFor(setting(EFFECT_CHOICE), setting(EFFECT_PICKED));
    const shown = enabled && this.fresh && chosen !== null;
    this.canvas.hidden = !(shown && playing);
    if (!chosen || !shown || !playing) {
      this.stop();
      return;
    }
    if (this.running && this.runningId === chosen.id) return;
    this.stop();
    const style = getComputedStyle(this.main);
    const colors = COLOR_TOKENS.map((t) => style.getPropertyValue(t).trim()).filter(Boolean);
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const ink = style.getPropertyValue("--fg-default").trim();
    this.running = chosen.start(this.canvas, {
      colors,
      ink,
      calm,
      content: () => this.content(),
    });
    this.runningId = chosen.id;
  }

  /** The greeting, the cards and the message box together, where the canvas has them. */
  private content(): Box | undefined {
    const frame = this.canvas.getBoundingClientRect();
    let box: Box | undefined;
    for (const part of this.main.querySelectorAll(".agent-empty, .agent-composer")) {
      const r = part.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      box = {
        left: Math.min(box?.left ?? r.left, r.left),
        top: Math.min(box?.top ?? r.top, r.top),
        right: Math.max(box?.right ?? r.right, r.right),
        bottom: Math.max(box?.bottom ?? r.bottom, r.bottom),
      };
    }
    return (
      box && {
        left: box.left - frame.left,
        top: box.top - frame.top,
        right: box.right - frame.left,
        bottom: box.bottom - frame.top,
      }
    );
  }

  private stop(): void {
    this.running?.dispose();
    this.running = null;
    this.runningId = "";
  }

  dispose(): void {
    this.store.dispose();
    this.canvas.remove();
    onScreen.delete(this);
    onScreenCount.value = onScreen.size;
  }
}

export function registerChatEffects(sub: DisposableStore, services: WorkbenchServices): void {
  const { dispatcher, settings, state } = services;
  const playingNow = () =>
    chatEffectFor(settings.peek<string>(EFFECT_CHOICE), settings.peek<string>(EFFECT_PICKED));
  const now = () => ({
    enabled: settings.peek<boolean>(EFFECT_ENABLED) !== false,
    playing: settings.peek<boolean>(EFFECT_PLAYING) !== false,
    effect: playingNow()?.id ?? "none",
    /** What the calendar plays today, and whether the person's own pick is playing instead. */
    seasonal: season.peek(),
    picked: (playingNow()?.id ?? "none") !== season.peek(),
    effects: CHAT_EFFECTS.map((e) => ({ id: e.id, label: e.label })),
  });
  // The calendar moves on at some midnight: an hourly look is soon enough.
  const hourly = setInterval(() => {
    season.value = seasonalEffect(new Date());
  }, 3_600_000);
  sub.add({ dispose: () => clearInterval(hourly) });

  const choose = async (choice: string | undefined, wanted: boolean | undefined) => {
    if (choice !== undefined) {
      if (choice !== "auto" && !EFFECT_IDS.includes(choice))
        throw new Error(`No such effect: ${choice}. There is: auto, ${EFFECT_IDS.join(", ")}.`);
      await settings.update(EFFECT_CHOICE, choice, "user");
      // The pick holds while the calendar stays where it is now.
      await settings.update(EFFECT_PICKED, choice === "auto" ? "" : season.peek(), "user");
    }
    const playing = wanted ?? (choice !== undefined ? true : !now().playing);
    await settings.update(EFFECT_PLAYING, playing, "user");
    return now();
  };
  sub.add(
    dispatcher.register({
      id: "agent.toggleNewChatEffect",
      title: "Toggle the new chat effect",
      category: "Agent",
      description:
        'Turns the background effect of a new, empty chat on or off (default: toggle), and with `effect` chooses which plays: an id from ide://agent/newChatEffect (dots, snow, fireworks), or "auto" for the one of the season (outside the seasons that is none: nothing plays). A chosen effect plays until the season next changes, then the season\'s is back; off stays off. To remove the effect and its title bar button altogether, set agent.newChatEffect.enabled to false.',
      input: s.object({
        on: s.boolean().optional(),
        effect: s.string({ maxLength: 40 }).optional(),
      }),
      effects: ["write"],
      agent: "discoverable",
      run: ({ on: wanted, effect: choice }) => choose(choice, wanted),
    }),
  );
  sub.add(
    dispatcher.register({
      id: "agent.newChatEffectMenu",
      title: "New chat effect…",
      category: "Agent",
      description:
        "Opens the menu of the title bar's effect button: Seasonal (what the calendar plays, which most of the year is nothing), each effect to pick instead (the playing one is checked), and Off at the bottom. Agents use agent.toggleNewChatEffect instead.",
      input: s.object({ x: s.number().optional(), y: s.number().optional() }),
      effects: [],
      agent: "hidden",
      run: ({ x, y }) => {
        const state = now();
        const run = (choice: string | undefined, wanted: boolean) => () => {
          void choose(choice, wanted).catch(() => {});
        };
        const inSeason = CHAT_EFFECTS.find((e) => e.id === state.seasonal);
        // First the calendar's own choice, then each effect as a pick of the person's.
        const items: MenuItem[] = [
          {
            label: inSeason ? `Seasonal (${inSeason.label} now)` : "Seasonal (none now)",
            icon: inSeason?.icon ?? "sparkles",
            checked: state.playing && !state.picked,
            run: run("auto", true),
          },
          ...CHAT_EFFECTS.map((e, i) => ({
            label: e.label,
            icon: e.icon,
            checked: state.playing && state.picked && state.effect === e.id,
            separatorBefore: i === 0,
            run: run(e.id, true),
          })),
        ];
        items.push({
          label: "Off",
          checked: !state.playing,
          separatorBefore: true,
          run: run(undefined, false),
        });
        showMenu({ x: x ?? window.innerWidth - 200, y: y ?? 36 }, items, "New chat effect");
        return { shown: true };
      },
    }),
  );
  // The title bar's button: there while a new chat is on screen and the effect isn't disabled.
  sub.add(
    effect(() => {
      settings.get(EFFECT_ENABLED);
      settings.get(EFFECT_PLAYING);
      settings.get(EFFECT_CHOICE);
      settings.get(EFFECT_PICKED);
      season.value;
      const { enabled, playing } = now();
      const chosen = playingNow();
      setTitlebarAction(
        "agent.newChatEffect",
        enabled && onScreenCount.value > 0
          ? {
              id: "agent.newChatEffect",
              icon: chosen?.icon ?? "sparkles",
              label: !playing
                ? "New chat effect: off"
                : chosen
                  ? `New chat effect: ${chosen.label}`
                  : "New chat effect: none this season",

              command: "agent.newChatEffectMenu",
              menu: true,
              on: playing && chosen !== null,
            }
          : null,
      );
      return undefined;
    }),
  );
  sub.add({ dispose: () => setTitlebarAction("agent.newChatEffect", null) });
  sub.add(
    state.register("ide://agent/newChatEffect", {
      description:
        "The background effect of a new, empty chat: whether it is enabled at all, whether it is playing, which effect plays, which one the calendar has for today (`seasonal`) and whether the person's own pick is playing instead, and the effects there are. agent.toggleNewChatEffect changes it.",
      get: () => {
        settings.get(EFFECT_ENABLED);
        settings.get(EFFECT_PLAYING);
        settings.get(EFFECT_CHOICE);
        settings.get(EFFECT_PICKED);
        season.value;
        return now();
      },
    }),
  );
}
