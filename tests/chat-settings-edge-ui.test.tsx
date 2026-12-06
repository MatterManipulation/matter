// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { commandKey } from "../src/renderer/command-key.ts";
import { ChatSettings } from "../src/renderer/settings/ChatSettings.tsx";
import type { SettingValues } from "../src/renderer/settings/catalog.ts";
import { SettingsStateContext } from "../src/renderer/settings/Setting.tsx";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
test("Chat has a Wrap code switch that saves a sparse preference", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let saved: SettingValues | undefined;
  function Host() {
    const [values, setValues] = useState<SettingValues>({
      view: {},
      agents: {},
      appearance: DEFAULT_APPEARANCE,
      dictationKey: "either",
      seeWindows: true,
      changeLook: true,
    });
    return (
      <SettingsStateContext.Provider
        value={{
          values,
          found: undefined,
          apply: (next) => {
            saved = next;
            setValues(next);
          },
        }}
      >
        <ChatSettings command={commandKey("linux")} />
      </SettingsStateContext.Provider>
    );
  }
  try {
    await act(async () => root.render(<Host />));
    const wrap = container.querySelector<HTMLButtonElement>(
      '[role="switch"][aria-label="Wrap code"]',
    );
    expect(wrap?.getAttribute("aria-checked")).toBe("false");
    await act(async () => wrap?.click());
    expect(saved?.view).toEqual({ wrapCode: true });
    await act(async () => wrap?.click());
    expect(saved?.view).toEqual({});
    expect(wrap?.getAttribute("aria-checked")).toBe("false");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test("Tool activity reads as Zen for someone who said they don't write code, and a choice wins", async () => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  let saved: SettingValues | undefined;
  function Host() {
    const [values, setValues] = useState<SettingValues>({
      view: {},
      agents: {},
      appearance: DEFAULT_APPEARANCE,
      dictationKey: "either",
      seeWindows: true,
      changeLook: true,
    });
    return (
      <SettingsStateContext.Provider
        value={{
          values,
          found: undefined,
          apply: (next) => {
            saved = next;
            setValues(next);
          },
        }}
      >
        <ChatSettings command={commandKey("linux")} codes={false} />
      </SettingsStateContext.Provider>
    );
  }
  try {
    await act(async () => root.render(<Host />));
    const menu = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Tool activity"]');
    expect(menu()?.textContent).toContain("Answers only");
    // The stored value still follows the personal answer until a choice overrides it.
    expect(container.textContent).not.toContain("since you said");
    await act(async () => menu()?.click());
    await act(async () =>
      [...container.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((option) => option.textContent?.includes("Show all"))
        ?.click(),
    );
    expect(saved?.view).toEqual({ toolCalls: "showAll" });
    expect(menu()?.textContent).toContain("Show all");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
