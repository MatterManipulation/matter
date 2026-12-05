// @vitest-environment jsdom

import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type { WindowLocation } from "@matter/ui/host";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test } from "vitest";
import { framedQuarksAtom } from "../src/renderer/shell/matter-state.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { SHOWN_NOW } from "../src/renderer/shell/settings.ts";
import { usePersonOpens } from "../src/renderer/use-person-opens.ts";
import { openQuark, windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { navigated, started, type WindowArea } from "../src/renderer/window-area.ts";
import type { OpenRequest, planOpen } from "../src/renderer/window-requests.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

/** A quark whose window shows its rounds, and a round's proposals. */
const review: QuarkDescriptor = {
  manifest: {
    id: "review",
    title: "Review",
    version: "1.0.0",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    renderer: "ui.js",
    window: { width: 600, height: 400 },
    views: {
      rounds: { title: "Rounds", params: {} },
      round: { title: "Round", params: {} },
    },
    description: "Reviews.",
    operations: [],
  },
  installation: "review",
  revision: "r1",
  enabled: true,
  status: "ready",
  run: "none",
  source: { kind: "folder", path: "/quarks/review" },
  rendererUrl: "app://matter/quarks/review/ui.js",
};
const roundOne = { view: "round", params: { round: "one" } };
const roundTwo = { view: "round", params: { round: "two" } };

/** A card's or a held item's Open, as the person presses it in a conversation
 * on this computer, with the window area as `area`. Answers the area after. */
async function openFromCard(area: WindowArea, at?: WindowLocation) {
  const state: MatterState = {
    quarks: [review],
    permissions: { installations: {}, seeWindows: true },
    hostStatus: "ready",
  };
  let registry: AtomRegistry.AtomRegistry | undefined;
  let opens: ReturnType<typeof usePersonOpens> | undefined;
  function Page() {
    const page = useContext(RegistryContext);
    registry = page;
    // The quarks as main says them, so the page knows the quark's windows.
    useAtomValue(framedQuarksAtom);
    opens = usePersonOpens({
      registry: page,
      windows: {
        openWindow() {},
        openQuarkWindow: (request: OpenRequest, plan?: typeof planOpen) =>
          openQuark(page, request, plan),
      } as unknown as Parameters<typeof usePersonOpens>[0]["windows"],
      atHere: SHOWN_NOW,
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  onTestFinished(() => act(() => root.unmount()));
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={desktopBridge({ state: () => Promise.resolve(state) })}
        starting={[[windowAreaAtom, area]]}
      >
        <Page />
      </ShellAtoms>,
    ),
  );
  await act(async () => opens?.openOn("review", HERE, at));
  if (!registry) throw new Error("The page didn't draw");
  return registry.get(windowAreaAtom);
}

test("Open on a card brings the quark's open window to the card's item rather than opening a second one", async () => {
  const atOne = navigated(started([quarkWindow("review")]), "quark:review", roundOne);
  const after = await openFromCard(atOne, roundTwo);
  expect(after.open).toEqual(["quark:review"]);
  expect(after.places["quark:review"]).toEqual(roundTwo);
  expect(after.active).toBe("quark:review");
});

test("Open on a card with no place of its own brings forward the quark's window wherever it is", async () => {
  // The window shows a round, not the quark's first view.
  const atOne = navigated(started([quarkWindow("review")]), "quark:review", roundOne);
  const after = await openFromCard(atOne);
  expect(after.open).toEqual(["quark:review"]);
  expect(after.places["quark:review"]).toEqual(roundOne);
});

test("Open on a card opens the quark's window at the item when none of its windows shows", async () => {
  const after = await openFromCard(started([]), roundTwo);
  expect(after.open).toEqual(["quark:review"]);
  expect(after.places["quark:review"]).toEqual(roundTwo);
});
