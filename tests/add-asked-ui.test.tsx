// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AddAskSaid } from "../src/contract/computers.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { FIRST_OPEN, type Onboarding } from "../src/sdk/onboarding.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const ASK = "00000000-0000-4000-8000-00000000a5c1";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** Matter's window, its first open as `onboarding` says, with an agent's ask
 * to add a computer sent by the test; what the page tells its server, in order. */
async function open(onboarding?: Onboarding) {
  let addAsked: (said: AddAskSaid) => void = () => {};
  const told: string[] = [];
  const computers: DesktopBridge["computers"] = {
    ...desktopBridge().computers,
    onAddAsked: (listener) => {
      addAsked = listener;
      return () => {};
    },
    addShown: async (ask) => void told.push(`shown ${ask}`),
    addClosed: async (ask) => void told.push(`closed ${ask}`),
    addDeclined: async (ask, why) => void told.push(`declined ${ask} ${why}`),
  };
  const bridge = desktopBridge({
    state: async () => ({
      quarks: [],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready",
    }),
    viewPreferences: {
      snapshot: { ok: true, preferences: {} },
      save: async () => {},
      restoreDefaults: async () => ({ ok: true, preferences: {} }),
    },
    ...(onboarding ? { onboarding: { snapshot: onboarding, save: async () => {} } } : {}),
    computers,
  });
  await act(async () =>
    root.render(<MatterApp bridge={bridge} loadQuark={async () => ({}) as never} />),
  );
  await act(async () => {});
  return { told, ask: (said: AddAskSaid) => act(async () => addAsked(said)) };
}

/** Add a computer's sheet, among the dialogs Settings is one of. */
const sheet = () =>
  [...document.querySelectorAll('[role="dialog"]')].find(
    (each) => each.querySelector("h2")?.textContent === "Add a computer",
  );

test("an agent's ask opens Settings on Computers with Add a computer, saying an agent asked", async () => {
  const window = await open();
  expect(sheet()).toBeUndefined();
  await window.ask({ ask: ASK });
  await act(async () => {});
  expect(sheet()?.textContent).toContain("An agent asked you to add a computer.");
  expect(window.told).toEqual(["shown null", `shown ${ASK}`]);
});

test("under the first-open screens an ask shows nothing, and the server is told the window can't show it", async () => {
  const window = await open(FIRST_OPEN);
  await window.ask({ ask: ASK });
  expect(sheet()).toBeUndefined();
  expect(document.body.textContent).not.toContain("An agent asked you to add a computer.");
  expect(window.told).toEqual([`declined ${ASK} away`]);
});
