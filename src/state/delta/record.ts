// `changed` is adapted from Chord (MIT, © Earendil Works): @earendil-works/chord 1.0.4, src/delta/tracker.ts
// Records one change to an immutable JSON value: `mutate` edits a draft, and
// what it did comes back as the next value and the operations that make it.
import {
  type JsonValue,
  type NonEmptyPath,
  type Op,
  overlap,
  type Path,
  RESERVED_SEGMENTS,
  type Seg,
} from "./index.ts";
import { copyJson } from "./json.ts";

type List = JsonValue[];
type Fields = { [key: string]: JsonValue };
type Container = List | Fields;

/** What one change holds while its draft is open. */
interface Change {
  open: boolean;
  /** Each container a draft was made of: the base's own, or a placed copy. A
   * container is in one place or none, so this names it through any move. */
  readonly drafts: Map<Container, Draft>;
  /** The copies placed in the base's containers, the change's own to edit. */
  readonly placed: Set<JsonValue>;
}

/** More operations than this under one container send that container whole. */
const MOST_OPERATIONS = 4_096;
const OVERLAP_SCAN = 65_536;
/** A native call takes its arguments on the stack, so more than this join as lists. */
const MOST_ARGUMENTS = 10_000;
/** Reads the draft behind its proxy. */
const DRAFT = Symbol("matter.delta.draft");
/** Every proxy's target: traps answer for it, and what would change it throws. */
const FIELDS: Container = {};
const LIST: Container = [];

const FIELD = { writable: true, enumerable: true, configurable: true };
const isContainer = (value: unknown): value is Container =>
  typeof value === "object" && value !== null;

/** A container's own copy, with an own `__proto__` a field like any other. */
function copied<C extends Container>(container: C): C {
  if (Array.isArray(container)) return container.slice() as C;
  return (
    Object.getPrototypeOf(container) === null ? { __proto__: null, ...container } : { ...container }
  ) as C;
}

function equal(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true;
  if (!isContainer(left) || !isContainer(right) || Array.isArray(left) !== Array.isArray(right))
    return false;
  const keys = Object.keys(left);
  const same = (key: string) =>
    Object.hasOwn(right, key) &&
    equal((left as Fields)[key] as JsonValue, (right as Fields)[key] as JsonValue);
  return keys.length === Object.keys(right).length && keys.every(same);
}

/** Says `key` now holds `after`, or answers false where it holds the same. */
function changed(
  path: Path,
  key: Seg,
  before: JsonValue | undefined,
  after: JsonValue,
  ops: Op[],
): boolean {
  if (before !== undefined && equal(before, after)) return false;
  const at = [...path, key] as unknown as NonEmptyPath;
  if (typeof before === "string" && typeof after === "string") {
    // Slice and compare stay on V8's rope fast path; startsWith scans the whole prefix.
    if (after.length > before.length && after.slice(0, before.length) === before) {
      ops.push(["a", at, after.slice(before.length)]);
      return true;
    }
    const shared = overlap(before, after, OVERLAP_SCAN);
    if (shared > 0) {
      ops.push(["t", at, before.length - shared]);
      if (after.length > shared) ops.push(["a", at, after.slice(shared)]);
      return true;
    }
  }
  ops.push(["s", at, after]);
  return true;
}

/** One container as a change sees it, and its proxy's traps. */
class Draft implements ProxyHandler<Container> {
  readonly proxy: Container;
  readonly #change: Change;
  readonly #base: Container;
  readonly #parent: Draft | undefined;
  /** Where its parent held it when it was read. A list may have moved it since. */
  readonly #key: string;
  readonly #placed: boolean;
  /** What edits go to: the base's copy, from its first edit, or a placed copy itself. */
  #copy: Container | undefined;
  /** Once a list's entries moved: each one's index in the base, or -1 where placed.
   * Until then an entry is at its own index, and any past the base's end is placed. */
  #from: number[] | undefined;
  /** The base's fields ever deleted: one set again comes last. */
  #deleted: Set<string> | undefined;
  #overwritten = false;
  #edited = false;
  readonly #editedInside: Draft[] = [];

  constructor(change: Change, base: Container, parent?: Draft, key = "", placed = false) {
    this.#change = change;
    this.#base = base;
    this.#parent = parent;
    this.#key = key;
    this.#placed = placed;
    if (placed) this.#copy = base;
    this.proxy = new Proxy(Array.isArray(base) ? LIST : FIELDS, this);
    change.drafts.set(base, this);
  }

  static {
    const refuse = () => {
      throw new TypeError("A draft's fields are only read, assigned and deleted");
    };
    const refused = { defineProperty: refuse, preventExtensions: refuse, setPrototypeOf: refuse };
    Object.assign(Draft.prototype, refused);
  }

  get(_: Container, key: string | symbol): unknown {
    if (key === DRAFT) return this;
    // A promise asks what it resolves with, and a draft may outlive its change.
    if (key === "then" && !this.#change.open) return undefined;
    const now = this.#now();
    if (Object.hasOwn(now, key)) return this.#shown((now as Fields)[key as string], key as string);
    if (Array.isArray(now) && Object.hasOwn(LIST_METHODS, key))
      return LIST_METHODS[key as keyof typeof LIST_METHODS];
    return Reflect.get(now, key, this.proxy);
  }

  set(_: Container, key: string | symbol, value: unknown): boolean {
    const now = this.#now();
    if (typeof key === "symbol") throw new TypeError("A draft holds no symbol keys");
    if (!Array.isArray(now) && value === undefined) return this.deleteProperty(_, key);
    if (key === "length" && Array.isArray(now)) this.#resize(Number(value));
    else if (!Array.isArray(now) || Object.hasOwn(now, key)) this.#put(key, value);
    else if (key === String(now.length)) this.splice(now.length, 0, [value]);
    else throw new TypeError("A draft's list holds no holes, and no field but its length");
    return true;
  }

  deleteProperty(_: Container, key: string | symbol): boolean {
    const now = this.#now();
    if (!Object.hasOwn(now, key)) return true;
    if (Array.isArray(now)) throw new TypeError("A draft's list can't contain holes");
    delete (this.#edit() as Fields)[key as string];
    if (Object.hasOwn(this.#base, key)) {
      this.#deleted ??= new Set();
      this.#deleted.add(key as string);
    }
    return true;
  }

  has(_: Container, key: string | symbol): boolean {
    return key in this.#now();
  }

  ownKeys(): (string | symbol)[] {
    return Reflect.ownKeys(this.#now());
  }

  getPrototypeOf(): object | null {
    return Object.getPrototypeOf(this.#now());
  }

  getOwnPropertyDescriptor(_: Container, key: string | symbol): PropertyDescriptor | undefined {
    const now = this.#now();
    if (!Object.hasOwn(now, key)) return undefined;
    const value = this.#shown((now as Fields)[key as string], key as string);
    if (Array.isArray(now) && key === "length") return { value, writable: true };
    return { ...FIELD, value };
  }

  #now(): Container {
    if (!this.#change.open) throw new TypeError("A settled draft can't be used");
    return this.#copy ?? this.#base;
  }

  /** A value as a draft's reader sees it: a container is a draft. */
  #shown(value: JsonValue | undefined, key: string): unknown {
    if (!isContainer(value)) return value;
    const { drafts, placed } = this.#change;
    const owned = this.#placed || placed.has(value);
    return (drafts.get(value) ?? new Draft(this.#change, value, this, key, owned)).proxy;
  }

  /** What an edit goes to. A placed copy is sent with its placement, so only the
   * base's own containers are kept track of. */
  #edit(): Container {
    this.#now();
    for (let draft: Draft = this; !draft.#edited && !draft.#placed; draft = draft.#parent) {
      draft.#edited = true;
      if (!draft.#parent) break;
      draft.#parent.#editedInside.push(draft);
    }
    this.#copy ??= copied(this.#base);
    return this.#copy;
  }

  #place(value: unknown): JsonValue {
    const placed = copyJson(value);
    if (!this.#placed && isContainer(placed)) this.#change.placed.add(placed);
    return placed;
  }

  #put(key: string, value: unknown): void {
    const placed = this.#place(value);
    const now = this.#now() as Fields;
    // A new field is defined, past any inherited setter.
    if (!Object.hasOwn(now, key))
      Object.defineProperty(this.#edit(), key, { ...FIELD, value: placed });
    else if (now[key] !== placed) (this.#edit() as Fields)[key] = placed;
  }

  #resize(length: number): void {
    const { length: now } = this.#now() as List;
    if (length >>> 0 !== length) throw new RangeError("Invalid array length");
    this.splice(Math.min(length, now), now, new Array(Math.max(0, length - now)).fill(null));
  }

  /** Before a list's entries move. */
  #moving(): number[] | undefined {
    if (this.#from || this.#placed) return this.#from;
    const { length } = this.#base as List;
    this.#from = indices((this.#edit() as List).length);
    for (let at = length; at < this.#from.length; at++) this.#from[at] = -1;
    return this.#from;
  }

  splice(start: number, remove: number, items: readonly unknown[]): unknown[] {
    const placed = items.map((item) => this.#place(item));
    const list = this.#edit() as List;
    const removed = list
      .slice(start, start + remove)
      .map((item, offset) => this.#shown(item, String(start + offset)));
    const from = start < list.length ? this.#moving() : this.#from;
    splice(list, start, remove, placed);
    if (from) splice(from, start, remove, new Array<number>(placed.length).fill(-1));
    return removed;
  }

  /** Puts its entries in the order `arrange` gives their indices. What a comparator
   * did to the list meanwhile is lost. */
  order(arrange: (order: number[], shown: (index: number) => unknown) => number[]): Container {
    const list = (this.#edit() as List).slice();
    const from = this.#moving()?.slice();
    const order = arrange(indices(list.length), (at) => this.#shown(list[at], String(at)));
    const now = this.#edit() as List;
    const sorted = order.map((at) => list[at] as JsonValue);
    splice(now, 0, now.length, sorted);
    if (from) this.#from = order.map((at) => from[at] as number);
    return this.proxy;
  }

  /** `fill` and `copyWithin`: each entry they write is a copy, and the list is sent whole. */
  overwrite(start: number, items: readonly unknown[]): Container {
    const placed = items.map((item) => this.#place(item));
    const list = this.#edit() as List;
    for (const [offset, item] of placed.entries()) list[start + offset] = item;
    this.#overwritten = true;
    return this.proxy;
  }

  /** The value this container ends as, its operations added to `ops`. One that
   * ends as it began is the base's own. */
  finish(path: Path, ops: Op[]): Container {
    const base = this.#base;
    const start = ops.length;
    let value = this.#copy;
    let whole = false;
    // Found before an equal value is put back, so one replaced by it stays out.
    const inside = this.#inside();
    if (Array.isArray(value)) this.#finishList(base as List, value, path, ops);
    else if (value) whole = this.#finishFields(base as Fields, value, path, ops);
    for (const [draft, key] of inside) {
      const before = ops.length;
      const after = draft.finish([...path, key], ops);
      if (ops.length === before) continue;
      value ??= copied(base);
      (value as Fields)[key] = after;
      // No path may reach a reserved field, so what holds it is sent instead.
      whole ||= RESERVED_SEGMENTS.has(key as string);
    }
    if (!value || (this.#overwritten ? equal(base, value) : ops.length === start)) {
      ops.length = start;
      return base;
    }
    if (whole || this.#overwritten || ops.length - start > MOST_OPERATIONS) {
      ops.length = start;
      ops.push(path.length ? ["s", path as NonEmptyPath, value] : ["r", value]);
    }
    return value;
  }

  /** The edited drafts this container still holds, each with where. */
  #inside(): [Draft, Seg][] {
    const now = this.#copy ?? this.#base;
    let places: Map<JsonValue, number> | undefined;
    const held: [Draft, Seg][] = [];
    for (const draft of this.#editedInside) {
      let key: Seg | undefined = Array.isArray(now) ? Number(draft.#key) : draft.#key;
      if ((now as Fields)[key] !== draft.#base) {
        if (Array.isArray(now)) places ??= new Map(now.map((item, index) => [item, index]));
        key = places?.get(draft.#base);
      }
      if (key !== undefined) held.push([draft, key]);
    }
    return held;
  }

  /** Answers whether a reserved field changed. */
  #finishFields(base: Fields, value: Fields, path: Path, ops: Op[]): boolean {
    const deleted = this.#deleted;
    let reserved = false;
    for (const key of deleted ?? []) {
      ops.push(["d", [...path, key] as unknown as NonEmptyPath]);
      reserved ||= RESERVED_SEGMENTS.has(key);
    }
    for (const [key, after] of Object.entries(value)) {
      const before = Object.hasOwn(base, key) && !deleted?.has(key) ? base[key] : undefined;
      if (before === after) continue;
      if (changed(path, key, before, after, ops)) reserved ||= RESERVED_SEGMENTS.has(key);
      else value[key] = before as JsonValue;
    }
    return reserved;
  }

  #finishList(base: List, value: List, path: Path, ops: Op[]): void {
    const from = this.#from;
    const both = Math.min(base.length, value.length);
    if (from) moves(base.length, from, value, path, ops);
    else if (value.length !== base.length)
      ops.push(["p", path, both, base.length - both, value.slice(both)]);
    for (let index = 0; index < (from ? value.length : both); index++) {
      const origin = from ? (from[index] as number) : index;
      if (origin < 0 || value[index] === base[origin]) continue;
      const before = base[origin] as JsonValue;
      if (!changed(path, index, before, value[index] as JsonValue, ops)) value[index] = before;
    }
  }
}

function indices(length: number): number[] {
  const list: number[] = [];
  for (let index = 0; index < length; index++) list.push(index);
  return list;
}

function splice<T>(list: T[], start: number, remove: number, items: readonly T[]): void {
  // Native `shift` moves where a list starts, not its every entry.
  if (start === 0 && remove === 1 && !items.length) list.shift();
  else if (items.length <= MOST_ARGUMENTS) list.splice(start, remove, ...items);
  else list.splice(start, remove, ...items.slice(0, MOST_ARGUMENTS));
  for (let at = MOST_ARGUMENTS; at < items.length; at += MOST_ARGUMENTS)
    list.splice(start + at, 0, ...items.slice(at, at + MOST_ARGUMENTS));
}

const byUnit = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);

/** A list's operations. Where what stays changed order: what went, the order, what came. */
function moves(length: number, from: readonly number[], value: List, path: Path, ops: Op[]): void {
  const start = ops.length;
  if (splices(length, from, value, path, ops)) return;
  ops.length = start;
  const stay = from.filter((origin) => origin >= 0);
  const sorted = [...Int32Array.from(stay).sort()];
  splices(length, sorted, [], path, ops);
  const ranks: number[] = [];
  for (const [rank, origin] of sorted.entries()) ranks[origin] = rank;
  ops.push(["m", path, stay.map((origin) => ranks[origin] as number)]);
  let next = 0;
  const ordered = from.map((origin) => (origin < 0 ? origin : next++));
  splices(sorted.length, ordered, value, path, ops);
}

/** One splice for each spot entries went from or came to, first spot first, or
 * false where what stays changed order. */
function splices(length: number, from: readonly number[], value: List, path: Path, ops: Op[]) {
  let next = 0;
  for (let index = 0; index < from.length || next < length; index++, next++) {
    const start = index;
    while ((from[index] as number) < 0) index++;
    const origin = index < from.length ? (from[index] as number) : length;
    if (origin < next) return false;
    if (index > start || origin > next)
      ops.push(["p", path, start, origin - next, value.slice(start, index)]);
    next = origin;
  }
  return true;
}

const integer = (value: unknown) => Math.trunc(Number(value)) || 0;
const within = (value: unknown, length: number, missing = 0) => {
  const index = value === undefined ? missing : integer(value);
  return index < 0 ? Math.max(0, length + index) : Math.min(index, length);
};

/** A list's own methods on its draft; on anything else they are the native ones. */
const onDraft = (name: string, act: (draft: Draft, length: number, args: unknown[]) => unknown) =>
  function (this: unknown, ...args: unknown[]): unknown {
    const draft = Array.isArray(this) && (Reflect.get(this, DRAFT) as Draft | undefined);
    if (draft) return act(draft, (draft.proxy as List).length, args);
    return Reflect.apply(Reflect.get(Array.prototype, name) as () => unknown, this, args);
  };
const LIST_METHODS = {
  push: onDraft("push", (draft, length, items) => {
    draft.splice(length, 0, items);
    return length + items.length;
  }),
  pop: onDraft("pop", (draft, length) => draft.splice(Math.max(0, length - 1), 1, [])[0]),
  shift: onDraft("shift", (draft) => draft.splice(0, 1, [])[0]),
  unshift: onDraft("unshift", (draft, length, items) => {
    draft.splice(0, 0, items);
    return length + items.length;
  }),
  splice: onDraft("splice", (draft, length, args) => {
    const start = within(args[0], length);
    const most = args.length ? length - start : 0;
    const remove = args.length < 2 ? most : Math.min(Math.max(integer(args[1]), 0), most);
    return draft.splice(start, remove, args.slice(2));
  }),
  reverse: onDraft("reverse", (draft) => draft.order((order) => order.reverse())),
  sort: onDraft("sort", (draft, _, [compare]) =>
    draft.order((order, shown) => {
      const by = (compare ?? byUnit) as (left: unknown, right: unknown) => number;
      const items = order.map((at) => (compare ? shown(at) : String(shown(at))));
      return order.sort((left, right) => by(items[left], items[right]));
    }),
  ),
  fill: onDraft("fill", (draft, length, [value, from, to]) => {
    const start = within(from, length);
    const count = Math.max(0, within(to, length, length) - start);
    return draft.overwrite(start, new Array(count).fill(value));
  }),
  copyWithin: onDraft("copyWithin", (draft, length, [target, from, to]) => {
    const start = within(target, length);
    const items = (draft.proxy as List).slice(within(from, length), within(to, length, length));
    return draft.overwrite(start, items.slice(0, length - start));
  }),
};

/** What `mutate` makes of `base`, and the operations that say so. The draft is
 * usable only while `mutate` runs: one that returns a promise would change it
 * after, so it is refused. */
export function record<T extends object>(
  base: T,
  mutate: (draft: T) => unknown,
): { value: T; ops: readonly Op[] } {
  const change: Change = { open: true, drafts: new Map(), placed: new Set() };
  const root = new Draft(change, base as unknown as Container);
  try {
    const returned = mutate(root.proxy as unknown as T);
    if (returned instanceof Promise) {
      returned.catch(() => {});
      throw new TypeError("A change's draft is changed at once: it can't be async");
    }
  } finally {
    change.open = false;
    change.drafts.clear();
  }
  const ops: Op[] = [];
  return { value: root.finish([], ops) as unknown as T, ops };
}

/** `value` whole in place of `base`; the same value again is no change. */
export function replace(
  base: JsonValue,
  value: JsonValue,
): { value: JsonValue; ops: readonly Op[] } {
  return equal(base, value) ? { value: base, ops: [] } : { value, ops: [["r", value]] };
}
