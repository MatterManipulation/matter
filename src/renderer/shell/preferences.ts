import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Semaphore from "effect/Semaphore";
import type { Problem } from "../../sdk/errors.ts";
import type { Preferences, PreferencesSnapshot } from "../../sdk/preferences.ts";
import { unreached } from "./computers.ts";
import { asked, request, saying } from "./main.ts";
import { deviceOfPage, matterBridgeAtom } from "./registry.tsx";

/** One half of the preferences as main keeps it (`DesktopBridge.viewPreferences`,
 * `agentPreferences`). */
interface Half<P extends Preferences> {
  readonly snapshot: PreferencesSnapshot<P>;
  save(preferences: P): Promise<void>;
  restoreDefaults(): Promise<PreferencesSnapshot<P>>;
  onChange(listener: (snapshot: PreferencesSnapshot<P>) => void): () => void;
}

/**
 * One half of the preferences, by where it is kept (`of`): as main last kept
 * it, the change on its way laid over it, and its own save and reset. Main
 * tells every page what it kept, this one's own saves too. A half with no
 * one to keep it (a computer not connected) reads as none, as one main can't
 * read does, and a change of it is refused in its words (`away`): no other
 * computer's is written.
 */
function preferencesHalf<Key, P extends Preferences>(
  of: (key: Key) => (get: Atom.AtomContext) => Half<P> | undefined,
  /** Why a change of a half with no one to keep it is refused. */
  away: (registry: AtomRegistry.AtomRegistry, key: Key) => Problem,
) {
  const kept = Atom.family((key: Key) =>
    Atom.keepAlive(
      Atom.readable((get): PreferencesSnapshot<P> | undefined => {
        const half = of(key)(get);
        if (!half) return undefined;
        get.addFinalizer(half.onChange((value) => get.setSelf(value)));
        return half.snapshot;
      }),
    ),
  );
  /** The change on its way to main. */
  const changing = Atom.family((_key: Key) => Atom.keepAlive(Atom.make<P | undefined>(undefined)));
  /** The half as it shows: the change on its way, else what main kept; none
   * while main can't read it. */
  const shown = Atom.family((key: Key) =>
    Atom.make((get) => {
      const now = get(kept(key));
      return now?.ok ? (get(changing(key)) ?? now.preferences) : undefined;
    }),
  );
  /** Keeps a change, Settings' and every other writer's alike: shown at once,
   * saved after the changes before it. One main refuses is said, and what
   * shows goes back to what main last kept, unless a newer change shows. A
   * half main can't read takes none: Restore defaults writes it anew. */
  const keep = Atom.family((key: Key) =>
    request((get) => {
      const half = of(key)(get);
      const { registry } = get;
      const lane = Semaphore.makeUnsafe(1);
      return (next: P) =>
        Effect.suspend(() => {
          if (!half)
            return Effect.fail(away(registry, key)).pipe(
              saying((problem) => `That setting was not saved: ${problem.message}`),
            );
          if (!registry.get(kept(key))?.ok) return Effect.void;
          registry.set(changing(key), next);
          return asked(() => half.save(next)).pipe(
            Semaphore.withPermit(lane),
            saying((problem) => `That setting was not saved: ${problem.message}`),
            Effect.ensuring(
              Effect.sync(() => {
                if (registry.get(changing(key)) === next) registry.set(changing(key), undefined);
              }),
            ),
          );
        });
    }),
  );
  /** Writes the defaults over the half, as the person chose in Restore
   * defaults: what main then holds shows. */
  const restore = Atom.family((key: Key) =>
    request((get) => {
      const half = of(key)(get);
      const { registry } = get;
      return () =>
        (half ? asked(() => half.restoreDefaults()) : Effect.fail(away(registry, key))).pipe(
          saying((problem) => problem.message),
        );
    }),
  );
  return { shown, keep, restore };
}

/** The view's half: the device's, however many computers it reaches. */
const view = preferencesHalf(
  (_device: "device") => (get) => deviceOfPage(get).viewPreferences,
  // The device is always there to keep its own.
  () => ({ message: "That setting can't be kept here." }),
);
/** How the person reads and drives Matter on this device; none while main can't read it. */
export const viewPreferencesAtom = view.shown("device");
export const keepViewPreferencesAtom = view.keep("device");
export const restoreViewPreferencesAtom = view.restore("device");

/** The computer's half: each computer's own, which its agents read there. */
const agents = preferencesHalf(
  (computer: string) => (get) => get(matterBridgeAtom(computer))?.agentPreferences,
  unreached,
);
/** What `computer`'s agents start and carry on with; none while it can't be read. */
export const agentPreferencesAtom = (computer: string) => agents.shown(computer);
export const keepAgentPreferencesAtom = (computer: string) => agents.keep(computer);
export const restoreAgentPreferencesAtom = (computer: string) => agents.restore(computer);
