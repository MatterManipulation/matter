import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { DesktopBridge, InstalledQuarkSummary, QuarkReview } from "../../sdk/desktop.ts";
import type { Problem } from "../../sdk/errors.ts";
import type { QuarkChangeResult } from "../../server/quark-changes.ts";
import { unreached } from "./computers.ts";
import { dismissedInstallsAtom, withoutDismissed } from "./facts.ts";
import { asked, request, told } from "./main.ts";
import { matterOn } from "./registry.tsx";

/** Where a quark change was asked, which says why it failed: Settings →
 * Quarks (an install, an accepted review, a review), a quark's switch in its
 * row, or Remove on its page. A quark's own are its installation's: one
 * installed in its place under the same ID has neither its wait nor its
 * failure, nor a late answer to it. */
export type QuarkPlace = "panel" | `enable:${string}` | `remove:${string}`;

/** What the page has asked of Matter's quarks and not heard back, by what it
 * is: `install:folder` and `install:accept` (one install at a time),
 * `enable:<installation>` with where its switch is going,
 * `review:<installation>` and `remove:<installation>`. It outlives the window that asked, so one drawn meanwhile
 * shows it, and the same ask isn't made twice while it waits. */
export const quarkAskedAtom = Atom.keepAlive(
  Atom.make<ReadonlyMap<string, { readonly on?: boolean }>>(new Map()),
);

/** Why the last change asked at each place failed, said there until the
 * next one is asked: kept for a place drawn again after it was asked. */
export const quarkRefusedAtom = Atom.keepAlive(
  Atom.make<ReadonlyMap<QuarkPlace, Problem>>(new Map()),
);

const withEntry = <K, V>(map: ReadonlyMap<K, V>, key: K, value: V) => new Map(map).set(key, value);
const without = <K, V>(map: ReadonlyMap<K, V>, ...keys: K[]) =>
  new Map([...map].filter(([key]) => !keys.includes(key)));

/** `ask`, as the change `key` asked at `place`: nothing while the same waits.
 * It clears the failure said at its place, and Settings → Quarks', as it
 * starts, and says its own there. */
const asking = <A>(
  registry: AtomRegistry.AtomRegistry,
  key: string,
  place: QuarkPlace,
  ask: Effect.Effect<A, Problem>,
  detail: { readonly on?: boolean } = {},
): Effect.Effect<A | undefined, Problem> =>
  Effect.suspend(() =>
    registry.get(quarkAskedAtom).has(key)
      ? Effect.succeed(undefined)
      : Effect.acquireUseRelease(
          Effect.sync(() => {
            registry.update(quarkAskedAtom, (asked) => withEntry(asked, key, detail));
            registry.update(quarkRefusedAtom, (refused) => without(refused, place, "panel"));
          }),
          () =>
            Effect.tapError(told(ask), (problem) =>
              Effect.sync(() =>
                registry.update(quarkRefusedAtom, (refused) => withEntry(refused, place, problem)),
              ),
            ),
          () => Effect.sync(() => registry.update(quarkAskedAtom, (asked) => without(asked, key))),
        ),
  );

/** A change's reply as a request's outcome. A failure the snapshot shows (an
 * install's notice) is shown there, though one like it was dismissed; a
 * cancelled install is what the person asked for. */
const changed =
  (registry: AtomRegistry.AtomRegistry) =>
  (result: QuarkChangeResult | null): Effect.Effect<void, Problem> => {
    if (!result || result.ok) return Effect.void;
    const { failureId } = result;
    if (failureId) {
      registry.update(dismissedInstallsAtom, (before) => withoutDismissed(before, failureId));
      return Effect.void;
    }
    if (result.problem.code === "QUARK_INSTALL_CANCELLED") return Effect.void;
    return Effect.fail(result.problem);
  };

/** A change of `computer`'s quarks, made with its Matter's `quarks`; refused
 * while the page holds no connection to it. */
const quarkRequest = <Args extends readonly unknown[], A>(
  make: (
    quarks: DesktopBridge["quarks"],
    registry: AtomRegistry.AtomRegistry,
  ) => (...args: Args) => Effect.Effect<A, Problem>,
) =>
  Atom.family((computer: string) =>
    request((get) => {
      const quarks = matterOn(get, computer)?.quarks;
      const made = quarks && make(quarks, get.registry);
      return (...args: Args) =>
        made ? made(...args) : Effect.suspend(() => Effect.fail(unreached(get.registry, computer)));
    }),
  );

/** Install from a folder the person picks. */
export const installFolderAtom = quarkRequest(
  (quarks, registry) => () =>
    asking(
      registry,
      "install:folder",
      "panel",
      Effect.flatMap(
        asked(() => quarks.installFolder()),
        changed(registry),
      ),
    ),
);

/** Install what the person reviewed and accepted. */
export const acceptReviewAtom = quarkRequest(
  (quarks, registry) => (review: string) =>
    asking(
      registry,
      "install:accept",
      "panel",
      Effect.flatMap(
        asked(() => quarks.accept(review)),
        changed(registry),
      ),
    ),
);

/** Turns a quark on or off. */
export const setQuarkEnabledAtom = quarkRequest(
  (quarks, registry) => (quark: Pick<InstalledQuarkSummary, "id" | "installation">, on: boolean) =>
    asking(
      registry,
      `enable:${quark.installation}`,
      `enable:${quark.installation}`,
      Effect.flatMap(
        asked(() => quarks.setEnabled(quark.id, on)),
        changed(registry),
      ),
      { on },
    ),
);

/** Removes exactly the installation the person was asked about, with its data when they said so. */
export const removeQuarkAtom = quarkRequest(
  (quarks, registry) =>
    (
      target: Pick<InstalledQuarkSummary, "id" | "installation" | "revision">,
      data: "keep" | "delete",
    ) =>
      asking(
        registry,
        `remove:${target.installation}`,
        `remove:${target.installation}`,
        Effect.flatMap(
          asked(() => quarks.remove(target, { data })),
          changed(registry),
        ),
      ),
);

/** An update's review, for the window that asked to show; none while the
 * same is asked. */
export const prepareUpdateAtom = quarkRequest(
  (quarks, registry) =>
    (
      quark: Pick<InstalledQuarkSummary, "id" | "installation">,
    ): Effect.Effect<QuarkReview | undefined, Problem> =>
      asking(
        registry,
        `review:${quark.installation}`,
        "panel",
        Effect.flatMap(
          asked(() => quarks.prepareUpdate(quark.id)),
          (prepared) =>
            prepared.ok ? Effect.succeed(prepared.review) : Effect.fail(prepared.problem),
        ),
      ),
);
