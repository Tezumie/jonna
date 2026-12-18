// The layout a window starts from (workbench.defaultLayout): what the sidebar shows and which
// tabs the dock holds when there is nothing to restore — no folder at startup, a folder closed,
// a folder opened for the first time. DOM-free; workbench/baseLayout.ts applies it.

/**
 * "agent" (the default since D473): the chat fills the window, and what opens goes to its right.
 * "ide": chats, welcome, the agent beside it. "code": welcome alone.
 */
export type StartLayout = "agent" | "ide" | "code";

export const START_LAYOUTS: readonly StartLayout[] = ["agent", "ide", "code"];

/**
 * A setting's value as a layout. "default" is what "ide" was called before D473 (a setting saved
 * then keeps its meaning); anything else is "agent".
 */
export function startLayoutOf(value: unknown): StartLayout {
  if (value === "default") return "ide";
  return START_LAYOUTS.includes(value as StartLayout) ? (value as StartLayout) : "agent";
}

/**
 * Which side of what's on screen a first editor area opens on, when a file opens with none there
 * (a chat alone in the window): right of the chat in the agent layout, where the chat is what the
 * window is for; left of it in the others, where the agent is a column beside the editors.
 */
export function editorSideOf(layout: StartLayout): "left" | "right" {
  return layout === "agent" ? "right" : "left";
}

export interface StartLayoutPlan {
  /** The sidebar's view. */
  sidebar: "agent.chats" | "explorer.view";
  /** Whether the sidebar shows (hidden: only the activity bar). */
  sidebarVisible: boolean;
  /** View types for the dock's main, bottom and right groups. */
  main: string[];
  bottom: string[];
  right: string[];
  /** A folder opened for the first time may show its README (workbench.openReadme). */
  readme: boolean;
}

/** What `layout` starts with, without a folder or with one opened for the first time. */
export function startLayoutPlan(layout: StartLayout, folder: boolean): StartLayoutPlan {
  if (layout === "agent")
    // The chat is the window: the chats list beside it, nothing else (a file opened later gets
    // an editor area of its own on the chat's right: editorSideOf).
    return {
      sidebar: "agent.chats",
      sidebarVisible: true,
      main: [],
      bottom: [],
      right: ["agent"],
      readme: false,
    };
  if (layout === "code")
    // As VS Code starts: welcome alone; the explorer shows once there is a folder to list.
    return {
      sidebar: "explorer.view",
      sidebarVisible: folder,
      main: ["welcome"],
      bottom: [],
      right: [],
      readme: true,
    };
  return {
    sidebar: folder ? "explorer.view" : "agent.chats",
    sidebarVisible: true,
    main: ["welcome"],
    // No terminal (D424, as VS Code): one starts when it's asked for (Ctrl+`).
    bottom: [],
    right: ["agent"],
    readme: true,
  };
}
