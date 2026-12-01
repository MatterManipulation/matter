import "./chip-controls.tsx";
import "./compact-head.tsx";
import "./finger-targets.tsx";
import "./title-row.tsx";
import "./title-row-workspace.tsx";
import "./title-row-words.tsx";
import "./pane-tabs.tsx";
// A drawing test of the shared controls alone, with their production CSS.
import { Button, MenuField, StatusDot } from "@matter/ui";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { drawn, surface } from "./drawn.ts";

const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
const named = (role: string, label: string) => {
  const selector = role === "region" ? "section" : `[role="${role}"]`;
  const element = document.querySelector<HTMLElement>(`${selector}[aria-label="${label}"]`);
  if (!element) throw new Error(`No ${role} named ${label}`);
  return element;
};
const button = (label: string) => {
  const element = [...document.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === label || each.textContent === label,
  );
  if (!element) throw new Error(`No button named ${label}`);
  return element;
};
const box = (element: Element) => {
  const { left, right, width, height } = element.getBoundingClientRect();
  return { left, right, width, height };
};

export async function draw() {
  flushSync(() =>
    root.render(
      <section className="floating-window parts-controls" aria-label="Controls">
        {([undefined, "sm", "xs"] as const).map((size) => (
          <div key={size ?? "default"}>
            <MenuField
              {...{ size }}
              label={`Repository ${size ?? "default"}`}
              value="garden"
              options={[{ value: "garden", label: "Garden" }]}
              onChange={() => {}}
            />
            <Button size={size}>{`Commit ${size ?? "default"}`}</Button>
          </div>
        ))}
        <div className="settings-content">
          <MenuField
            size="sm"
            label="Settings repository"
            value="garden"
            options={[{ value: "garden", label: "Garden" }]}
            onChange={() => {}}
          />
          <Button size="sm">Settings commit</Button>
        </div>
        <MenuField
          label="Shell"
          value="default"
          options={[
            { value: "default", label: "Default" },
            {
              value: "long",
              label: "Your login shell, with the environment and startup files you chose",
            },
          ]}
          onChange={() => {}}
        />
        <StatusDot tone="danger" title="Failed" />
        <Button aria-label="Close terminal">×</Button>
      </section>,
    ),
  );
  const sizes = (["default", "sm", "xs"] as const).map((size) => ({
    size,
    field: box(button(`Repository ${size}`)).height,
    button: box(button(`Commit ${size}`)).height,
  }));
  const settings = {
    field: box(button("Settings repository")).height,
    button: box(button("Settings commit")).height,
  };
  button("Repository default").click();
  const repository = await surface(() =>
    document.querySelector('[role="listbox"][aria-label="Repository default"]'),
  );
  const single = {
    menu: box(repository),
    trigger: box(button("Repository default")),
  };
  button("Repository default").click();
  await drawn(() => (!repository.isConnected ? true : undefined));
  button("Shell").click();
  const menu = await surface(() => document.querySelector('[role="listbox"][aria-label="Shell"]'));
  const wide = box(menu);
  const trigger = box(button("Shell"));
  const option = [...menu.querySelectorAll('[role="option"]')].find((each) =>
    each.textContent?.includes("Your login shell"),
  );
  if (!option) throw new Error("No long shell option");
  const text = document.createRange();
  text.selectNodeContents(option);
  const { left, right } = text.getBoundingClientRect();
  const textBox = { left, right };
  const failed = named("img", "Failed");
  const style = getComputedStyle(failed);
  const danger = {
    ...box(failed),
    background: style.backgroundColor,
    radius: style.borderRadius,
    glyph: getComputedStyle(failed, "::before").content,
    close: button("Close terminal").textContent,
  };
  const controls = named("region", "Controls");
  controls.style.width = "360px";
  await drawn(() => {
    const frame = box(controls),
      placed = box(menu);
    return frame.width === 360 && placed.left >= frame.left + 8 && placed.right <= frame.right - 8
      ? true
      : undefined;
  });
  const narrow = { menu: box(menu), frame: box(controls) };
  root.unmount();
  return { sizes, settings, single, wide, trigger, textBox, narrow, danger };
}

Object.assign(window, { draw });
