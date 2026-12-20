// "Connect another app" (D497): how Claude Desktop, Claude Code, Cursor and others are set up
// to use the IDE over MCP. A snippet per app (core/mcp/connectApps.ts) with a Copy button; the
// address and token of this window's server for the apps that take a local HTTP address.
import { h, on } from "../../core/dom/index";
import type { McpInfo } from "../../core/ipc/system";
import { DisposableStore } from "../../core/lifecycle/index";
import { type AppGuide, appGuides, type ConnectTarget } from "../../core/mcp/connectApps";
import { showDialog } from "../../ui/Dialog";

export interface ConnectDialogDeps {
  target: ConnectTarget;
  /** This window's server. */
  info: McpInfo;
  /** Puts text on the clipboard and says so. */
  copy(text: string, what: string): void;
}

export async function showConnectDialog(deps: ConnectDialogDeps): Promise<void> {
  const store = new DisposableStore();
  const guides = appGuides(deps.target);
  const first = guides[0];
  if (!first) return;
  let shown: AppGuide = first;

  const steps = h("p", { class: "mcp-connect-steps" });
  const code = h("code", null);
  const snippet = h("pre", { class: "mcp-connect-snippet", tabindex: "0" }, code);
  const tabs = guides.map((guide) => {
    const tab = h(
      "button",
      { class: "segment", type: "button", role: "tab", "data-app": guide.id },
      guide.label,
    );
    store.add(on(tab, "click", () => show(guide)));
    return tab;
  });
  const show = (guide: AppGuide) => {
    shown = guide;
    steps.textContent = guide.steps;
    code.textContent = guide.snippet;
    for (const tab of tabs) {
      const selected = tab.dataset.app === guide.id;
      tab.classList.toggle("is-selected", selected);
      tab.setAttribute("aria-selected", String(selected));
    }
  };
  show(first);

  const copySnippet = h("button", { class: "button button-primary", type: "button" }, "Copy");
  store.add(on(copySnippet, "click", () => deps.copy(shown.snippet, `${shown.label} setup`)));

  const address = h("code", null, deps.info.url);
  const copyAddress = h(
    "button",
    { class: "button button-secondary", type: "button" },
    "Copy address",
  );
  const copyToken = h("button", { class: "button button-secondary", type: "button" }, "Copy token");
  store.add(on(copyAddress, "click", () => deps.copy(deps.info.url, "Address")));
  store.add(on(copyToken, "click", () => deps.copy(deps.info.token, "Token")));

  const content = h(
    "div",
    { class: "mcp-connect dialog-form" },
    h("div", { class: "segmented mcp-connect-apps", role: "tablist" }, tabs),
    steps,
    snippet,
    h("div", { class: "mcp-connect-row" }, copySnippet),
    h(
      "p",
      null,
      'The app starts that program, and it finds this IDE by itself: the window you used last, or the one with a folder when you add "--folder" and the folder\'s path to the arguments. With the IDE closed, the app gets a tool that starts it.',
    ),
    h(
      "details",
      { class: "mcp-connect-http" },
      h("summary", null, "An app that takes a local HTTP address instead"),
      h(
        "p",
        null,
        "This window's server: ",
        address,
        ". It wants the token as an Authorization: Bearer header. Both change every time the IDE starts.",
      ),
      h("div", { class: "mcp-connect-row" }, copyAddress, copyToken),
    ),
  );

  try {
    await showDialog<"done">({
      title: "Connect another app",
      message:
        "Other apps on this computer can use the IDE's commands and read its state while its MCP server is on. Reading is allowed; anything that changes files, runs programs or reaches the network asks you first.",
      content,
      actions: [{ label: "Done", value: "done", variant: "secondary" }],
      cancelValue: "done",
      size: "lg",
    });
  } finally {
    store.dispose();
  }
}
