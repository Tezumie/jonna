// What a turn of the wheel means over a picture or a drawing (D520, DOM-free, tested): a mouse
// wheel zooms around the pointer, as photo viewers and maps do; a touchpad's two-finger scroll
// moves the picture and its pinch zooms. The two arrive as the same event, so they are told
// apart by shape: a pinch comes with Ctrl held, a touchpad scroll in small pixel steps or with a
// sideways part, a mouse wheel in whole notches.

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  /** 0: pixels, 1: lines, 2: pages. */
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

export type WheelIntent =
  | { kind: "zoom"; factor: number }
  | { kind: "pan"; dx: number; dy: number };

/** One wheel notch (about 100 px on Windows) zooms by this much. */
const NOTCH = 1.2;
/** Pixel steps smaller than this are a touchpad's, not a wheel's notch. */
const TOUCHPAD_STEP = 40;

export function wheelIntent(e: WheelLike): WheelIntent {
  const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? 400 : 1;
  const dx = e.deltaX * unit;
  const dy = e.deltaY * unit;
  // Pinch (and Ctrl+wheel): finer steps, since a pinch sends many small ones.
  if (e.ctrlKey || e.metaKey) return { kind: "zoom", factor: Math.exp(-dy / 100) };
  // Shift turns the wheel sideways.
  if (e.shiftKey) return { kind: "pan", dx: dx || dy, dy: 0 };
  const touchpad = e.deltaMode === 0 && (dx !== 0 || Math.abs(dy) < TOUCHPAD_STEP);
  if (touchpad) return { kind: "pan", dx, dy };
  // A notch each way undoes the other; a fast spin (several notches in one event) zooms more.
  return { kind: "zoom", factor: NOTCH ** (-dy / 100) };
}
