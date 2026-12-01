/**
 * The item at an index the delta engine's own bookkeeping keeps in range: a
 * piece, a stored value, an index of a validated permutation. Strict JSON has
 * no `undefined`, so a missing item is a broken invariant, never a value.
 */
export function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`Delta engine invariant broken: no item at ${index}`);
  return item;
}
