import assert from "node:assert/strict";
import { test } from "node:test";
import { isClientAllowed, readAllowedClients, withClientAllowed } from "./allowedClients";

test("the setting is read strictly: lists of command ids by app", () => {
  assert.deepEqual(readAllowedClients(null), {});
  assert.deepEqual(readAllowedClients(["a"]), {});
  assert.deepEqual(
    readAllowedClients({ desk: ["a.b", "a.b", 3, ""], empty: [], bad: "x", "": ["a.b"] }),
    { desk: ["a.b"] },
  );
});

test("an app is allowed a command it was given, or every command with a star", () => {
  const allowed = readAllowedClients({ desk: ["editor.openFile"], all: ["*"] });
  assert.equal(isClientAllowed(allowed, "desk", "editor.openFile"), true);
  assert.equal(isClientAllowed(allowed, "desk", "terminal.run"), false);
  assert.equal(isClientAllowed(allowed, "all", "terminal.run"), true);
  assert.equal(isClientAllowed(allowed, "other", "editor.openFile"), false);
  // A name that is also a property of every object isn't an app.
  assert.equal(isClientAllowed(allowed, "constructor", "x"), false);
  assert.equal(isClientAllowed(allowed, "toString", "x"), false);
});

test("allowing a command adds it once", () => {
  const first = withClientAllowed({}, "desk", "a.b");
  assert.deepEqual(first, { desk: ["a.b"] });
  assert.equal(withClientAllowed(first, "desk", "a.b"), first);
  assert.deepEqual(withClientAllowed(first, "desk", "c.d"), { desk: ["a.b", "c.d"] });
  assert.equal(withClientAllowed(first, "", "c.d"), first);
});
