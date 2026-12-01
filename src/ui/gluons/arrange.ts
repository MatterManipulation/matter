import { type GluonRef, gluonKey } from "../../sdk/gluons.ts";

const ownerKey = (gluon: GluonRef) => gluon.quark.installation;

/** The gluons of one quark, as a list draws them together. */
export interface GluonGroup {
  owner: GluonRef["quark"];
  gluons: GluonRef[];
}

/**
 * How a list shows what it holds: one group per quark, in the order the
 * person left them, each holding its gluons in the person's order; a group
 * with something that needs the person rises to the top, and those rows lead
 * their group. `held` is the holder's saved order, kept a quark's gluons
 * together by `added` and the moves.
 */
export function arranged(
  held: readonly GluonRef[],
  needsYou: (gluon: GluonRef) => boolean,
): GluonGroup[] {
  const groups = new Map<string, GluonGroup>();
  for (const gluon of held) {
    const group = groups.get(ownerKey(gluon));
    if (group) group.gluons.push(gluon);
    else groups.set(ownerKey(gluon), { owner: gluon.quark, gluons: [gluon] });
  }
  const urgentFirst = <T>(items: readonly T[], urgent: (item: T) => boolean) => [
    ...items.filter(urgent),
    ...items.filter((item) => !urgent(item)),
  ];
  return urgentFirst(
    [...groups.values()].map((group) => ({
      owner: group.owner,
      gluons: urgentFirst(group.gluons, needsYou),
    })),
    (group) => group.gluons.some(needsYou),
  );
}

/** `held` with each of `adding` it doesn't hold yet at the top of its quark's
 * group, or, for a quark it holds nothing of, in a new group at the top. */
export function added(held: readonly GluonRef[], adding: readonly GluonRef[]): GluonRef[] {
  let next = [...held];
  for (const gluon of adding) {
    if (next.some((each) => gluonKey(each) === gluonKey(gluon))) continue;
    const first = next.findIndex((each) => ownerKey(each) === ownerKey(gluon));
    next = first === -1 ? [gluon, ...next] : [...next.slice(0, first), gluon, ...next.slice(first)];
  }
  return next;
}

/** `held` without `gluon`, and where it was, for putting it back. */
export function removed(
  held: readonly GluonRef[],
  gluon: GluonRef,
): { held: GluonRef[]; at: number } {
  const at = held.findIndex((each) => gluonKey(each) === gluonKey(gluon));
  return at === -1
    ? { held: [...held], at }
    : { held: [...held.slice(0, at), ...held.slice(at + 1)], at };
}

/** `gluon` back where it was removed from, unless the list holds it again
 * meanwhile; in a list that changed since, as near there as keeps each
 * quark's gluons together. */
export function restored(held: readonly GluonRef[], gluon: GluonRef, at: number): GluonRef[] {
  if (held.some((each) => gluonKey(each) === gluonKey(gluon))) return [...held];
  const near = Math.max(0, Math.min(at, held.length));
  return together([...held.slice(0, near), gluon, ...held.slice(near)]);
}

/** Each quark's gluons together, the quarks in the order they first show. */
function together(list: readonly GluonRef[]): GluonRef[] {
  const owners: string[] = [];
  for (const gluon of list) if (!owners.includes(ownerKey(gluon))) owners.push(ownerKey(gluon));
  return owners.flatMap((owner) => list.filter((gluon) => ownerKey(gluon) === owner));
}

/** `items` with `moving` in the place of `onto`: moved down, it lands after
 * it; moved up, before it. Unchanged unless both are among them. */
function placed<T>(items: readonly T[], moving: T, onto: T): T[] {
  const from = items.indexOf(moving);
  const to = items.indexOf(onto);
  if (from === -1 || to === -1) return [...items];
  const rest = items.filter((_, at) => at !== from);
  rest.splice(to, 0, moving);
  return rest;
}

/** `held` with `gluon` dropped on `onto`, another of its own quark's gluons,
 * which it takes the place of; a move never leaves its group. */
export function movedWithin(
  held: readonly GluonRef[],
  gluon: GluonRef,
  onto: GluonRef,
): GluonRef[] {
  const mine = (each: GluonRef) => ownerKey(each) === ownerKey(gluon);
  const own = held.filter(mine);
  const order = placed(own.map(gluonKey), gluonKey(gluon), gluonKey(onto));
  const slots = order.map((key) => own.find((each) => gluonKey(each) === key)).values();
  // The group keeps its places in the list; only its order within them changes.
  return held.map((each) => (mine(each) ? (slots.next().value ?? each) : each));
}
