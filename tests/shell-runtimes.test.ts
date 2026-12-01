import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, test } from "vitest";
import type { Runtime } from "../src/renderer/quark-runtime.tsx";
import { shellValues } from "../src/renderer/shell/registry.tsx";
import { runtimeAtom, runtimesAtom } from "../src/renderer/shell/runtimes.ts";
import { desktopBridge } from "./bridge-fixture.ts";

test("a binding's health, a Controller's failure and a window's own failure are apart: changing one keeps the others, and only the quark starting again clears them", () => {
  const registry = AtomRegistry.make({ initialValues: shellValues(desktopBridge()) });
  const ui = { url: "probe.js", module: { default: {} } };
  const report = (runtime: Runtime) => registry.set(runtimesAtom, { loaded: "probe", runtime });
  const probe = () => registry.get(runtimeAtom("probe"));
  report({ phase: "ready", ui, run: 1 });
  registry.set(runtimesAtom, {
    viewFailed: "probe",
    window: "quark:probe",
    at: null,
    error: new Error("drew wrong"),
  });
  report({ phase: "ready", ui, run: 1, lost: { cause: "a gap", reconnect: () => {} } });
  expect(probe()).toMatchObject({
    phase: "ready",
    lost: { cause: "a gap" },
    failedViews: { "quark:probe": { error: "drew wrong" } },
  });
  // A Controller that fails while binding again settles stays failed when it does.
  registry.set(runtimesAtom, { controllerFailed: "probe", error: new Error("threw") });
  report({ phase: "ready", ui, run: 1 });
  expect(probe()).toMatchObject({ phase: "error", error: "threw" });
  // The quark starting again starts its UI afresh: the Controller and the window draw again.
  report({ phase: "loading", ui });
  report({ phase: "ready", ui, run: 2 });
  expect(probe()).toMatchObject({ phase: "ready", run: 2 });
  expect(probe()).not.toHaveProperty("failedViews");
  // Gone with its quark.
  registry.set(runtimesAtom, { loaded: "probe", runtime: null });
  expect(probe()).toBeUndefined();
});

test("a view that no longer stands failed where it failed clears, and one failed elsewhere stays", () => {
  const registry = AtomRegistry.make({ initialValues: shellValues(desktopBridge()) });
  const ui = { url: "probe.js", module: { default: {} } };
  const at = { view: "list", params: {} };
  registry.set(runtimesAtom, { loaded: "probe", runtime: { phase: "ready", ui, run: 1 } });
  const failed = (error: Error | null, where: typeof at | null) =>
    registry.set(runtimesAtom, { viewFailed: "probe", window: "quark:probe", at: where, error });
  failed(new Error("drew wrong"), at);
  failed(null, null);
  expect(registry.get(runtimeAtom("probe"))).toHaveProperty("failedViews");
  failed(null, at);
  expect(registry.get(runtimeAtom("probe"))).not.toHaveProperty("failedViews");
});
