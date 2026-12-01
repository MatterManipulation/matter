import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { applyImmutable } from "../src/state/delta/index.ts";
import { record } from "../src/state/delta/record.ts";

type Node = Record<string, unknown>;
const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null;
/** Values are compared as text, which holds key order and own reserved keys too. */
const text = (value: unknown) => JSON.stringify(value);
const clone = <T>(value: T): T => JSON.parse(text(value)) as T;
const children = (node: Node) =>
  Object.keys(node).flatMap((key) => (isNode(node[key]) ? [node[key]] : []));
function freeze<T>(value: T): T {
  if (isNode(value)) children(Object.freeze(value)).forEach(freeze);
  return value;
}

/** Native JavaScript is the oracle, under the one rule a draft adds: what is
 * placed is a copy. `own` gives each place one method filled its own. (A container
 * put back equal keeps the one that was there, so its key order too: 1 in 100,000
 * scripts does that with another order.) */
const native = {
  put: (node: Node, key: string, value: unknown) => {
    // Assigning an own `__proto__` would set the prototype.
    Object.defineProperty(node, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  },
  place: clone as (value: unknown) => unknown,
  own: (list: unknown[], from: number, to: number) => {
    for (let index = from; index < to; index++) list[index] = clone(list[index]);
  },
};
const drafted: typeof native = {
  put: (node, key, value) => {
    node[key] = value;
  },
  place: (value) => value,
  own: () => {},
};

const small = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 64 }));
const step = Schema.Struct({
  kind: Schema.Literals(
    // biome-ignore format: one name a line says nothing more
    ["set", "remove", "equalAgain", "push", "pop", "shift", "unshift", "insertTwo", "reverse",
      "sort", "filter", "fill", "copyWithin", "length", "append", "trim", "hold", "editHeld",
      "placeHeld"],
  ),
  /** Which child container to step into, from the root. */
  walk: Schema.Array(small).check(Schema.isMaxLength(4)),
  at: small,
  key: Schema.Literals(["a", "b", "text", "7", "__proto__", "constructor", "prototype"]),
  value: Schema.MutableJson,
});
type Step = typeof step.Type;

const byText = (left: unknown, right: unknown) => text(left).localeCompare(text(right));

function editList(list: unknown[], { kind, at, value }: Step, write: typeof native): void {
  const index = at % (list.length + 1);
  const from = at % 3;
  if (kind === "set") list[index] = write.place(value);
  else if (kind === "remove") list.splice(index, 1);
  else if (kind === "equalAgain") {
    const equal = clone(list[index] ?? null);
    list.splice(index, 1);
    list.splice(index, 0, write.place(equal));
  } else if (kind === "pop") list.pop();
  else if (kind === "shift") list.shift();
  else if (kind === "unshift") list.unshift(write.place(value), write.place({ b: 1 }));
  else if (kind === "insertTwo") list.splice(index, 0, write.place(value), write.place({ a: 1 }));
  else if (kind === "reverse") list.reverse();
  else if (kind === "sort") list.sort(byText);
  else if (kind === "length") list.length = index;
  else if (kind === "fill") {
    list.fill(write.place(value), index);
    write.own(list, index, list.length);
  } else if (kind === "copyWithin") {
    list.copyWithin(index, from);
    write.own(list, index, Math.min(list.length, index + Math.max(0, list.length - from)));
  } else list.push(write.place(value));
}

function editObject(node: Node, { kind, at, key, value }: Step, write: typeof native): void {
  const own = Object.hasOwn(node, key) ? node[key] : undefined;
  const long = typeof own === "string" ? own : "some text";
  if (kind === "remove") delete node[key];
  else if (kind === "append") write.put(node, key, `${long}${text(value)}`);
  else if (kind === "trim") write.put(node, key, long.slice(at % (long.length + 1)));
  else if (kind === "equalAgain") {
    const equal = clone(own ?? null);
    delete node[key];
    write.put(node, key, write.place(equal));
  } else if (kind === "filter") {
    for (const [each, list] of Object.entries(node))
      if (Array.isArray(list))
        write.put(node, each, write.place(list.filter((_, index) => index % 3 !== at % 3)));
  } else write.put(node, key, write.place(value));
}

/** Runs the steps, and answers the containers they edited. */
function run(root: Node, steps: readonly Step[], write: typeof native): Set<unknown> {
  const held: Node[] = [];
  const edited = new Set<unknown>();
  for (const step of steps) {
    let node = root;
    for (const turn of step.walk) {
      const inside = children(node);
      node = inside[turn % inside.length] ?? node;
    }
    const handle = held[step.at % held.length];
    let does = step;
    if (step.kind === "hold") held.push(node);
    if (step.kind === "editHeld" && handle) {
      node = handle;
      does = { ...step, kind: "set" };
    } else if (step.kind === "placeHeld" && handle && text(handle).length < 512) {
      // Longer ones are left: a copy holding a copy of itself doubles each step.
      does = { ...step, kind: "push", value: handle as never };
    } else if (["hold", "editHeld", "placeHeld"].includes(step.kind)) continue;
    edited.add(node);
    if (Array.isArray(node)) editList(node, does, write);
    else editObject(node, does, write);
  }
  return edited;
}

/** A copy of `value` the oracle edits, `origins` saying what each container copies. */
function twin(value: unknown, origins: Map<unknown, unknown>): unknown {
  if (!isNode(value)) return value;
  const copy = (Array.isArray(value) ? [] : {}) as Node;
  for (const key of Object.keys(value)) native.put(copy, key, twin(value[key], origins));
  origins.set(copy, value);
  return copy;
}

/** Each container nothing edited, in or under it, is the base's own object. */
function expectKept(
  expected: unknown,
  value: unknown,
  origins: Map<unknown, unknown>,
  edited: Set<unknown>,
): void {
  if (!isNode(expected)) return;
  const kept = (node: Node): boolean =>
    origins.has(node) && !edited.has(node) && children(node).every(kept);
  if (kept(expected)) expect(value).toBe(origins.get(expected));
  else
    for (const key of Object.keys(expected))
      expectKept(expected[key], (value as Node)[key], origins, edited);
}

const json = Arbitrary.schema(Schema.MutableJson).pipe(Arbitrary.map(clone));
const reserved = '{"__proto__":{"list":[{"a":1},{"a":2}],"kept":{"a":1}},"constructor":{"a":1}}';

/** A row held across a splice, an unshift, a reverse and its own removal, then placed. */
const heldRow = (rows: number): Step[] => {
  const on = (kind: Step["kind"], at = 0, walk = [0]): Step => ({
    ...{ kind, at, walk, key: "a", value: [kind] },
  });
  // biome-ignore format: the script reads as one
  return [on("hold", 0, [0, 1]), on("insertTwo", 1), on("editHeld"), on("unshift"), on("editHeld"),
    on("reverse"), on("editHeld"), on("equalAgain", 1), on("remove", rows - 2), on("editHeld"),
    on("placeHeld")];
};

it.effect.prop(
  "any script of edits, commit after commit, makes what native JavaScript makes, and its operations say so",
  {
    values: Arbitrary.array(json, { minLength: 4, maxLength: 10 }),
    commits: Schema.Array(Schema.Array(step).check(Schema.isMaxLength(10))).check(
      Schema.isMaxLength(4),
    ),
  },
  ({ values, commits }) =>
    Effect.sync(() => {
      const rows = values.map((value, id) => ({ id, value, text: "row" }));
      // Every earlier value and batch stays frozen while later commits are made and read.
      let base = freeze<Node>({ rows, text: "some text", own: JSON.parse(reserved) });
      let replica = freeze(clone(base));
      for (const steps of [heldRow(rows.length), ...clone(commits)]) {
        const origins = new Map<unknown, unknown>();
        const expected = twin(base, origins) as Node;
        const edited = run(expected, steps, native);
        const { value, ops } = freeze(record(base, (draft) => void run(draft, steps, drafted)));
        expect(text(value)).toBe(text(expected));
        const applied = applyImmutable(base, ops);
        expect(text(applied)).toBe(text(expected));
        replica = freeze(applyImmutable(replica, freeze(clone(ops))));
        expect(text(replica)).toBe(text(expected));
        expectKept(expected, value, origins, edited);
        expectKept(expected, applied, origins, edited);
        base = value;
      }
    }),
  { arbitrary: { seed: "matter-record-20261125", runs: 300, size: 8 } },
);

it.each(["success", "throw", "async"] as const)(
  "a draft refuses every write once settled, after %s",
  async (ending) => {
    const base = freeze({ child: { n: 1 }, rows: [{ n: 1 }] });
    const raw = { n: 2 };
    const late: (() => unknown)[] = [];
    let value = base;
    let outlived: Promise<void> | undefined;
    const settle = () => {
      value = record(base, (draft) => {
        const { child, rows } = draft;
        const { push, splice } = rows;
        rows.push(raw);
        const placed = rows[1];
        late.push(
          () => Object.assign(draft, { added: 1 }),
          () => Object.assign(child, { n: 9 }),
          () => Reflect.deleteProperty(child, "n"),
          () => Object.assign(placed as object, { n: 9 }),
          () => Reflect.apply(push, rows, [{ n: 9 }]),
          () => Reflect.apply(splice, rows, [0, 1]),
          () => rows.reverse(),
        );
        if (ending === "throw") throw new Error("refused");
        if (ending !== "async") return;
        outlived = Promise.resolve().then(() => void Object.assign(child, { n: 9 }));
        return outlived;
      }).value;
    };
    if (ending === "success") settle();
    else expect(settle).toThrow(ending === "throw" ? "refused" : TypeError);
    for (const write of late) expect(write).toThrow(TypeError);
    if (outlived) await expect(outlived).rejects.toThrow(TypeError);
    raw.n = 9;
    expect(late).toHaveLength(7);
    expect(value).toEqual(
      ending === "success" ? { child: { n: 1 }, rows: [{ n: 1 }, { n: 2 }] } : base,
    );
  },
);
