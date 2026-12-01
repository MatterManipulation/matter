// The phone's page reaching its computers: no socket of its own, each
// computer by its own ticket on a door served at 127.0.0.1, as its native half
// buys them. It waits on events alone: what the registry says next.
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, onTestFinished, test, vi } from "vitest";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import {
  adoptedLookAtom,
  savedAppearanceAtom,
  themeCatalogueAtom,
} from "../src/renderer/shell/appearance.ts";
import { factsAtom, reachersAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import {
  type AppearanceSnapshot,
  DEFAULT_APPEARANCE,
  resolveTheme,
} from "../src/sdk/appearance.ts";
import {
  computerNamed,
  DUSK,
  pageStorage,
  refusing,
  scriptedPhone,
  servedComputer,
} from "./phone-fixture.ts";

const STUDIO = computerNamed("studio", 1);
const MINI = computerNamed("mini", 2);
const TOWER = computerNamed("tower", 3);
const ATTIC = computerNamed("attic", 4);
const CELLAR = computerNamed("cellar", 6);
const studiosLook: AppearanceSnapshot = {
  appearance: { ...DEFAULT_APPEARANCE, theme: DUSK.id, density: "compact", shape: "square" },
  themes: [DUSK],
  notices: [],
};

/** A page in front, as reaching asks it: shown, focused, hearing no change. */
function inFront() {
  const quiet = { addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal("document", { ...quiet, visibilityState: "visible", hasFocus: () => true });
  vi.stubGlobal("window", quiet);
  onTestFinished(() => void vi.unstubAllGlobals());
}

/** Resolves once `atom` holds what `holds` says, as the registry tells it. */
const until = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  holds: (value: A) => boolean,
) =>
  new Promise<A>((done) => {
    let held = false;
    const stop = registry.subscribe(
      atom,
      (value) => {
        if (held || !holds(value)) return;
        held = true;
        done(value);
      },
      { immediate: true },
    );
    onTestFinished(stop);
  });

test("each computer joins by its own ticket, where each stands told apart; the first's look is copied once, and its theme stays painted with it away", async () => {
  inFront();
  const studio = await servedComputer(STUDIO, studiosLook);
  const tower = await servedComputer(TOWER, undefined, "another-build");
  // Paired with one computer, at whose address another Matter answers now.
  const someoneElse = await servedComputer(computerNamed("cellar", 9));
  const phone = scriptedPhone([
    studio,
    tower,
    refusing(MINI, "COMPUTER_UNPAIRED"),
    refusing(ATTIC, "COMPUTER_UNREACHABLE"),
    { ...someoneElse, computer: CELLAR },
  ]);
  const storage = pageStorage();
  const registry = AtomRegistry.make({
    initialValues: [[deviceAtom, phoneDevice(phone.bridge, storage)]],
  });
  onTestFinished(registry.mount(reachersAtom));
  onTestFinished(registry.mount(adoptedLookAtom));
  onTestFinished(registry.mount(themeCatalogueAtom));
  await until(
    registry,
    factsAtom,
    (now) =>
      now[STUDIO.id]?.reach?.kind === "connected" &&
      now[TOWER.id]?.reach?.kind === "outdated" &&
      now[MINI.id]?.reach?.kind === "unpaired" &&
      now[ATTIC.id]?.reach?.kind === "unreachable" &&
      now[CELLAR.id]?.reach?.kind === "another",
  );
  expect(registry.get(connectionsAtom).all.map((each) => each.computer.name)).toEqual(["studio"]);
  expect(registry.get(connectionsAtom).here).toBeNull();
  // Studio's look, copied as it connected: its quark's theme, palette and all.
  const look = await until(registry, savedAppearanceAtom, (now) => now.theme === DUSK.id);
  expect(look).toMatchObject({
    density: "compact",
    shape: "square",
    backdrop: DEFAULT_APPEARANCE.backdrop,
  });
  // Studio away: the page holds it, away, and its theme still paints, kept on the phone.
  await studio.close();
  await until(registry, connectionsAtom, (now) => now.all[0]?.state.kind === "away");
  expect(resolveTheme(registry.get(themeCatalogueAtom), DUSK.id)).toEqual({
    theme: DUSK,
    missing: false,
  });
  // A computer added later with a look of its own copies nothing over it,
  // and offers its quark's theme while it is connected.
  const dawn = { ...DUSK, id: "appearance/dawn", name: "Dawn" };
  const mac = await servedComputer(computerNamed("mac", 5), {
    appearance: { ...DEFAULT_APPEARANCE, theme: dawn.id, shape: "rounded" },
    themes: [dawn],
    notices: [],
  });
  phone.change([mac]);
  await until(
    registry,
    connectionsAtom,
    (now) => now.all.length === 1 && now.all[0]?.computer.name === "mac",
  );
  expect(registry.get(savedAppearanceAtom)).toMatchObject({ theme: DUSK.id, shape: "square" });
  expect(registry.get(themeCatalogueAtom).themes.map((theme) => theme.id)).toEqual([
    DUSK.id,
    "tokyo-night",
    dawn.id,
  ]);
  // Away, it still offers what it last said; removed here, it offers nothing.
  await mac.close();
  await until(registry, connectionsAtom, (now) => now.all[0]?.state.kind === "away");
  expect(registry.get(themeCatalogueAtom).themes.map((theme) => theme.id)).toContain(dawn.id);
  phone.change([]);
  await until(registry, connectionsAtom, (now) => now.all.length === 0);
  expect(registry.get(themeCatalogueAtom).themes.map((theme) => theme.id)).toEqual([
    DUSK.id,
    "tokyo-night",
  ]);
  // Ended while the page is still in front: each reach stops with it.
  registry.dispose();
});
