import { expect, test } from "vitest";
import { placeOf, setupProblem } from "../src/sdk/setup.ts";

const manifest = {
  settingsPages: [{ id: "connection", title: "Connection" }],
  settingRows: [{ key: "server", kind: "text" as const, title: "Server", help: "", default: "" }],
  permissions: [{ id: "use-key", title: "Use key" }],
};

test("a need names a declared page or a declared setting row, never another", () => {
  expect(setupProblem([{ page: "connection", label: "Connect" }], manifest)).toBeUndefined();
  expect(setupProblem([{ setting: "server", label: "Choose a server" }], manifest)).toBeUndefined();
  expect(setupProblem([{ setting: "port", label: "Choose a port" }], manifest)).toBe(
    `"Choose a port" is set up at port, a setting quark.json doesn't declare`,
  );
  expect(setupProblem([{ page: "account", label: "Sign in" }], manifest)).toBe(
    `"Sign in" is set up on account, a settings page quark.json doesn't declare`,
  );
});

test("a need naming an unknown row has no place, so drawing it never throws", () => {
  expect(placeOf({ setting: "port" }, manifest)).toBeUndefined();
});
