// "Which model does what" (D516), under the providers on Customize's Models page: every model
// choice as rows of one table. The chat's model, the backup at a usage limit, then each AI
// feature outside the chat with its switch (D172) and its model. These were on the Agents page,
// in the status bar's menu and in Settings; the commands are the same ones (agent.chooseModel,
// settings.set).
import { h, on } from "../../core/dom/index";
import type { DisposableStore } from "../../core/lifecycle/index";
import { type IconName, icon } from "../../ui/Icon";
import { setTooltip } from "../../ui/Tooltip";
import type { WorkbenchServices } from "../../workbench/services";
import { FEATURE_MODEL_SETTING } from "./languageModel";
import { mainAgent } from "./mainAgent";
import { AI_FEATURES, chooseModelAt, modelChipLabel } from "./modelChooser";
import type { ProviderRegistry } from "./providers";
import { runCommand, toggle } from "./view/pageKit";

/** The section, drawn fresh by its page (which redraws on settings and model changes). */
export function modelRolesSection(
  st: DisposableStore,
  services: WorkbenchServices,
  providers: ProviderRegistry,
): HTMLElement {
  const settings = services.settings;
  const chip = (target: string, model: string | null, inherit: string) => {
    const el = h(
      "button",
      {
        class: { "ac-model": true, "is-inherit": !model },
        type: "button",
        "data-for": target,
        "data-key": `model:${target}`,
      },
      icon("box"),
      h("span", { class: "ac-model-name" }, model ? modelChipLabel(services, model) : inherit),
      icon("chevron-down"),
    );
    setTooltip(el, model ? `${model}, click to change` : "Click to pick a model");
    st.add(on(el, "click", () => chooseModelAt(el, services, null, target)));
    return el;
  };
  const row = (
    id: string,
    glyph: IconName,
    name: string,
    detail: string,
    off: boolean,
    ...end: (HTMLElement | null)[]
  ) =>
    h(
      "div",
      { class: { "ag-row": true, "ac-node": true, "is-off": off }, "data-node": id },
      h("span", { class: "ag-row-icon" }, icon(glyph)),
      h(
        "div",
        { class: "ag-row-main" },
        h("span", { class: "ag-row-name" }, name),
        h("span", { class: "ag-row-detail" }, detail),
      ),
      ...end,
    );
  const chat = settings.peek<string>("agent.model") || providers.defaultModel()?.key || null;
  const backup = settings.peek<string>("agent.fallbackModel") || "";
  const backupButton = h(
    "button",
    { class: { "ac-model": true, "is-inherit": !backup }, type: "button", "data-for": "backup" },
    icon("box"),
    h("span", { class: "ac-model-name" }, backup || "None"),
  );
  setTooltip(backupButton, "Opens the setting: provider/model, or empty to stop at the limit");
  st.add(
    on(
      backupButton,
      "click",
      () =>
        void runCommand(services, "settings.open", { query: "@id:agent.fallbackModel" }).catch(
          () => {},
        ),
    ),
  );
  return h(
    "section",
    { class: "ag-section model-roles", "data-group": "roles" },
    h("h2", { class: "ag-section-title" }, "Which model does what"),
    h(
      "div",
      { class: "ag-rows" },
      row(
        "role:chat",
        "message-square",
        "Chat",
        `What new chats with ${mainAgent.peek().label} start on`,
        false,
        chip("main", chat, "No model yet"),
      ),
      row(
        "role:backup",
        "refresh-cw",
        "Backup",
        "Takes over when the chat's model hits a usage limit",
        false,
        backupButton,
      ),
      ...AI_FEATURES.map((f) => {
        const isOn = settings.peek<boolean>(f.setting) ?? f.on;
        const model = settings.peek<string>(FEATURE_MODEL_SETTING[f.id]) || null;
        const pick = chip(`feature:${f.id}`, model, "Same as the chat");
        pick.toggleAttribute("disabled", !isOn);
        const sw = toggle(st, f.label, isOn, (v) =>
          runCommand(services, "settings.set", { key: f.setting, value: v }),
        );
        sw.dataset.key = `on:feature:${f.id}`;
        return row(`feature:${f.id}`, f.icon, f.label, f.detail, !isOn, pick, sw);
      }),
    ),
  );
}
