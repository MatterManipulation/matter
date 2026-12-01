// @vitest-environment jsdom

import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { Connection } from "../src/renderer/connections.ts";
import { started } from "../src/renderer/window-area.ts";
import type { QuarkDescriptor, QuarkUiModule } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../src/sdk/views.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

/** A fixture's link: no test shows a real tailnet's name. */
const LINK =
  "https://computer.example.ts.net:4000/pair#dG9rZW4tb2YtYS10ZXN0LW9ubHktMDEyMzQ1Njc4OWFi";
const AGENT_LINE = "Scan it with your own device. Matter's agent never needs this code.";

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

/** Matter's window, with no quark, Remote access on, and the link its agent
 * asks the person to pair with sent by the test; what the page asks of the
 * devices, in order. */
async function open(
  elsewhere: Connection[] = [],
  loadQuark: () => Promise<QuarkUiModule> = async () => ({}) as never,
) {
  let pairAsked: (link: string) => void = () => {};
  const asked: string[] = [];
  const devices: DesktopBridge["devices"] = {
    ...desktopBridge().devices,
    onPairAsked: (listener) => {
      pairAsked = listener;
      return () => {};
    },
    hideLink: async () => void asked.push("hideLink"),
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
    devices,
  });
  await act(async () =>
    root.render(<MatterApp bridge={bridge} elsewhere={elsewhere} loadQuark={loadQuark} />),
  );
  await act(async () => {});
  return { asked, ask: (link: string) => act(async () => pairAsked(link)) };
}

const sheet = () => document.querySelector(".pairing-sheet");
const buttonNamed = (text: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent?.trim() === text);
const press = (text: string) =>
  act(async () => {
    const found = buttonNamed(text);
    if (!found) throw new Error(`No button ${text}`);
    found.click();
  });

test("an agent's ask opens Settings on Connections with its sheet, from Settings closed, from another page, and already there", async () => {
  const window = await open();
  // Settings closed.
  expect(sheet()).toBeNull();
  await window.ask(LINK);
  expect(sheet()?.textContent).toContain(AGENT_LINE);
  expect(document.body.textContent).toContain(
    "Use Matter on this computer from your phone or another computer.",
  );
  await press("Done");
  expect(sheet()).toBeNull();
  expect(window.asked).toEqual(["hideLink"]);

  // On another page of Settings.
  await press("You");
  expect(document.body.textContent).not.toContain(
    "Use Matter on this computer from your phone or another computer.",
  );
  await window.ask(LINK);
  expect(sheet()?.textContent).toContain(AGENT_LINE);
  expect(document.body.textContent).toContain(
    "Use Matter on this computer from your phone or another computer.",
  );
  await press("Done");

  // Already on Connections.
  await window.ask(LINK);
  expect(sheet()?.textContent).toContain(AGENT_LINE);
});

const STUDIO = "00000000-0000-4000-8000-0000000000aa";
const views = defineViews({ board: { title: "Board", params: Schema.Struct({}) } });
const boardUi: QuarkUiModule = {
  default: defineUi({ views, components: { board: () => <p>The board</p> } }),
};

test("with another computer's window in front, this computer's agent's ask opens Settings at this computer's Connections", async () => {
  const board: QuarkDescriptor = {
    manifest: {
      id: "board",
      title: "Board",
      version: "1.0.0",
      kit: "2026.11.30.05",
      renderer: "ui.js",
      window: { width: 600, height: 400 },
      icon: "icon.svg",
      views: viewsManifest(views),
      description: "A board.",
      operations: [],
    },
    installation: "board-studio",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: "none",
    source: { kind: "folder", path: "/quarks/board" },
    rendererUrl: "/quarks/board/ui.js?revision=r1",
  };
  const matter = desktopBridge({
    computer: { id: STUDIO, name: "studio", icon: "desktop" },
    state: async () => ({
      quarks: [board],
      permissions: { installations: {}, seeWindows: true },
      hostStatus: "ready",
    }),
  });
  const studio: Connection = {
    computer: matter.computer,
    matter,
    agent: undefined,
    base: `/computers/${STUDIO}`,
    state: { kind: "live" },
  };
  // The Studio's Board is the window in front.
  saveArea(started([quarkWindow("board", 1, STUDIO)]));
  const window = await open([studio], async () => boardUi);
  await window.ask(LINK);
  expect(sheet()?.textContent).toContain(AGENT_LINE);
  // Its first card is this computer's, not the Studio's, titled by its name.
  expect(document.querySelector('section[aria-label="This computer"]')).not.toBeNull();
  expect(document.querySelector('section[aria-label="studio"]')).toBeNull();
});
