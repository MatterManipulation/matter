// @vitest-environment jsdom
// The Marketplace on a phone: the list of the computer Settings is at, to
// look through. Installing stays that computer's own window's.

import { act } from "react";
import { expect, test, vi } from "vitest";
import { connections } from "../src/renderer/connections.ts";
import { MarketplaceAway } from "../src/renderer/MarketplaceAway.tsx";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { InstalledQuarkSummary } from "../src/sdk/desktop.ts";
import { agentBridge, desktopBridge, heldAs } from "./bridge-fixture.ts";
import { HandFrame, handScope } from "./hand-frame.tsx";
import { installed, marketplace } from "./marketplace-window-fixture.ts";
import { press } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { answering, computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";

const STUDIO = computerNamed("studio", 1);
rootPerTest();

async function onPhone({
  hand = true,
  holds = true,
  own = [] as InstalledQuarkSummary[],
  problem = undefined as string | undefined,
} = {}) {
  const prepare = vi.fn();
  const bridge = desktopBridge({
    computer: { id: STUDIO.id, name: STUDIO.name, icon: "desktop" },
    marketplaces: {
      ...desktopBridge().marketplaces,
      snapshot: async () => ({ marketplaces: [marketplace] }),
      read: async () => {},
      page: async () => ({ ok: true, page: { screenshots: [] } }),
      prepare,
    },
    quarks: {
      ...desktopBridge().quarks,
      snapshot: async () => ({ installed: own, building: [], failed: [], problem }),
    },
  } as never);
  await act(async () =>
    root.render(
      <ShellAtoms
        device={phoneDevice(scriptedPhone([answering(STUDIO)]).bridge, pageStorage())}
        held={connections(null, holds ? [heldAs(bridge, agentBridge())] : [])}
      >
        <HandFrame hand={hand}>
          <MarketplaceAway
            scope={handScope}
            onOpen={() => {}}
            onAsk={() => {}}
            openExternal={() => {}}
          />
        </HandFrame>
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  return { prepare };
}

test("a phone lists the quarks, and a quark's page says where it is installed", async () => {
  const { prepare } = await onPhone();
  const about = container.querySelector<HTMLElement>('.marketplace-tile [aria-label^="About "]');
  expect(about).not.toBeNull();
  expect(container.textContent).not.toContain("Open the Marketplace");
  expect(container.querySelector('[aria-label^="Install "]')).toBeNull();
  await press(about);
  expect(container.querySelector(".marketplace-page")?.textContent).toContain(
    "Install from Matter on studio.",
  );
  expect(container.querySelector('[aria-label^="Install "]')).toBeNull();
  expect(prepare).not.toHaveBeenCalled();
});

test("a quark's page says what the list does of its computer's quarks", async () => {
  await onPhone({ problem: "Matter couldn't read its quarks." });
  await press(container.querySelector('.marketplace-tile [aria-label^="About "]'));
  const page = container.querySelector(".marketplace-page")?.parentElement;
  expect(page?.textContent).toContain("Matter couldn't read its quarks.");
});

test("with no computer held it says so, and a browser under a mouse keeps its line", async () => {
  await onPhone({ holds: false });
  expect(container.querySelector(".marketplace-tile")).toBeNull();
  expect(container.textContent).toBe("Connecting to studio");
  await onPhone({ hand: false });
  expect(container.textContent).toContain("Open the Marketplace from Matter on");
  expect(container.querySelector(".marketplace-tile")).toBeNull();
});

test("a row's line says a copy from elsewhere is installed", async () => {
  await onPhone({ own: [{ ...installed, source: { kind: "folder", path: "/quarks/pdf" } }] });
  expect(container.querySelector(".marketplace-tile")?.textContent).toBe(
    "PDFAnother copy is installed.",
  );
});

test("a row opens the quark installed from it", async () => {
  await onPhone({ own: [installed] });
  const act = container.querySelector(".marketplace-tile .marketplace-actions");
  expect(act?.textContent).toBe("Open");
});
