// The "AI models" page (D164): a dock tab around the setup panel. Kept as its own page (not a
// settings form) so routing, sub-agents and custom agents can join it later as more sections.
import type { Json } from "../../../core/dock/index";
import { h } from "../../../core/dom/index";
import { DisposableStore } from "../../../core/lifecycle/index";
import { effect } from "../../../core/reactive/index";
import type { DockView, DockViewDescriptor } from "../../../workbench/dock/views";
import { mainAgent } from "../mainAgent";
import { modelRolesSection } from "../modelRoles";
import { type SetupDeps, SetupPanel } from "./setup";

export function setupPageDescriptor(deps: SetupDeps): DockViewDescriptor {
  return {
    type: "agent.setup",
    title: () => "Model providers",
    icon: () => "agent",
    singleton: true,
    defaultPlacement: "main",
    editorLike: true,
    create: () => new SetupPage(deps),
  };
}

class SetupPage implements DockView {
  readonly element: HTMLElement;
  private readonly panel: SetupPanel;
  private readonly store = new DisposableStore();
  private readonly drawn = this.store.add(new DisposableStore());

  constructor(deps: SetupDeps) {
    // Which model does what: after what's connected, or last while nothing is (D516, D518).
    const roles = h("div", { class: "ai-setup-part" });
    this.panel = new SetupPanel({ ...deps, middle: roles });
    this.element = h("div", { class: "ai-page", tabindex: "-1" }, this.panel.element);
    this.store.add(
      effect(() => {
        deps.services.settings.version.value;
        deps.providers.models.value;
        mainAgent.value;
        this.drawn.clear();
        roles.replaceChildren(modelRolesSection(this.drawn, deps.services, deps.providers));
        return undefined;
      }),
    );
  }

  serialize(): Json {
    return null;
  }

  dispose(): void {
    this.store.dispose();
    this.panel.dispose();
  }
}
