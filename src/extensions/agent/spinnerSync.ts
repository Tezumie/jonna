// Spinners in step: every spinner of the agent's views turns from the same moment, so two side
// by side point the same way however far apart they were drawn. A CSS animation starts when its
// element is drawn, and a list that redraws one row (the details card's plan) left that row's
// spinner at another angle than its neighbours'.
import { on } from "../../core/dom/index";
import type { DisposableStore } from "../../core/lifecycle/index";

const SPIN = "agent-spin";

export function registerSpinnerSync(sub: DisposableStore): void {
  if (typeof document === "undefined") return;
  sub.add(
    on(document, "animationstart", (e) => {
      if (e.animationName !== SPIN || !(e.target instanceof Element)) return;
      for (const animation of e.target.getAnimations()) {
        // The page's own clock at zero: the same start for all of them.
        if ((animation as CSSAnimation).animationName === SPIN) animation.startTime = 0;
      }
    }),
  );
}
