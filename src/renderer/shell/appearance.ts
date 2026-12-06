import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { toast } from "sonner";
import {
  type Appearance,
  type AppearanceSnapshot,
  resolveTheme,
  type ThemeCatalogue,
  type ThemeRecord,
  type Themes,
} from "../../sdk/appearance.ts";
import type { QuarkDescriptor } from "../../sdk/contracts.ts";
import { problemOf } from "../../sdk/errors.ts";
import { keptCatalogue } from "../appearance.ts";
import { addedAtom } from "./computers.ts";
import { asked, request, saying, settled, started } from "./main.ts";
import { saidQuarksAtom } from "./matter-state.ts";
import { connectionsAtom, deviceOfPage, matterOn } from "./registry.tsx";

/** The look and themes as the device last kept them: it tells every page
 * what it kept, this one's own saves too. */
const snapshotAtom = started((get) => {
  const { snapshot, onChange } = deviceOfPage(get).appearance;
  return { snapshot, subscribe: onChange };
});

/** A computer's look and themes, while the page holds it. */
const computerLookAtom = Atom.family((computer: string) =>
  Atom.readable((get): AppearanceSnapshot | undefined => {
    const appearance = matterOn(get, computer)?.appearance;
    if (!appearance) return undefined;
    get.addFinalizer(appearance.onChange((value) => get.setSelf(value)));
    return appearance.snapshot;
  }),
);

/** What a device that keeps its theme's palette can paint from: its own
 * themes, then each connected computer's quarks' that it hasn't, while that
 * computer is connected. A device that keeps an ID paints from its own
 * computer's alone, which are its own already. */
const offeredAtom = Atom.readable((get): ThemeCatalogue => {
  const own = get(snapshotAtom);
  if (deviceOfPage(get).appearance.keeps === "id") return own;
  const seen = new Set(own.themes.map((theme) => theme.id));
  const offered: ThemeRecord[] = [];
  for (const { computer } of get(connectionsAtom).all)
    for (const theme of get(computerLookAtom(computer.id))?.themes ?? [])
      if (theme.source === "quark" && !seen.has(theme.id)) {
        seen.add(theme.id);
        offered.push(theme);
      }
  const themes: Themes = [...own.themes, ...offered];
  return { themes, notices: own.notices };
});
/** The quarks the page draws its backgrounds from: its own computer's; on a
 * page with none, those of every computer it holds, the connected ones first,
 * each in the page's order. `awaited`: a computer it reaches isn't connected,
 * or none is known yet, so one may have a background these don't. */
export const backgroundQuarksAtom = Atom.make(
  (get): { readonly quarks: readonly QuarkDescriptor[]; readonly awaited: boolean } => {
    const { here, all } = get(connectionsAtom);
    const said = get(saidQuarksAtom);
    if (here) return { quarks: said.get(here.computer.id) ?? [], awaited: false };
    const live = all.filter(({ state }) => state.kind === "live");
    const away = all.filter(({ state }) => state.kind !== "live");
    const heard = new Set(live.map(({ computer }) => computer.id).filter((id) => said.has(id)));
    const reached = get(addedAtom).filter(({ off }) => !off);
    return {
      quarks: [...live, ...away].flatMap(({ computer }) => said.get(computer.id) ?? []),
      awaited: reached.length === 0 || reached.some(({ id }) => !heard.has(id)),
    };
  },
);
/** The look on its way to main. */
const changingAtom = Atom.keepAlive(Atom.make<Appearance | undefined>(undefined));

/** The chosen look: the one on its way, else what main kept, which shows
 * again when a save is refused. */
export const savedAppearanceAtom = Atom.make(
  (get) => get(changingAtom) ?? get(snapshotAtom).appearance,
);

/** Main's theme catalogue, which installed quarks change while Matter runs:
 * a theme that reads the same stays the same object (`keptCatalogue`). */
export const themeCatalogueAtom = Atom.keepAlive(
  Atom.readable((get): ThemeCatalogue => {
    const snapshot = get(offeredAtom);
    return Option.match(get.self<ThemeCatalogue>(), {
      onNone: () => snapshot,
      onSome: (previous) => keptCatalogue(previous, snapshot),
    });
  }),
);

const notSaved = saying((problem) => `Appearance was not saved: ${problem.message}`);

/** How long a slider rests before its look is saved. */
const REST = "300 millis";

/** How many looks the person has asked for. */
const turnAtom = Atom.keepAlive(Atom.make(0));

/** How the page's device keeps a look: by its theme's ID, or with the
 * theme it is painted with, as the catalogue shows it now. */
const keeperOf = (get: Atom.AtomContext): ((next: Appearance) => Promise<void>) => {
  const look = deviceOfPage(get).appearance;
  if (look.keeps === "id") return (next) => look.save(next);
  const { registry } = get;
  return (next) => {
    const catalogue = registry.get(themeCatalogueAtom);
    const { theme } = resolveTheme(catalogue, next.theme);
    const other = catalogue.themes.find((each) => each.id === next.otherTheme);
    return look.save({ ...next, theme: theme.id }, theme, other);
  };
};

/** Saves the look shown at `turn`. One the device refuses is said, and what
 * shows goes back to the look it last kept, unless a newer one shows. */
const saved = (
  registry: AtomRegistry.AtomRegistry,
  keep: (next: Appearance) => Promise<void>,
  next: Appearance,
  turn: number,
) =>
  asked(() => keep(next)).pipe(
    notSaved,
    Effect.ensuring(
      Effect.sync(() => {
        if (registry.get(turnAtom) === turn) registry.set(changingAtom, undefined);
      }),
    ),
  );

/** Shows a look at once; answers its turn among the looks asked for. */
const shown = (registry: AtomRegistry.AtomRegistry, next: Appearance): number => {
  registry.set(changingAtom, next);
  registry.update(turnAtom, (turn) => turn + 1);
  return registry.get(turnAtom);
};

/** A slider's drag: each step shows at once, and the look is saved once the
 * drag rests on it. A step followed by a newer local change saves nothing. */
export const dragAppearanceAtom = request((get) => {
  const keep = keeperOf(get);
  const { registry } = get;
  return (next: Appearance) =>
    Effect.sync(() => shown(registry, next)).pipe(
      Effect.tap(() => Effect.sleep(REST)),
      Effect.flatMap((turn) =>
        registry.get(turnAtom) === turn ? saved(registry, keep, next, turn) : Effect.void,
      ),
    );
});

/** Keeps a look: shown at once and saved now, in place of a drag's save
 * still waiting. A save main refused is also said where the person is. */
export const keepAppearanceAtom = request((get) => {
  const keep = keeperOf(get);
  const { registry } = get;
  return (next: Appearance) =>
    Effect.suspend(() => saved(registry, keep, next, shown(registry, next)));
});

/**
 * Each look an agent chose for the page's computer, said as it comes, for
 * the page's life, where the device paints that computer's look: its Undo
 * keeps the look from before that change, so each toast's goes back one.
 * A device that keeps its own look heard of none of it.
 */
export const agentLooksAtom = Atom.make((get) => {
  const look = deviceOfPage(get).appearance;
  if (look.keeps !== "id") return;
  const keep = get(keepAppearanceAtom);
  get.addFinalizer(
    look.onAgentChange((before) =>
      toast("Look changed", {
        action: { label: "Undo", onClick: () => void settled(keep(before)) },
      }),
    ),
  );
});

/**
 * The look a device that keeps its own takes from the first computer it
 * connects to, mounted for the page's life: a copy of that computer's
 * (`adopt`), once and never again, so the first open after pairing is the
 * person's Matter. A device that keeps an ID is its computer's look already.
 */
export const adoptedLookAtom = Atom.make((get) => {
  const look = deviceOfPage(get).appearance;
  if (look.keeps === "id") return;
  const { registry } = get;
  const adopt = ({ all }: { all: readonly { computer: { id: string } }[] }) => {
    const first = all[0] && registry.get(computerLookAtom(all[0].computer.id));
    if (!first) return;
    const { theme } = resolveTheme(first, first.appearance.theme);
    // Not kept: Matter's own look shows, said once however often it is tried.
    look
      .adopt(first.appearance, theme)
      .catch((cause: unknown) =>
        toast.error(`Your look wasn't copied: ${problemOf(cause).message}`, { id: "look-copied" }),
      );
  };
  get.addFinalizer(registry.subscribe(connectionsAtom, adopt, { immediate: true }));
});
