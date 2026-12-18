import assert from "node:assert/strict";
import { test } from "node:test";
import { editorSideOf, startLayoutOf, startLayoutPlan } from "./startLayout";

test("startLayoutOf keeps a known layout, reads the old name, and falls back to agent", () => {
  assert.equal(startLayoutOf("agent"), "agent");
  assert.equal(startLayoutOf("ide"), "ide");
  assert.equal(startLayoutOf("code"), "code");
  assert.equal(startLayoutOf("default"), "ide");
  assert.equal(startLayoutOf("editor"), "agent");
  assert.equal(startLayoutOf(undefined), "agent");
});

test("a first editor area opens right of the chat in the agent layout, left in the others", () => {
  assert.equal(editorSideOf("agent"), "right");
  assert.equal(editorSideOf("ide"), "left");
  assert.equal(editorSideOf("code"), "left");
});

test("ide: chats and the agent beside welcome; a folder shows the explorer, no terminal", () => {
  assert.deepEqual(startLayoutPlan("ide", false), {
    sidebar: "agent.chats",
    sidebarVisible: true,
    main: ["welcome"],
    bottom: [],
    right: ["agent"],
    readme: true,
  });
  const folder = startLayoutPlan("ide", true);
  assert.equal(folder.sidebar, "explorer.view");
  assert.deepEqual(folder.bottom, []);
});

test("agent: the chat alone with the chats list, with or without a folder", () => {
  for (const folder of [false, true]) {
    const plan = startLayoutPlan("agent", folder);
    assert.equal(plan.sidebar, "agent.chats");
    assert.equal(plan.sidebarVisible, true);
    assert.deepEqual([plan.main, plan.bottom, plan.right], [[], [], ["agent"]]);
    assert.equal(plan.readme, false);
  }
});

test("code: welcome alone; the explorer shows only with a folder", () => {
  const empty = startLayoutPlan("code", false);
  assert.equal(empty.sidebar, "explorer.view");
  assert.equal(empty.sidebarVisible, false);
  assert.deepEqual([empty.main, empty.bottom, empty.right], [["welcome"], [], []]);
  assert.equal(startLayoutPlan("code", true).sidebarVisible, true);
});
