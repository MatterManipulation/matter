// @vitest-environment jsdom
// A pairing sheet in Matter's window, whichever computer's link it shows: the
// window's own computer, whose tools would take its picture, is told before
// the link is drawn and until it has left the page; and an agent's ask is its
// issuer's alone, drawn, ended and closed there.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { backgroundCatalogue } from "../src/renderer/backgrounds.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { SettingsWindow } from "../src/renderer/SettingsWindow.tsx";
import { ConnectionContext } from "../src/renderer/shell/connection.tsx";
import { askedLinkAtom } from "../src/renderer/shell/devices.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { settingsChosenAtom, settingsTargetAtom } from "../src/renderer/shell/settings.ts";
import { DEFAULT_APPEARANCE } from "../src/sdk/appearance.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { PAIRING_LINK_MS } from "../src/sdk/devices.ts";
import { desktopBridge } from "./bridge-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const STUDIO = {
  id: "5b7c2b6e-6f6c-4b39-9b8f-2f1b4b8c1a01",
  name: "studio",
  icon: "desktop" as const,
};
const MINI = { id: "5b7c2b6e-6f6c-4b39-9b8f-2f1b4b8c1a02", name: "mini", icon: "desktop" as const };
const STUDIO_LINK = "https://studio.example.ts.net:4000/pair#studio-token";
const MINI_LINK = "https://mini.example.ts.net:4000/pair#mini-token";

let container: HTMLDivElement;
let root: Root;
let registry: AtomRegistry.AtomRegistry;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

function Registry() {
  registry = useContext(RegistryContext);
  return null;
}

/** Whether a pairing link shows anywhere on the page now. */
const linkOnPage = (link: string) =>
  document.body.innerHTML.includes(link.slice(link.indexOf("#") + 1));

/** Whether a pairing sheet shows: an agent's draws its link only as a code. */
const sheetShown = () => document.querySelector(".pairing-sheet") !== null;

/** A computer's bridge whose devices say what is asked of them; its
 * `sheet` answers when `guard` says. */
function computerOf(who: typeof STUDIO, link: string) {
  const asked: string[] = [];
  let guard: () => void = () => {};
  let left: (left: number | null) => void = () => {};
  const base = desktopBridge({ computer: who });
  const matter: DesktopBridge = {
    ...base,
    devices: {
      ...base.devices,
      // Main tells every page the new link's five minutes before it answers.
      link: async () => {
        asked.push("link");
        left(PAIRING_LINK_MS);
        return link;
      },
      onLink: (listener) => {
        left = listener;
        return () => {};
      },
      hideLink: async () => void asked.push("hideLink"),
      // Each call says whether a link showed as it was asked.
      sheet: (_id, shows) => {
        asked.push(`sheet ${shows} ${sheetShown() ? "seen" : "unseen"}`);
        return shows ? new Promise<void>((done) => (guard = done)) : Promise.resolve();
      },
    },
  };
  return { matter, asked, guard: () => act(async () => guard()) };
}

/** Matter's window on Studio, holding Mini too, Settings at `at` on Connections. */
async function remoteAccessAt(at: typeof STUDIO) {
  const studio = computerOf(STUDIO, STUDIO_LINK);
  const mini = computerOf(MINI, MINI_LINK);
  const miniConnection: Connection = {
    computer: MINI,
    matter: mini.matter,
    agent: undefined,
    base: `/computers/${MINI.id}`,
    state: { kind: "live" },
  };
  await act(async () =>
    root.render(
      <ShellAtoms
        device={deviceOf(studio.matter, undefined)}
        held={connections(ownConnection(studio.matter, undefined), [miniConnection])}
      >
        <Registry />
        <SettingsWindow
          scope={(connection: Connection, part: ReactNode) => (
            <ConnectionContext.Provider value={connection}>{part}</ConnectionContext.Provider>
          )}
          shown
          appearance={DEFAULT_APPEARANCE}
          changeAppearance={() => {}}
          previewAppearance={() => {}}
          backgrounds={backgroundCatalogue([], {}, new Map(), () => {})}
          askToFix={() => {}}
          askMatter={() => {}}
          updating={{ applying: false, check: () => {}, review: () => {}, download: () => {} }}
          showConversation={() => {}}
        />
      </ShellAtoms>,
    ),
  );
  await act(async () => {
    registry.set(settingsChosenAtom, at.id);
    registry.set(settingsTargetAtom, { page: "connections" });
  });
  await act(async () => {});
  return { studio, mini };
}

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent?.trim() === name);
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}: ${document.body.textContent}`);
    found.click();
  });
/** Turns Settings to `computer`, as its picker on a computer's page does:
 * Connections, the device's page, is drawn for whichever it is at. */
const turnTo = (computer: typeof STUDIO) =>
  act(async () => registry.set(settingsChosenAtom, computer.id));

test("Mini's link drawn in Studio's window: Studio guards its windows before the link is drawn, and lets go only once it has left the page", async () => {
  const { studio, mini } = await remoteAccessAt(MINI);
  await press("Pair a phone");
  expect(mini.asked).toEqual(["link"]);
  // Asked of Studio, the window's own computer, with nothing of the link drawn yet.
  expect(studio.asked).toEqual(["sheet true unseen"]);
  expect(linkOnPage(MINI_LINK)).toBe(false);
  await studio.guard();
  expect(linkOnPage(MINI_LINK)).toBe(true);
  await press("Done");
  expect(linkOnPage(MINI_LINK)).toBe(false);
  expect(studio.asked).toEqual(["sheet true unseen", "sheet false unseen"]);
  expect(mini.asked).toEqual(["link", "hideLink"]);
});

test("an agent's pairing ask is its issuer's: Settings at another computer draws none of it, and turned there, ends nothing but on the issuer", async () => {
  const { studio, mini } = await remoteAccessAt(MINI);
  await act(async () =>
    registry.set(askedLinkAtom(STUDIO.id), { link: STUDIO_LINK, asked: Date.now() }),
  );
  expect(sheetShown()).toBe(false);
  expect(studio.asked).toEqual([]);
  // Turned to Studio, its sheet shows there, guarded first.
  await turnTo(STUDIO);
  await studio.guard();
  expect(sheetShown()).toBe(true);
  // Turned away while it shows: no frame of Mini's page draws it, and its
  // link's end is asked of Studio.
  const drawn: string[] = [];
  const watch = new MutationObserver((records) => {
    for (const record of records)
      for (const node of record.addedNodes)
        if (
          node instanceof Element &&
          (node.matches(".pairing-sheet") || node.querySelector(".pairing-sheet"))
        )
          drawn.push(node.outerHTML);
  });
  watch.observe(document.body, { childList: true, subtree: true });
  await turnTo(MINI);
  watch.disconnect();
  expect(drawn).toEqual([]);
  expect(sheetShown()).toBe(false);
  expect(studio.asked).toContain("hideLink");
  expect(mini.asked).toEqual([]);
});

test("Done on an agent's sheet asked while Settings was at another computer ends its issuer's link, never the other's", async () => {
  const { studio, mini } = await remoteAccessAt(MINI);
  await act(async () =>
    registry.set(askedLinkAtom(STUDIO.id), { link: STUDIO_LINK, asked: Date.now() }),
  );
  // At Mini there is no Done of it to press.
  expect(button("Done")).toBeUndefined();
  await turnTo(STUDIO);
  await studio.guard();
  await press("Done");
  expect(studio.asked.filter((each) => each === "hideLink")).toHaveLength(1);
  expect(mini.asked).toEqual([]);
  expect(sheetShown()).toBe(false);
});
