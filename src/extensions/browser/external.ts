// The user's own Chrome, Edge or Brave as a target of the browser commands (D341): connected over
// the DevTools protocol (one the IDE started with a profile of its own, one the user started with
// a debugging port, or the one they have open with remote debugging allowed, D493), it is the
// "external" tab of browser.list. The connection is the browser's own socket; the tab worked in
// is a session of it, so tabs are listed, switched, opened and closed (D493). The same bridge as the tabs' is
// installed in its page (reporting through a protocol binding, called through Runtime.evaluate),
// so a `Page` drives it as it drives a tab: snapshot, find, text, clicks, typing, keys, uploads,
// console. Screenshots are Page.captureScreenshot. One tab is worked in at a time. The protocol half is core/browser/cdp.ts.
// D346: its input is a person's (Input.dispatchMouseEvent / dispatchKeyEvent / insertText, and
// drag interception for HTML drag and drop; trustedInput.ts). D347: its DevTools data (requests,
// DOM, styles, storage, highlight, emulation, the browser's own console lines) comes over the
// protocol too (externalDevtools.ts).
import {
  activePortSocket,
  bindingMessage,
  bindingName,
  bridgeCall,
  bridgeInstall,
  browserLabel,
  CdpClient,
  DEFAULT_DEBUG_PORT,
  EXTERNAL_BROWSERS,
  EXTERNAL_TAB,
  type ExternalBrowserKind,
  externalPages,
  externalUrl,
  launchArgs,
  parsePort,
  pickExternalPage,
  pngSize,
  targetsOf,
  versionSocket,
} from "../../core/browser/cdp";
import { modifierBits, type Point } from "../../core/browser/trustedInput";
import { browserIpc } from "../../core/ipc/browser";
import { debugSocketIpc } from "../../core/ipc/process";
import type { Disposable } from "../../core/lifecycle/index";
import { signal } from "../../core/reactive/index";
import { s } from "../../core/schema/index";
import type { Shot } from "../../workbench/screenshot";
import type { TaskExecution, WorkbenchServices } from "../../workbench/services";
import { ExternalDevtools } from "./externalDevtools";
import { Page } from "./page";
import type { InputSink } from "./trustedInput";

export { EXTERNAL_TAB };

/** What the page commands need of a target: a browser tab, or the user's own browser. */
export interface PageTarget {
  readonly page: Page;
  capture(): Promise<Shot>;
  /** Trusted input (D346), or why the page takes synthesized input only. */
  inputSink?(): InputSink | string;
  /** The DevTools protocol's data commands (D347): the user's own browser only. */
  readonly cdp?: ExternalDevtools | null;
}

let socketIds = 0;

export class ExternalBrowser implements PageTarget, Disposable {
  /** Connected to a page (state for ide://browser and the agent's tools). */
  readonly connected = signal(false);
  /** The browser commands act on it when no tab is given (browser.selectTab "external"). */
  readonly selected = signal(false);
  private client: CdpClient | null = null;
  private socket: string | null = null;
  private current: Page | null = null;
  /** The browser's own session for the tab worked in (flat sessions over one socket). */
  private session: string | null = null;
  /** That tab's target id. */
  private target = "";
  private binding = "";
  /** The debugging port it was reached on; 0 when found through its port file. */
  private port = 0;
  private browserName = "";
  /** Started by the IDE with the IDE's own profile (not the user's everyday browser). */
  private own = false;
  private launched: TaskExecution | null = null;
  private mainFrame = "";
  private devtools: ExternalDevtools | null = null;
  /** Calls waiting for a protocol event (drag interception). */
  private readonly waiters = new Set<{ method: string; done: (params: unknown) => void }>();

  constructor(private readonly services: WorkbenchServices) {}

  get page(): Page {
    if (!this.current)
      throw new Error(
        "The external browser isn't connected (browser.launchExternal or browser.connectExternal).",
      );
    return this.current;
  }

  /** Whether `tab` (or no tab while it's selected) means this browser. */
  handles(tab?: string): boolean {
    return tab === EXTERNAL_TAB || (!tab && this.selected.peek() && this.connected.peek());
  }

  select(): { tab: string; url: string; title: string } {
    const page = this.page;
    this.selected.value = true;
    this.updateContext();
    return { tab: EXTERNAL_TAB, url: page.url.peek(), title: page.title.peek() };
  }

  deselect(): void {
    if (!this.selected.peek()) return;
    this.selected.value = false;
    this.updateContext();
  }

  /** How browser.list shows it. */
  summary(): {
    tab: string;
    url: string;
    title: string;
    shownIn: string;
    connected: boolean;
    errors: number;
    warnings: number;
  } | null {
    const page = this.current;
    if (!page || !this.connected.peek()) return null;
    return {
      tab: EXTERNAL_TAB,
      url: page.url.peek(),
      title: page.title.peek(),
      shownIn: this.own
        ? `${this.browserName || "a browser"} with the IDE's own profile`
        : `your ${this.browserName || "browser"}${this.port ? ` (port ${this.port})` : ""}`,
      connected: page.connected.peek(),
      errors: page.console.peek().filter((e) => e.level === "error").length,
      warnings: page.console.peek().filter((e) => e.level === "warn").length,
    };
  }

  /**
   * Starts the installed Chrome, Edge or Brave with a profile of the IDE's own (D493: one per
   * browser, in the app's folder, so sites stay signed in across projects; the user's everyday
   * profile can't take a port from the command line), then connects to it. One already running
   * with that profile is connected to instead.
   */
  async launch(kind: ExternalBrowserKind, port: number | undefined, url?: string) {
    const name = browserLabel(kind);
    const address = url ? externalUrl(url) : undefined;
    const open = async () => {
      const socket = activePortSocket(
        await debugSocketIpc.activePort(kind, true).catch(() => null),
      );
      if (!socket) return null;
      return this.connectSocket(socket, { name, address, port: 0, own: true }).catch(() => null);
    };
    const running = await open();
    if (running) return running;
    const exe = await debugSocketIpc.findBrowser(kind).catch(() => null);
    if (!exe) throw new Error(`${name} wasn't found on this computer.`);
    const profile = await debugSocketIpc.ownProfile(kind);
    this.disconnect();
    const root = this.services.workspace.root.peek();
    this.launched = await this.services.taskTerminals.run({
      label: `${name} for the agent`,
      // Port 0: the browser picks a free one and writes it into its profile folder.
      spec: { kind: "process", command: exe, args: launchArgs(port ?? 0, profile, address) },
      cwd: root ?? undefined,
      presentation: {
        reveal: "never",
        focus: false,
        panel: "dedicated",
        clear: false,
        close: false,
      },
    });
    let ended = false;
    void this.launched.exited.then(() => {
      ended = true;
    });
    const deadline = Date.now() + 20_000;
    for (;;) {
      const r = await open();
      if (r) return r;
      if (ended) throw new Error(`${name} closed before it opened its debugging port.`);
      if (Date.now() > deadline) throw new Error(`${name} didn't open its debugging port.`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  /** Connects to a browser started with `--remote-debugging-port` (its page at `url`, else its first). */
  async connect(port: number = DEFAULT_DEBUG_PORT, url?: string) {
    let version: ReturnType<typeof versionSocket>;
    try {
      version = versionSocket(await debugSocketIpc.get(`http://127.0.0.1:${port}/json/version`));
    } catch (err) {
      throw new Error(
        `Nothing answers on port ${port}: start Chrome, Edge or Brave with --remote-debugging-port=${port} (browser.launchExternal starts one), or connect to the one already open with browser.connectExternal { running: "chrome" }. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!version) throw new Error(`What answers on port ${port} isn't a browser's debugging port.`);
    const name = /edg/i.test(version.browser)
      ? "Edge"
      : /chrome/i.test(version.browser)
        ? "Chrome"
        : "browser";
    return this.connectSocket(version.socket, { name, address: url, port, own: false });
  }

  /**
   * Connects to the browser the user has open, with their own profile and sign-ins (D493): it
   * must have remote debugging turned on (its chrome://inspect/#remote-debugging page), and it
   * asks the user to allow each connection.
   */
  async connectRunning(kind: ExternalBrowserKind, url?: string) {
    const name = browserLabel(kind);
    const scheme = kind === "edge" ? "edge" : kind === "brave" ? "brave" : "chrome";
    const how = `In ${name}, open ${scheme}://inspect/#remote-debugging and turn on "Allow remote debugging for this browser instance" (the user does this; it can't be done for them)`;
    const socket = activePortSocket(await debugSocketIpc.activePort(kind).catch(() => null));
    if (!socket)
      throw new Error(
        `${name}'s remote debugging is off, or ${name} isn't running. ${how}. Or use browser.launchExternal: a ${name} window with a profile of the IDE's own, no switch needed.`,
      );
    try {
      return await this.connectSocket(socket, { name, address: url, port: 0, own: false });
    } catch (err) {
      // Its port file is left behind when the browser restarts: nothing listens any more.
      if (/refused|didn't answer/i.test(err instanceof Error ? err.message : String(err)))
        throw new Error(
          `${name}'s remote debugging isn't on right now (it goes off when ${name} restarts). ${how}. Or use browser.launchExternal: a ${name} window with a profile of the IDE's own, no switch needed.`,
        );
      throw new Error(
        `${name} didn't let the IDE connect: it asks the user to allow the connection (press Allow in ${name}, then run this again). If nothing asked: ${how}. ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Opens the browser's own socket and attaches to a page of it. */
  private async connectSocket(
    url: string,
    opts: { name: string; address: string | undefined; port: number; own: boolean },
  ) {
    this.disconnect();
    const socket = `external-browser-${++socketIds}`;
    const client = new CdpClient(
      (text) => void debugSocketIpc.send(socket, text).catch(() => {}),
      (method, params, session) => this.event(client, method, params, session),
    );
    this.client = client;
    this.socket = socket;
    this.port = opts.port;
    this.browserName = opts.name;
    this.own = opts.own;
    try {
      await debugSocketIpc.connect(socket, url, (e) => {
        if (e.kind === "message") client.handle(e.body);
        else if (this.socket === socket)
          this.disconnect(`The browser closed the connection (${e.reason}).`);
      });
      // Tabs closing are heard of (the one worked in may be among them).
      await client.request("Target.setDiscoverTargets", { discover: true });
      const targets = targetsOf(await client.request("Target.getTargets"));
      let target = pickExternalPage(targets, opts.address)?.id;
      if (!target) {
        const made = await client.request<{ targetId?: string }>("Target.createTarget", {
          url: "about:blank",
        });
        target = made.targetId;
      }
      if (!target) throw new Error("The browser has no page to work in.");
      if (this.client !== client) throw new Error("The connection was replaced while it started.");
      await this.attach(target, opts.address);
    } catch (err) {
      // Only this connection's: a newer connect (or a disconnect) may have replaced it meanwhile.
      if (this.client === client) this.disconnect();
      throw err;
    }
    const page = this.page;
    return {
      tab: EXTERNAL_TAB,
      browser: opts.name,
      ...(opts.port && { port: opts.port }),
      url: page.url.peek(),
      title: page.title.peek(),
    };
  }

  /**
   * Works in the browser's tab `target` from here on: the bridge is installed in it (and in each
   * document it loads), over a session of the browser's socket. `address`: opened when the tab
   * isn't there already.
   */
  private async attach(target: string, address?: string): Promise<void> {
    const client = this.client;
    if (!client) throw new Error("The external browser isn't connected.");
    this.dropPage("The agent moved to another tab of the browser.");
    const attached = await client.request<{ sessionId?: string }>("Target.attachToTarget", {
      targetId: target,
      flatten: true,
    });
    const session = attached.sessionId;
    if (!session) throw new Error("The browser didn't open that tab to the IDE.");
    if (this.client !== client) throw new Error("The connection was replaced while it started.");
    const request = <T>(method: string, params: Record<string, unknown> = {}) =>
      client.request<T>(method, params, session);
    const binding = bindingName();
    const page = new Page(EXTERNAL_TAB, "window", (message) => {
      void request("Runtime.evaluate", { expression: bridgeCall(message) }).catch(() => {});
    });
    this.current = page;
    this.session = session;
    this.target = target;
    this.binding = binding;
    try {
      const install = bridgeInstall(await browserIpc.bridgeSource(), binding);
      await request("Runtime.enable");
      await request("Runtime.addBinding", { name: binding });
      await request("Page.enable");
      const tree = await request<{ frameTree?: { frame?: { id?: string; url?: string } } }>(
        "Page.getFrameTree",
      );
      this.mainFrame = tree.frameTree?.frame?.id ?? "";
      await request("Page.addScriptToEvaluateOnNewDocument", { source: install });
      const devtools = new ExternalDevtools(
        (method, params) => request(method, params ?? {}),
        page,
        () => this.mainFrame,
      );
      this.devtools = devtools;
      await devtools.start().catch(() => {});
      // The page already open: installed now (a bridge left from an earlier connection takes the
      // new binding), then asked to say it's there.
      await request("Runtime.evaluate", { expression: install });
      await request("Runtime.evaluate", {
        expression: bridgeCall({ ns: "ide-host", type: "hello" }),
      });
      const at = tree.frameTree?.frame?.url ?? "";
      if (address && !at.startsWith(address)) await request("Page.navigate", { url: address });
      await page.whenReady(10000).catch(() => {});
    } catch (err) {
      if (this.current === page) this.dropPage("The tab couldn't be worked in.");
      throw err;
    }
    // Replaced while it attached (another tab, a disconnect): that one stands.
    if (this.current !== page) throw new Error("The connection was replaced while it started.");
    this.connected.value = true;
    this.updateContext();
  }

  /** Lets go of the tab worked in; the browser's socket stays. */
  private dropPage(reason: string): void {
    const session = this.session;
    if (session && this.client)
      void this.client.request("Target.detachFromTarget", { sessionId: session }).catch(() => {});
    this.current?.abort(reason);
    this.current?.dispose();
    this.current = null;
    this.session = null;
    this.target = "";
    this.devtools = null;
    for (const w of this.waiters) w.done(null);
  }

  private event(client: CdpClient, method: string, params: unknown, session?: string): void {
    if (client !== this.client) return;
    if (!session) {
      // The browser's own events: the tab worked in was closed (by the user, or by closeTab).
      const gone =
        (method === "Target.targetDestroyed" || method === "Target.targetCrashed") &&
        (params as { targetId?: unknown } | null)?.targetId === this.target;
      const detached =
        method === "Target.detachedFromTarget" &&
        (params as { sessionId?: unknown } | null)?.sessionId === this.session;
      if ((gone || detached) && this.target) void this.tabGone(this.target);
      return;
    }
    const page = this.current;
    if (session !== this.session || !page) return;
    for (const w of this.waiters) if (w.method === method) w.done(params);
    this.devtools?.event(method, params);
    if (method === "Runtime.bindingCalled") {
      const message = bindingMessage(params, this.binding);
      if (message) page.handle(message);
    } else if (method === "Page.frameStartedLoading") {
      const frame = (params as { frameId?: unknown } | null)?.frameId;
      if (frame === this.mainFrame) {
        page.beginLoad();
        this.devtools?.newDocument();
      }
    }
  }

  /** The tab worked in went away: another of the browser's tabs is worked in, else it's let go. */
  private async tabGone(target: string): Promise<void> {
    if (this.target !== target) return;
    const client = this.client;
    this.dropPage("That tab of the browser was closed.");
    this.connected.value = false;
    try {
      if (!client) return;
      const next = pickExternalPage(
        targetsOf(await client.request("Target.getTargets")).filter((t) => t.id !== target),
      )?.id;
      if (!next || this.client !== client || this.current) {
        if (!next && this.client === client) this.disconnect("The browser has no tab left.");
        return;
      }
      await this.attach(next);
    } catch {
      if (this.client === client && !this.current) this.disconnect("The browser's tab went away.");
    }
  }

  /** The browser's tabs (its ordinary pages), the one worked in marked. */
  async tabs(): Promise<{ id: string; url: string; title: string; current: boolean }[]> {
    if (!this.client) throw new Error("The external browser isn't connected.");
    const targets = targetsOf(await this.client.request("Target.getTargets"));
    return externalPages(targets).map((t) => ({
      id: t.id ?? "",
      url: t.url ?? "",
      title: t.title ?? "",
      current: t.id === this.target,
    }));
  }

  /** Works in another of the browser's tabs: by `id`, or the one whose address starts with `url`. */
  async useTab(pick: { id?: string | undefined; url?: string | undefined }) {
    const tabs = await this.tabs();
    const address = pick.url ? externalUrl(pick.url) : undefined;
    const tab = pick.id
      ? tabs.find((t) => t.id === pick.id)
      : address
        ? (tabs.find((t) => t.url.startsWith(address)) ??
          tabs.find((t) => t.url.includes(pick.url ?? "")))
        : undefined;
    if (!tab)
      throw new Error(
        `The browser has no such tab (browser.externalTabs lists them: ${tabs.length} open).`,
      );
    if (tab.id !== this.target) await this.attach(tab.id);
    // Shown in the browser too: the user sees what is worked in.
    await this.client?.request("Target.activateTarget", { targetId: tab.id }).catch(() => {});
    return this.where();
  }

  /** Opens a new tab in the browser (at `url`) and works in it. */
  async newTab(url?: string) {
    if (!this.client) throw new Error("The external browser isn't connected.");
    const made = await this.client.request<{ targetId?: string }>("Target.createTarget", {
      url: url ? externalUrl(url) : "about:blank",
    });
    if (!made.targetId) throw new Error("The browser didn't open a tab.");
    await this.attach(made.targetId);
    return this.where();
  }

  /** Closes a tab of the browser (default: the one worked in; another is worked in then). */
  async closeTab(id?: string): Promise<{ closed: boolean }> {
    if (!this.client) throw new Error("The external browser isn't connected.");
    const target = id ?? this.target;
    if (!target) return { closed: false };
    const r = await this.client.request<{ success?: boolean }>("Target.closeTarget", {
      targetId: target,
    });
    return { closed: r.success !== false };
  }

  private where(): { tab: string; id: string; url: string; title: string } {
    const page = this.page;
    return { tab: EXTERNAL_TAB, id: this.target, url: page.url.peek(), title: page.title.peek() };
  }

  /** Closes the browser the IDE started with its own profile; never the user's everyday one. */
  async closeOwn(): Promise<boolean> {
    if (!this.client || !this.own) return false;
    await this.client.request("Browser.close").catch(() => {});
    return true;
  }

  /** Lets go of the browser (it stays open). True when it was connected. */
  disconnect(reason = "Disconnected from the external browser."): boolean {
    const was = !!this.client;
    this.dropPage(reason);
    this.client?.close(reason);
    if (this.socket) void debugSocketIpc.close(this.socket).catch(() => {});
    this.client = null;
    this.socket = null;
    this.connected.value = false;
    this.selected.value = false;
    this.updateContext();
    return was;
  }

  private request<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!this.client || !this.session) throw new Error("The external browser isn't connected.");
    return this.client.request<T>(method, params, this.session);
  }

  /** The DevTools data commands for this page (D347), while connected. */
  get cdp(): ExternalDevtools | null {
    return this.current ? this.devtools : null;
  }

  /** The protocol's event `method` (its params), or null after `timeoutMs` or a disconnect. */
  private waitFor(method: string, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve) => {
      const w = {
        method,
        done: (params: unknown) => {
          clearTimeout(timer);
          this.waiters.delete(w);
          resolve(params);
        },
      };
      const timer = setTimeout(() => w.done(null), timeoutMs);
      this.waiters.add(w);
    });
  }

  /** A person's input over the protocol (D346): points are the page's CSS pixels as they are. */
  inputSink(): InputSink | string {
    if (!this.client) return "the external browser isn't connected";
    const send = (call: { method: string; params: Record<string, unknown> }) =>
      this.request(call.method, call.params);
    return {
      send,
      place: (at) => at,
      focus: () => true,
      release: () => {},
      htmlDrag: (from, to, mods) => this.htmlDrag(from, to, modifierBits(mods)),
    };
  }

  /**
   * HTML drag and drop as Chrome does it for automation: with drags intercepted, a press and
   * moves start the drag and the browser hands over its data (Input.dragIntercepted), which is
   * then dragged over and dropped at the target with Input.dispatchDragEvent.
   */
  private async htmlDrag(from: Point, to: Point, modifiers: number): Promise<boolean> {
    const mouse = (type: string, at: Point, extra: Record<string, unknown> = {}) =>
      this.request("Input.dispatchMouseEvent", {
        type,
        x: at.x,
        y: at.y,
        modifiers,
        pointerType: "mouse",
        ...extra,
      });
    await this.request("Input.setInterceptDrags", { enabled: true });
    try {
      const intercepted = this.waitFor("Input.dragIntercepted", 2000);
      await mouse("mouseMoved", from);
      await mouse("mousePressed", from, { button: "left", buttons: 1, clickCount: 1 });
      const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
      await mouse("mouseMoved", mid, { button: "left", buttons: 1 });
      await mouse("mouseMoved", to, { button: "left", buttons: 1 });
      const data = (await intercepted) as { data?: unknown } | null;
      if (!data?.data) {
        await mouse("mouseReleased", to, { button: "left", buttons: 0, clickCount: 1 });
        return false;
      }
      for (const type of ["dragEnter", "dragOver", "drop"])
        await this.request("Input.dispatchDragEvent", {
          type,
          x: to.x,
          y: to.y,
          data: data.data,
          modifiers,
        });
      await mouse("mouseReleased", to, { button: "left", buttons: 0, clickCount: 1 });
      return true;
    } finally {
      await this.request("Input.setInterceptDrags", { enabled: false }).catch(() => {});
    }
  }

  async navigate(address: string): Promise<{ url: string; title: string }> {
    const page = this.page;
    const r = await this.request<{ errorText?: string }>("Page.navigate", {
      url: externalUrl(address),
    });
    if (r.errorText) throw new Error(`The browser couldn't open it: ${r.errorText}.`);
    await page.whenReady(10000).catch(() => {});
    return { url: page.url.peek(), title: page.title.peek() };
  }

  async history(direction: "back" | "forward"): Promise<unknown> {
    return this.page.call(direction);
  }

  async reload(): Promise<void> {
    await this.request("Page.reload");
  }

  /** The page's viewport as the browser draws it (device pixels). */
  async capture(): Promise<Shot> {
    const r = await this.request<{ data?: string }>("Page.captureScreenshot", { format: "png" });
    const bin = atob(r.data ?? "");
    const png = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) png[i] = bin.charCodeAt(i);
    const size = pngSize(png);
    if (!size) throw new Error("The browser's screenshot couldn't be read.");
    return { png, ...size };
  }

  private updateContext(): void {
    this.services.context.set("browserExternal", this.connected.peek());
    this.services.context.set(
      "browserExternalCurrent",
      this.connected.peek() && this.selected.peek(),
    );
  }

  dispose(): void {
    this.disconnect();
    // The browser the IDE started ends with it (its terminal would end it anyway).
    this.launched = null;
  }
}

type Register = WorkbenchServices["dispatcher"]["register"];

export function registerExternalCommands(register: Register, external: ExternalBrowser): void {
  const browserInput = s
    .enum(EXTERNAL_BROWSERS)
    .describe("chrome (default), edge or brave")
    .optional();
  register({
    id: "browser.launchExternal",
    title: "Open your own browser for the agent…",
    description:
      "Controls a real Chrome, Edge or Brave window on the user's computer (an outside browser, not the IDE's built-in one): starts the installed browser with a profile of the IDE's own (sites the user signs in to there stay signed in, across projects), or connects to that window when it is already open. Nothing is installed. It becomes the target of the browser commands as tab \"external\": browser.snapshot, find, text, click, type, press, input, upload, eval, console, screenshot, navigate, and DevTools data (network with bodies, dom, styles, storage). Several tabs: browser.externalTabs. `url` opens first. For the browser window the user already has open, with their everyday sign-ins: browser.connectExternal { running }.",
    input: s.object({
      browser: browserInput,
      port: s
        .integer({ min: 1024, max: 65535 })
        .describe("A debugging port of your choice (default: the browser picks a free one)")
        .optional(),
      url: s.string().optional(),
    }),
    effects: ["exec"],
    agent: "discoverable",
    run: async ({ browser, port, url }) => {
      const r = await external.launch(browser ?? "chrome", port, url);
      external.select();
      return r;
    },
  });
  register({
    id: "browser.connectExternal",
    title: "Connect to your own browser…",
    description:
      'Connects to a Chrome, Edge or Brave window that is already open, to control it (an outside browser). `running: "chrome"` (or edge, brave): the user\'s everyday browser with their profile and sign-ins; they must have turned on remote debugging in it (chrome://inspect/#remote-debugging → "Allow remote debugging for this browser instance"), and the browser asks them to allow the connection. Or `port`: a browser started with --remote-debugging-port (default 9222). Works in its tab at `url`, else its first page; browser.externalTabs lists and switches tabs. It becomes the target of the browser commands (tab "external") until another tab is chosen. Without either set up: browser.launchExternal.',
    input: s.object({
      running: s
        .enum(EXTERNAL_BROWSERS)
        .describe("The browser the user has open (their own profile)")
        .optional(),
      port: s.string().describe("9222, or localhost:9222").optional(),
      url: s.string().describe("The page to use, by its address's start").optional(),
    }),
    effects: ["network"],
    agent: "discoverable",
    run: async ({ running, port, url }) => {
      const address = url ? externalUrl(url) : undefined;
      if (running && port === undefined) {
        const r = await external.connectRunning(running, address);
        external.select();
        return r;
      }
      const p = port === undefined ? DEFAULT_DEBUG_PORT : parsePort(port);
      if (p === null) throw new Error(`"${port}" isn't a port (1024–65535).`);
      const r = await external.connect(p, address);
      external.select();
      return r;
    },
  });
  register({
    id: "browser.disconnectExternal",
    title: "Disconnect from your own browser",
    description:
      "Lets go of the user's own browser (it stays open). `close`: also closes the browser window the IDE started with its own profile (never the user's everyday browser).",
    input: s.object({ close: s.boolean().optional() }),
    effects: [],
    agent: "discoverable",
    run: async ({ close }) => {
      const closed = close ? await external.closeOwn() : false;
      return { disconnected: external.disconnect(), ...(close && { closed }) };
    },
  });
  register({
    id: "browser.externalTabs",
    title: "List your own browser's tabs",
    description:
      "The tabs open in the connected outside browser (Chrome, Edge or Brave; browser.launchExternal / connectExternal): id, address, title, and which one the browser commands work in (`current`). browser.useExternalTab switches, browser.newExternalTab opens one, browser.closeExternalTab closes one.",
    input: s.empty(),
    effects: ["read"],
    agent: "discoverable",
    palette: false,
    run: async () => ({ tabs: await external.tabs() }),
  });
  register({
    id: "browser.useExternalTab",
    title: "Work in another tab of your own browser",
    description:
      'Makes another tab of the connected outside browser the one the browser commands (tab "external") work in, and shows it there: by `id` (browser.externalTabs), or the tab whose address starts with or contains `url`.',
    input: s.object({
      id: s.string().describe("A tab's id from browser.externalTabs").optional(),
      url: s.string().describe("The tab's address, or a part of it").optional(),
    }),
    effects: [],
    agent: "discoverable",
    palette: false,
    run: async ({ id, url }) => {
      if (!id && !url)
        throw new Error("Pass the tab's id or url (browser.externalTabs lists them).");
      const r = await external.useTab({ id, url });
      external.select();
      return r;
    },
  });
  register({
    id: "browser.newExternalTab",
    title: "Open a tab in your own browser",
    description:
      'Opens a new tab in the connected outside browser (at `url`) and makes it the one the browser commands (tab "external") work in. The tab that was worked in stays open.',
    input: s.object({ url: s.string().optional() }),
    effects: ["network"],
    agent: "discoverable",
    palette: false,
    run: async ({ url }) => {
      const r = await external.newTab(url);
      external.select();
      return r;
    },
  });
  register({
    id: "browser.closeExternalTab",
    title: "Close a tab of your own browser",
    description:
      "Closes a tab of the connected outside browser: `id` (browser.externalTabs), default the one worked in. Another of its tabs is worked in then. Close only tabs you opened, unless the user asks.",
    input: s.object({ id: s.string().optional() }),
    effects: ["write"],
    agent: "discoverable",
    palette: false,
    run: ({ id }) => external.closeTab(id),
  });
}
