import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

/** How many drawn views hold each keyed read of a registry, and which reads
 * the last of them let go since: those end what they ran, at once, and run
 * anew for the next view that holds them, the answer before as their last.
 * A read no drawn view ever held (a draw React threw away) is kept by its
 * atom's idle time alone (`READ_KEPT_MS`, `atoms.ts`). */
const held = new WeakMap<
  AtomRegistry.AtomRegistry,
  Map<Atom.Atom<unknown>, { views: number; released: boolean }>
>();

function heldIn(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>) {
  const reads = held.get(registry) ?? new Map();
  held.set(registry, reads);
  const one = reads.get(atom) ?? { views: 0, released: false };
  reads.set(atom, one);
  return one;
}

/** Whether `atom`'s last drawn view let it go: it runs nothing now. */
export const released = (registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>) =>
  held.get(registry)?.get(atom)?.released === true;

/** A drawn view holds `atom`, a keyed read of `registry`, until it answers:
 * one the last view let go reads anew now. Once no drawn view holds it, it
 * ends what it runs at once (its call stopped there), keeping its answer. */
export function heldRead(registry: AtomRegistry.AtomRegistry, atom: Atom.Atom<unknown>) {
  const one = heldIn(registry, atom);
  one.views += 1;
  if (one.released) {
    one.released = false;
    registry.refresh(atom);
  }
  return () => {
    one.views -= 1;
    if (one.views > 0) return;
    one.released = true;
    registry.refresh(atom);
  };
}
