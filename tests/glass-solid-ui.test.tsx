// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useMatterVariables } from "@matter/sdk/window";
import { MenuField } from "@matter/ui";
import { QuarkScopeContext } from "@matter/ui/host";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

test("a MenuField's menu in a quark's window under glass is solid, not see-through", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(resolve("src/renderer/styles/glass.css"), "utf8");
  document.head.append(style);
  document.documentElement.dataset.glass = "";
  const view = document.createElement("div");
  view.dataset.quark = "code";
  document.body.append(view);
  const root = createRoot(view);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    view.remove();
    style.remove();
    delete document.documentElement.dataset.glass;
  });
  await act(async () =>
    root.render(
      <QuarkScopeContext.Provider value={{ id: "code", installation: "inst-c" }}>
        <MenuField
          label="Repository"
          value="atlas"
          options={[
            { value: "atlas", label: "atlas" },
            { value: "matter", label: "matter" },
          ]}
          onChange={() => {}}
        />
      </QuarkScopeContext.Provider>,
    ),
  );
  await act(async () => view.querySelector<HTMLButtonElement>("button")?.click());
  const menu = view.querySelector<HTMLElement>(".matter-menu");
  if (!menu) throw new Error("The menu didn't open");
  // Both roles must be restored on the menu itself. An empty matching rule
  // leaves it inheriting the quark view's transparent ground.
  // jsdom resolves unset custom properties to empty strings. Inspect the
  // matched CSSOM declarations so this also fails when the rule is emptied.
  const restores = [...(style.sheet?.cssRules ?? [])].find(
    (rule): rule is CSSStyleRule =>
      rule instanceof CSSStyleRule &&
      menu.matches(rule.selectorText) &&
      rule.style.getPropertyValue("--matter-window") === "var(--matter-solid-window)",
  );
  expect(restores?.style.getPropertyValue("--matter-sunken")).toBe("var(--matter-solid-sunken)");
});

test("useMatterVariables includes --matter-glass-density and re-renders when it changes", async () => {
  const doc = document.documentElement;
  doc.style.setProperty("--matter-glass-density", "68%");
  const seen: Record<string, string>[] = [];
  function Surface() {
    const variables = useMatterVariables();
    seen.push(variables);
    return <output>{variables["--matter-glass-density"] ?? ""}</output>;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    doc.style.removeProperty("--matter-glass-density");
  });
  await act(async () => root.render(<Surface />));
  expect(host.querySelector("output")?.textContent).toBe("68%");
  const initial = seen.at(-1);

  await act(async () => {
    doc.style.setProperty("--matter-glass-density", "100%");
    await Promise.resolve();
  });
  expect(host.querySelector("output")?.textContent).toBe("100%");
  const solid = seen.at(-1);
  expect(solid).not.toBe(initial);

  await act(async () => {
    doc.style.setProperty("--matter-glass-density", "42%");
    await Promise.resolve();
  });
  expect(host.querySelector("output")?.textContent).toBe("42%");
  expect(seen.at(-1)).not.toBe(solid);
});
