// Adapted from Chord (MIT, © Earendil Works): @earendil-works/chord 1.0.4, test/delta-tracker/tracker.test.ts, test/delta.test.ts, test/delta-clone.test.ts
import { isProxy } from "node:util/types";
import { expect, test } from "vitest";
import { applyImmutable, type JsonValue, type Op, overlap } from "../src/state/delta/index.ts";
import { record, replace } from "../src/state/delta/record.ts";

/** An own property named `__proto__`, as JSON.parse makes one: data, not the prototype. */
const PROTO = "__proto__";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The item at an index the test put there; a missing one is a broken fixture. */
function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`no item at ${index}`);
  return item;
}

/** What a reader holding a detached copy of the base gets from the operations. */
function replay<T>(base: T, operations: readonly Op[]): T {
  return applyImmutable(clone(base), clone(operations));
}

function expectAliasFree(value: unknown): void {
  const seen = new WeakMap<object, string>();
  const visit = (current: unknown, path: string): void => {
    if (current === null || typeof current !== "object") return;
    const previous = seen.get(current);
    if (previous !== undefined) throw new Error(`container at ${path} aliases ${previous}`);
    seen.set(current, path);
    if (Array.isArray(current)) {
      for (let index = 0; index < current.length; index++)
        visit(current[index], `${path}[${index}]`);
      return;
    }
    for (const key of Object.keys(current))
      visit((current as Record<string, unknown>)[key], `${path}.${key}`);
  };
  visit(value, "$root");
}

/** One change, and what every change holds: the base stays as it was, and the
 * operations make the value, which holds each container once. */
function made<T extends object>(
  base: T,
  mutate: (draft: T) => void,
): { value: T; ops: readonly Op[] } {
  const before = clone(base);
  const { value, ops } = record(base, mutate);
  expect(isProxy(value)).toBe(false);
  expect(base).toEqual(before);
  expect(replay(before, ops)).toEqual(value);
  expectAliasFree(value);
  return { value, ops };
}

test("copies assigned and inserted values immediately", () => {
  const initial = { rows: [] as { nested: { value: number } }[] };
  const assigned = { nested: { value: 1 } };
  const { value } = made(initial, (draft) => {
    draft.rows.push(assigned);
    assigned.nested.value = 9;
    expect(at(draft.rows, 0).nested.value).toBe(1);
  });
  expect(at(value.rows, 0).nested.value).toBe(1);
});

// ─── Lifecycle (test/delta.test.ts) ──────────────────────────────────────────

test("grows arrays with explicit nulls", () => {
  const initial = { values: [1, 2] as Array<number | null> };
  const { value } = made(initial, (draft) => {
    draft.values.length = 4;
  });
  expect(value.values).toEqual([1, 2, null, null]);
});

// ─── Canonical strings (test/delta.test.ts) ──────────────────────────────────

test("emits append and rolling-window operations", () => {
  const { value, ops } = made({ text: "abcdefgh" }, (draft) => {
    draft.text += "ij";
  });
  expect(ops).toEqual([["a", ["text"], "ij"]]);
  const rolled = made(value, (draft) => {
    draft.text = `${draft.text.slice(3)}xyz`;
  });
  expect(rolled.ops).toEqual([
    ["t", ["text"], 3],
    ["a", ["text"], "xyz"],
  ]);
});

test("finds bounded overlaps", () => {
  expect(overlap("abcdefgh", "defghxyz", 65_536)).toBe(5);
  expect(overlap("abcdef", "defghi", 0)).toBe(0);
});

// ─── Transactional overlay lifecycle ─────────────────────────────────────────

test("makes the next value beside the base, whose edits cross as one operation each", () => {
  const initial = { count: 1, nested: { text: "a" }, values: [1] };
  const { value, ops } = made(initial, (draft) => {
    draft.count = 2;
    draft.nested.text += "b";
    draft.values.push(2);
    expect(initial).toEqual({ count: 1, nested: { text: "a" }, values: [1] });
  });
  expect(value).toEqual({ count: 2, nested: { text: "ab" }, values: [1, 2] });
  expect(ops).toEqual([
    ["s", ["count"], 2],
    ["a", ["nested", "text"], "b"],
    ["p", ["values"], 1, 0, [2]],
  ]);
});

test("allows Promise resolution to inspect a settled draft without reporting a false failure", async () => {
  const initial = JSON.parse('{"then":"document-value","value":1}') as {
    then: string;
    value: number;
  };
  let held = initial;
  const { value } = made(initial, (draft) => {
    held = draft;
    expect(draft.then).toBe("document-value");
    draft.value = 2;
  });
  const resolved = await Promise.resolve(held);
  expect(resolved).toBe(held);
  expect(resolved.then).toBeUndefined();
  expect(() => resolved.value).toThrow(/settled/);
  expect(value.then).toBe("document-value");
  expect(value.value).toBe(2);
});

test("makes ordinary objects of object edits", () => {
  const initial = { first: 1, second: 2 } as { first: number; second?: number; third?: number };
  const { value } = made(initial, (draft) => {
    draft.first = 3;
    delete draft.second;
    draft.third = 4;
  });
  expect(value).not.toBe(initial);
  expect(initial).toEqual({ first: 1, second: 2 });
  expect(value).toEqual({ first: 3, third: 4 });
  expect(Object.getOwnPropertyDescriptor(value, "third")).toEqual({
    value: 4,
    writable: true,
    enumerable: true,
    configurable: true,
  });
});

test("reads deleted own properties as absent", () => {
  const { value } = made({ value: 1 } as { value?: number }, (draft) => {
    delete draft.value;
    expect(draft.value).toBeUndefined();
    expect("value" in draft).toBe(false);
  });
  expect(Object.keys(value)).toEqual([]);
});

test("a whole value put in place of an equal one keeps it, and of another is it", () => {
  const initial = { nested: { value: 1 }, rows: [1, 2, 3] };
  const same = replace(initial, { rows: [1, 2, 3], nested: { value: 1 } });
  expect(same).toEqual({ value: initial, ops: [] });
  expect(same.value).toBe(initial);
  const other = { ...initial, rows: [1] };
  expect(replace(initial, other)).toEqual({ value: other, ops: [["r", other]] });
  expect(replace(initial, other).value).toBe(other);
  expect(replace(3, 3)).toEqual({ value: 3, ops: [] });
  expect(replace(3, null)).toEqual({ value: null, ops: [["r", null]] });
});

test("detaches old handles for deeply equal object and array assignments before normalizing", () => {
  const initial = {
    object: { nested: { value: 1 } },
    array: [{ value: 1 }],
    rows: [{ value: 1 }],
  };
  const { value, ops } = made(initial, (draft) => {
    const oldObject = draft.object;
    const oldArray = draft.array;
    const oldRow = at(draft.rows, 0);
    draft.object = { nested: { value: 1 } };
    draft.array = [{ value: 1 }];
    draft.rows[0] = { value: 1 };
    expect(draft.object).not.toBe(oldObject);
    expect(draft.array).not.toBe(oldArray);
    expect(draft.rows[0]).not.toBe(oldRow);
    oldObject.nested.value = 9;
    at(oldArray, 0).value = 9;
    oldRow.value = 9;
    expect(draft).toEqual({
      object: { nested: { value: 1 } },
      array: [{ value: 1 }],
      rows: [{ value: 1 }],
    });
  });
  expect(ops).toEqual([]);
  expect(value).toBe(initial);
  expect(value.object).toBe(initial.object);
  expect(value.array).toBe(initial.array);
  expect(value.rows[0]).toBe(initial.rows[0]);
});

// ─── Policy view ─────────────────────────────────────────────────────────────

test("supports native reads, descriptors, keys, iteration, map, and JSON", () => {
  const initial = { values: [1, 2, 3], object: { a: 1 } as { a: number; b?: number } };
  made(initial, (draft) => {
    draft.values.splice(1, 1, 4, 5);
    draft.object.b = 2;
    expect(Array.isArray(draft.values)).toBe(true);
    expect(draft.values.length).toBe(4);
    expect([...draft.values]).toEqual([1, 4, 5, 3]);
    expect(draft.values.map((value) => value * 2)).toEqual([2, 8, 10, 6]);
    expect(Object.keys(draft.values)).toEqual(["0", "1", "2", "3"]);
    expect(Object.getOwnPropertyDescriptor(draft.values, "2")?.value).toBe(5);
    expect(Object.keys(draft.object)).toEqual(["a", "b"]);
    expect(JSON.parse(JSON.stringify(draft))).toEqual({
      values: [1, 4, 5, 3],
      object: { a: 1, b: 2 },
    });
  });
});

test("keeps document keys distinct from object proxy target fields", () => {
  const initial = {
    object: { context: 1, base: 2, parent: 3, dirty: 4, target: 5, proxy: 6 },
  };
  const { value } = made(initial, (draft) => {
    draft.object.context = 7;
    draft.object.proxy = 8;
    expect(Object.keys(draft.object)).toEqual([
      "context",
      "base",
      "parent",
      "dirty",
      "target",
      "proxy",
    ]);
  });
  expect(value.object).toEqual({
    context: 7,
    base: 2,
    parent: 3,
    dirty: 4,
    target: 5,
    proxy: 8,
  });
});

test("keeps native coercion side effects and string operation forms", () => {
  const initial = { text: "abcdefgh", values: [1, 2, 3], marker: 0 };
  const { value, ops } = made(initial, (draft) => {
    draft.text = `${draft.text.slice(3)}xyz`;
    draft.values.splice(
      {
        valueOf() {
          draft.marker = 1;
          return 1;
        },
      } as unknown as number,
      1,
      4,
    );
  });
  expect(value).toEqual({ text: "defghxyz", values: [1, 4, 3], marker: 1 });
  expect(ops).toContainEqual(["t", ["text"], 3]);
  expect(ops).toContainEqual(["a", ["text"], "xyz"]);
});

test("emits deletion and supports root arrays", () => {
  const { ops } = made({ keep: 1, remove: 2 } as { keep: number; remove?: number }, (draft) => {
    delete draft.remove;
  });
  expect(ops).toEqual([["d", ["remove"]]]);
  const { value } = made([1, 2, 3], (draft) => {
    draft.reverse();
    draft.push(4);
  });
  expect(value).toEqual([3, 2, 1, 4]);
});

test("orders new integer-like object keys before strings, as the change reads them", () => {
  const initial = { object: { label: "x" } as Record<string, string>, first: "" };
  const { value } = made(initial, (draft) => {
    draft.object["2"] = "two";
    draft.object["1"] = "one";
    expect(Object.keys(draft.object)).toEqual(["1", "2", "label"]);
    draft.first = at(Object.keys(draft.object), 0);
  });
  expect(value.first).toBe("1");
  expect(Object.keys(value.object)).toEqual(["1", "2", "label"]);
  expect(value.first).toBe("1");
  expect(Object.keys(value.object)).toEqual(["1", "2", "label"]);
});

test("keeps a container put back equal, with its own key order", () => {
  const initial = { child: { a: 1, b: 2 }, count: 0 };
  const { value, ops } = made(initial, (draft) => {
    draft.child = { b: 2, a: 1 };
    draft.count = 1;
  });
  expect(ops).toEqual([["s", ["count"], 1]]);
  expect(Object.keys(value.child)).toEqual(["a", "b"]);
});

test("keeps native integer and string ordering across deletion and re-addition", () => {
  const initial = {
    object: { 1: "one", 2: "two", first: "a", second: "b" } as Record<string, string>,
  };
  const { value } = made(initial, (draft) => {
    delete draft.object["2"];
    draft.object["2"] = "two";
    delete draft.object.first;
    draft.object.first = "a";
    draft.object["3"] = "three";
    draft.object["0"] = "zero";
    expect(Object.keys(draft.object)).toEqual(["0", "1", "2", "3", "second", "first"]);
  });
  expect(Object.keys(value.object)).toEqual(["0", "1", "2", "3", "second", "first"]);
  expect(Object.keys(value.object)).toEqual(["0", "1", "2", "3", "second", "first"]);
});

test("orders integer-like keys on null-prototype objects", () => {
  const object = Object.create(null) as Record<string, string>;
  object.label = "x";
  const initial = { object };
  const { value } = made(initial, (draft) => {
    draft.object["2"] = "two";
    draft.object["1"] = "one";
    expect(Object.keys(draft.object)).toEqual(["1", "2", "label"]);
  });
  expect(Object.getPrototypeOf(value.object)).toBeNull();
  expect(Object.keys(value.object)).toEqual(["1", "2", "label"]);
  expect(Object.getPrototypeOf(value.object)).toBeNull();
  expect(Object.keys(value.object)).toEqual(["1", "2", "label"]);
});

test("forwards borrowed mutators to ordinary generic array receivers", () => {
  const initial = { values: [1, 2, 3] };
  made(initial, (draft) => {
    const receiver = [3, 1, 2];
    const push = draft.values.push;
    const splice = draft.values.splice;
    const sort = draft.values.sort;
    const fill = draft.values.fill;
    const copyWithin = draft.values.copyWithin;
    expect(Reflect.apply(push, receiver, [4])).toBe(4);
    expect(Reflect.apply(splice, receiver, [1, 1, 5])).toEqual([1]);
    expect(Reflect.apply(sort, receiver, [(left: number, right: number) => left - right])).toBe(
      receiver,
    );
    expect(Reflect.apply(fill, receiver, [7, 1, 2])).toBe(receiver);
    expect(Reflect.apply(copyWithin, receiver, [2, 0, 1])).toBe(receiver);
    expect(receiver).toEqual([2, 7, 2, 5]);
    expect(draft.values).toEqual([1, 2, 3]);
  });
});

test("does not report inherited methods as own array properties", () => {
  const initial = { values: [1] };
  made(initial, (draft) => {
    expect(Object.getOwnPropertyDescriptor(draft.values, "map")).toBeUndefined();
  });
});

test("keeps repeated identical writes instead of reverting their pending override", () => {
  const initial = { value: 0, values: [0] as Array<number | null> };
  const { value } = made(initial, (draft) => {
    draft.value = 1;
    draft.value = 1;
    draft.values[0] = null;
    draft.values[0] = null;
    draft.values.push(2);
    draft.values[1] = null;
    draft.values[1] = null;
  });
  expect(value).toEqual({ value: 1, values: [null, null] });
});

test("rejects array index gaps without mutation while allowing replacement and append", () => {
  const initial = { values: [1, 2] };
  const { value } = made(initial, (draft) => {
    expect(() => {
      draft.values[3] = 4;
    }).toThrow(/holes/);
    expect(draft.values).toEqual([1, 2]);
    draft.values[1] = 9;
    draft.values[2] = 3;
  });
  expect(value.values).toEqual([1, 9, 3]);
  expect(value.values).toEqual([1, 9, 3]);
});

test("supports optional deletion, explicit null length growth, shrinking, and default sort", () => {
  const initial = {
    optional: "remove" as string | undefined,
    values: [3, 1, 2] as Array<number | null>,
  };
  const { value } = made(initial, (draft) => {
    draft.optional = undefined;
    draft.values.length = 5;
    expect(draft.values).toEqual([3, 1, 2, null, null]);
    draft.values.length = 4;
    draft.values.sort();
    expect(() => delete draft.values[0]).toThrow(/holes/);
  });
  expect(value).toEqual({ values: [1, 2, 3, null] });
});

test("enumerates wide objects without duplicate keys", () => {
  const initial = { values: {} as Record<string, number> };
  made(initial, (draft) => {
    for (let index = 0; index < 20_000; index++) draft.values[`field${index}`] = index;
    const keys = Object.keys(draft.values);
    expect(keys).toHaveLength(20_000);
    expect(keys[0]).toBe("field0");
    expect(keys.at(-1)).toBe("field19999");
  });
});

test("does not dirty read-only traversals", () => {
  const initial = { nested: { rows: [{ value: 1 }] } };
  const { ops } = made(initial, (draft) => {
    expect(at(draft.nested.rows, 0).value).toBe(1);
  });
  expect(ops).toEqual([]);
});

test("uses one proxy identity per accessed container", () => {
  const initial = { nested: { value: 1 }, rows: [{ value: 2 }] };
  made(initial, (draft) => {
    expect(draft.nested).toBe(draft.nested);
    expect(draft.rows).toBe(draft.rows);
    expect(draft.rows[0]).toBe(draft.rows[0]);
  });
});

// ─── By-value placements ─────────────────────────────────────────────────────

test("clones property, index, push, unshift, splice, fill, and copyWithin placements", () => {
  const initial = {
    property: null as { value: number } | null,
    values: [{ value: 0 }, { value: 1 }, { value: 2 }],
  };
  const external = { value: 5 };
  const { value } = made(initial, (draft) => {
    draft.property = external;
    draft.values[0] = external;
    draft.values.push(external);
    draft.values.unshift(external);
    draft.values.splice(2, 0, external);
    external.value = 99;
    draft.values.fill(at(draft.values, 0), 1, 3);
    draft.values.copyWithin(3, 0, 2);
  });
  const candidate = clone(value);
  expect(candidate.property).toEqual({ value: 5 });
  expect(candidate.values.slice(0, 5)).toEqual([
    { value: 5 },
    { value: 5 },
    { value: 5 },
    { value: 5 },
    { value: 5 },
  ]);
});

// Matter's rule for undefined fields: Chord also refused a placed object with an
// undefined field (`{ nested: undefined }`); Matter leaves that field out, as
// JSON does (tests/delta.test.ts), so that case is gone from this list. An
// undefined in an array is still refused.
test("rejects non-strict JSON placements before changing the draft", () => {
  const initial = {
    optional: "remove" as string | undefined,
    payload: null as JsonValue,
    number: 0,
    values: [1, 2] as JsonValue[],
  };
  const { value } = made(initial, (draft) => {
    const undefinedValue = undefined as unknown as JsonValue;

    expect(() => {
      draft.values[0] = undefinedValue;
    }).toThrow(/strict JSON/);
    expect(() => draft.values.push({ staged: true }, undefinedValue)).toThrow(/strict JSON/);
    expect(() => draft.values.unshift(undefinedValue)).toThrow(/strict JSON/);
    expect(() => draft.values.splice(1, 0, undefinedValue)).toThrow(/strict JSON/);
    expect(() => draft.values.fill(undefinedValue)).toThrow(/strict JSON/);
    expect(() => {
      draft.payload = { nested: () => 1 } as unknown as JsonValue;
    }).toThrow(/strict JSON/);
    expect(() => {
      draft.payload = { nested: Symbol("invalid") } as unknown as JsonValue;
    }).toThrow(/strict JSON/);
    expect(() => {
      draft.payload = { nested: 1n } as unknown as JsonValue;
    }).toThrow(/strict JSON/);
    expect(() => {
      draft.number = Number.NaN;
    }).toThrow(/strict JSON/);
    expect(() => {
      draft.number = Number.POSITIVE_INFINITY;
    }).toThrow(/strict JSON/);
    expect(() => {
      draft.payload = new Date() as unknown as JsonValue;
    }).toThrow(/plain objects/);

    const sparse: JsonValue[] = new Array<JsonValue>(1);
    expect(() => {
      draft.payload = sparse;
    }).toThrow(/dense plain arrays/);
    const cyclic: { self?: unknown } = {};
    cyclic.self = cyclic;
    expect(() => {
      draft.payload = cyclic as JsonValue;
    }).toThrow(/cycles/);
    let accessorReads = 0;
    const accessor = Object.defineProperty({}, "value", {
      enumerable: true,
      get() {
        accessorReads += 1;
        return 1;
      },
    });
    expect(() => {
      draft.payload = accessor as JsonValue;
    }).toThrow(/data properties/);
    expect(accessorReads).toBe(0);

    expect(draft).toEqual(initial);
    draft.optional = undefined;
    const dictionary = Object.create(null) as Record<string, JsonValue>;
    dictionary.valid = true;
    draft.payload = dictionary;
    draft.values.push({ valid: true });
  });
  expect(value).toEqual({
    payload: { valid: true },
    number: 0,
    values: [1, 2, { valid: true }],
  });
  expect(Object.getPrototypeOf(value.payload)).toBeNull();
});

test("expands repeated source aliases into independent placements", () => {
  const initial = {
    left: null as { nested: { value: number } } | null,
    right: null as { nested: { value: number } } | null,
    rows: [] as { nested: { value: number } }[],
  };
  const shared = { nested: { value: 1 } };
  const { value } = made(initial, (draft) => {
    draft.left = shared;
    draft.right = shared;
    draft.rows.push(shared, shared);
    draft.left.nested.value = 9;
    at(draft.rows, 0).nested.value = 8;
  });
  expect(value).toEqual({
    left: { nested: { value: 9 } },
    right: { nested: { value: 1 } },
    rows: [{ nested: { value: 8 } }, { nested: { value: 1 } }],
  });
  expect(value.left).not.toBe(value.right);
  expect(value.rows[0]).not.toBe(value.rows[1]);
});

test("deep-clones draft-sourced placements within and across revisions", () => {
  const initial = {
    a: { child: { value: 1 } },
    b: null as { child: { value: number } } | null,
    rows: [{ child: { value: 1 } }, { child: { value: 2 } }],
  };
  const first = made(initial, (draft) => {
    draft.b = draft.a;
    draft.b.child.value = 3;
    draft.rows[1] = at(draft.rows, 0);
  });
  expect(first.value.a.child.value).toBe(1);
  expect(first.value.b?.child.value).toBe(3);
  const second = made(first.value, (draft) => {
    at(draft.rows, 1).child.value = 4;
  });
  expect(second.value.rows.map((row) => row.child.value)).toEqual([1, 4]);
});

test("distinguishes raw committed references from draft references", () => {
  const initial = {
    source: { value: 1 },
    rawCopy: null as { value: number } | null,
    draftCopy: null as { value: number } | null,
  };
  const raw = initial.source;
  const { value } = made(initial, (draft) => {
    draft.source.value = 2;
    draft.rawCopy = raw;
    draft.draftCopy = draft.source;
  });
  expect(value).toEqual({
    source: { value: 2 },
    rawCopy: { value: 1 },
    draftCopy: { value: 2 },
  });
});

test("folds edits to introduced object and array subtrees into placement payloads", () => {
  const initial = {
    nested: null as { rows: { value: number }[] } | null,
    rows: [] as { values: number[] }[],
  };
  const { ops } = made(initial, (draft) => {
    draft.nested = { rows: [{ value: 1 }] };
    at(draft.nested.rows, 0).value = 2;
    draft.nested.rows.push({ value: 3 });
    draft.rows.push({ values: [1] });
    at(draft.rows, 0).values.push(2);
  });
  expect(ops).toEqual([
    ["s", ["nested"], { rows: [{ value: 2 }, { value: 3 }] }],
    ["p", ["rows"], 0, 0, [{ values: [1, 2] }]],
  ]);
});

test("folds more operations than cross apart into the one container they are under", () => {
  const wide = Object.fromEntries(
    Array.from({ length: 5_000 }, (_, index) => [`field${index}`, 0]),
  ) as Record<string, number>;
  const widened = made(wide, (draft) => {
    for (let index = 0; index < 5_000; index++) draft[`field${index}`] = 1;
  });
  expect(widened.ops).toEqual([["r", widened.value]]);

  const rows = Array.from({ length: 15_000 }, (_, value) => ({ value }));
  const { value, ops } = made({ rows, text: "a" }, (draft) => {
    for (let index = 0; index < 15_000; index += 3) at(draft.rows, index).value = -index - 1;
    draft.text += "b";
  });
  expect(ops).toEqual([
    ["a", ["text"], "b"],
    ["s", ["rows"], value.rows],
  ]);
});

test("shares immutable operation placements with the value, and no draft with either", () => {
  const { value, ops } = made({ rows: [] as { value: number }[] }, (draft) => {
    draft.rows.push({ value: 1 });
  });
  const pending: unknown[] = [...ops];
  while (pending.length > 0) {
    const value = pending.pop();
    if (value === null || typeof value !== "object") continue;
    expect(isProxy(value)).toBe(false);
    pending.push(...Object.values(value));
  }
  const splice = ops[0];
  if (splice?.[0] !== "p") throw new Error("expected splice");
  expect(splice[4][0]).toBe(value.rows[0]);
});

// ─── Lists ───────────────────────────────────────────────────────────────────

test("matches native splice with zero or one argument", () => {
  const spliced = (mutate: (values: number[]) => void) =>
    made({ values: [1, 2, 3] }, (draft) => mutate(draft.values));
  const none = spliced((values) => {
    expect(Reflect.apply(values.splice, values, [])).toEqual([]);
  });
  expect(none.ops).toEqual([]);
  const one = spliced((values) => {
    expect(values.splice(1)).toEqual([2, 3]);
  });
  expect(one.value.values).toEqual([1]);
  const pastEnd = spliced((values) => {
    expect(values.splice(3)).toEqual([]);
  });
  expect(pastEnd.ops).toEqual([]);
});

test("supports all structural mutators and native return values", () => {
  const initial = { values: [3, 1, 2] };
  const { value } = made(initial, (draft) => {
    expect(draft.values.push(4)).toBe(4);
    expect(draft.values.pop()).toBe(4);
    expect(draft.values.unshift(0)).toBe(4);
    expect(draft.values.shift()).toBe(0);
    expect(draft.values.splice(1, 1, 5, 4)).toEqual([1]);
    expect(draft.values.sort((left, right) => left - right)).toBe(draft.values);
    expect(draft.values.reverse()).toBe(draft.values);
    draft.values.fill(9, 1, 3);
    draft.values.copyWithin(1, 0, 2);
  });
  expect(value).toEqual({ values: [5, 5, 9, 2] });
});

test("tracks held handles after reindex and suppresses detached writes", () => {
  const initial = { values: [{ value: "a" }, { value: "b" }, { value: "c" }] };
  const { value } = made(initial, (draft) => {
    const held = at(draft.values, 1);
    draft.values.unshift({ value: "front" });
    held.value = "moved";
    expect(at(draft.values, 2).value).toBe("moved");
    draft.values.splice(2, 1);
    held.value = "detached";
  });
  expect(value).toEqual({
    values: [{ value: "front" }, { value: "a" }, { value: "c" }],
  });
});

test("replays introduced, moved, then edited array descendants", () => {
  const initial = { values: [] as { id: number; nested: number[] }[] };
  const { value } = made(initial, (draft) => {
    draft.values.push({ id: 1, nested: [1] });
    const held = at(draft.values, 0);
    draft.values.unshift({ id: 0, nested: [] });
    held.nested.push(2);
    draft.values.reverse();
    held.nested.push(3);
  });
  expect(value).toEqual({
    values: [
      { id: 1, nested: [1, 2, 3] },
      { id: 0, nested: [] },
    ],
  });
});

test("combines movement and edits with permutation plus final paths", () => {
  const initial = {
    values: [
      { rank: 3, edited: 0 },
      { rank: 1, edited: 0 },
      { rank: 2, edited: 0 },
    ],
  };
  const { ops } = made(initial, (draft) => {
    const held = at(draft.values, 0);
    draft.values.sort((left, right) => left.rank - right.rank);
    held.edited = 1;
  });
  expect(ops[0]).toEqual(["m", ["values"], [1, 2, 0]]);
});

test("keeps what a comparator writes to the rows it compares", () => {
  const initial = {
    values: [
      { rank: 2, comparisons: 0 },
      { rank: 1, comparisons: 0 },
    ],
  };
  const { value } = made(initial, (draft) => {
    draft.values.sort((left, right) => {
      left.comparisons++;
      right.comparisons++;
      return left.rank - right.rank;
    });
  });
  expect(value.values).toEqual([
    { rank: 1, comparisons: 1 },
    { rank: 2, comparisons: 1 },
  ]);
});

test("a comparator's own splices leave the list sorted as it was when it began", () => {
  const { value, ops } = made({ values: [3, 1, 2] }, (draft) => {
    let once = true;
    draft.values.sort((left, right) => {
      if (once) draft.values.unshift(9);
      once = false;
      return left - right;
    });
  });
  expect(value.values).toEqual([1, 2, 3]);
  expect(ops).toEqual([["m", ["values"], [1, 2, 0]]]);
});

test("normalizes a 20,000-operation queue transaction to one splice for each end", () => {
  const initial = { values: Array.from({ length: 20_000 }, (_, value) => ({ value })) };
  const { ops } = made(initial, (draft) => {
    for (let index = 0; index < 10_000; index++) {
      draft.values.shift();
      draft.values.push({ value: 20_000 + index });
    }
  });
  expect(ops.map((op) => op.slice(0, 4))).toEqual([
    ["p", ["values"], 0, 10_000],
    ["p", ["values"], 10_000, 0],
  ]);
});

test("handles adversarial fragmentation and edits held across it", () => {
  const size = 20_000;
  const heldAt = [1, 1_001, 5_001, 10_001, 15_001, 19_999];
  const initial = { values: Array.from({ length: size }, (_, value) => ({ value })) };
  const expected = clone(initial);
  const { value } = made(initial, (draft) => {
    const held = heldAt.map((index) => at(draft.values, index));
    for (let index = 0; index < size; index += 2) {
      draft.values.splice(index, 1, { value: -index - 1 });
      expected.values.splice(index, 1, { value: -index - 1 });
    }
    for (const value of held) value.value += 100_000;
    for (const index of heldAt) at(expected.values, index).value += 100_000;
  });
  expect(value).toEqual(expected);
});

test("normalizes restored overrides and cancelled structural edits to no operations", () => {
  const initial = { values: [1, 2, 3] };
  const { value, ops } = made(initial, (draft) => {
    draft.values[1] = 9;
    draft.values[1] = 2;
    draft.values.reverse();
    draft.values.reverse();
    draft.values.push(4);
    expect(draft.values.pop()).toBe(4);
  });
  expect(value).toEqual({ values: [1, 2, 3] });
  expect(ops).toEqual([]);
});

test("handles null sparse overrides without confusing absence", () => {
  const initial = {
    values: Array.from({ length: 10_000 }, (_, value): number | null => value),
  };
  const { value } = made(initial, (draft) => {
    draft.values[17] = null;
    draft.values[9_000] = null;
  });
  expect(value.values[17]).toBeNull();
  expect(value.values[9_000]).toBeNull();
});

test("supports self-overlapping fill and copyWithin by value", () => {
  const initial = { values: [{ n: 0 }, { n: 1 }, { n: 2 }, { n: 3 }] };
  const { value, ops } = made(initial, (draft) => {
    draft.values.copyWithin(1, 0, 3);
    draft.values.fill(at(draft.values, 1), 0, 2);
    at(draft.values, 0).n = 9;
  });
  expect(value.values.map((value) => value.n)).toEqual([9, 0, 1, 2]);
  expect(value.values[0]).not.toBe(value.values[1]);
  expect(ops).toEqual([["s", ["values"], value.values]]);
});

test.each(["unshift", "splice"] as const)("inserts 100,000 items with %s", (method) => {
  const initial = { values: [-1] };
  const { value } = made(initial, (draft) => {
    const items = Array.from({ length: 100_000 }, (_, value) => value);
    if (method === "unshift") Reflect.apply(draft.values.unshift, draft.values, items);
    else Reflect.apply(draft.values.splice, draft.values, [1, 0, ...items]);
  });
  expect(value.values).toHaveLength(100_001);
  expect(value.values[method === "unshift" ? 99_999 : 100_000]).toBe(99_999);
});

// ─── Randomized transactions ─────────────────────────────────────────────────

type RandomDocument = {
  values: { id: number; score: number }[];
  text: string;
  meta: { revision: number; label?: string };
};

const random =
  (seed: number): (() => number) =>
  () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };

function mutateRandomly(document: RandomDocument, choice: number, value: number): void {
  const item = (): { id: number; score: number } => ({ id: value, score: value % 7 });
  switch (choice) {
    case 0:
      document.text += `-${value}`;
      break;
    case 1:
      document.values.push(item());
      break;
    case 2:
      document.values.unshift(item());
      break;
    case 3:
      if (document.values.length > 0) document.values.shift();
      break;
    case 4:
      if (document.values.length > 0) document.values.pop();
      break;
    case 5: {
      const index = document.values.length === 0 ? 0 : value % (document.values.length + 1);
      document.values.splice(index, document.values.length === 0 ? 0 : value % 2, item());
      break;
    }
    case 6:
      document.values.reverse();
      break;
    case 7:
      document.values.sort((left, right) => left.id - right.id);
      break;
    case 8:
      if (document.values.length > 0)
        at(document.values, value % document.values.length).score = value;
      break;
    case 9:
      document.meta.revision++;
      document.meta.label = `r-${value}`;
      break;
    default:
      delete document.meta.label;
  }
}

test("matches native mutation after multi-operation transactions, one after another", () => {
  for (let seed = 1; seed <= 40; seed++) {
    const rng = random(seed);
    let base: RandomDocument = {
      values: Array.from({ length: 4 }, (_, id) => ({ id, score: 0 })),
      text: "start",
      meta: { revision: 0 },
    };
    const expected = clone(base);
    for (let transaction = 0; transaction < 25; transaction++) {
      base = made(base, (draft) => {
        for (let operation = 0; operation < 5; operation++) {
          const choice = Math.floor(rng() * 11);
          const value = seed * 10_000 + transaction * 10 + operation;
          mutateRandomly(expected, choice, value);
          mutateRandomly(draft, choice, value);
        }
      }).value;
      expect(base, `seed ${seed} transaction ${transaction}`).toEqual(expected);
    }
  }
});

// ─── Object emission scaling ─────────────────────────────────────────────────

test("edits every depth of a deep object, deepest first", () => {
  type DeepNode = { value: number; next?: DeepNode };
  let initial: DeepNode = { value: 0 };
  for (let depth = 0; depth < 512; depth++) initial = { value: 0, next: initial };
  const { ops } = made(initial, (draft) => {
    const nodes: DeepNode[] = [];
    for (let node: DeepNode | undefined = draft; node !== undefined; node = node.next)
      nodes.push(node);
    for (let index = nodes.length - 1; index >= 0; index--) at(nodes, index).value = index + 1;
  });
  expect(ops).toHaveLength(513);
});

// ─── Security ──────────────────────────────────────

test("refuses to be frozen, redefined or given another prototype", () => {
  made({ values: [1], nested: { value: 1 } }, (draft) => {
    for (const each of [draft, draft.values, draft.nested]) {
      expect(() => Object.freeze(each)).toThrow(TypeError);
      // Every draft shares its proxy's target, so none may reach it.
      expect(Object.isExtensible(each)).toBe(true);
      expect(() => Object.defineProperty(each, "0", { value: 1 })).toThrow(TypeError);
      expect(() => Object.setPrototypeOf(each, null)).toThrow(TypeError);
    }
  });
});

test("defines own properties without invoking inherited setters", () => {
  const initial = {} as Record<string, JsonValue>;
  Object.defineProperty(Object.prototype, "trap", {
    set() {
      throw new Error("inherited setter ran");
    },
    configurable: true,
  });
  try {
    const { value } = made(initial, (draft) => {
      draft.trap = 1;
    });
    expect(value).toEqual({ trap: 1 });
  } finally {
    delete (Object.prototype as Record<string, unknown>).trap;
  }
});

test("handles reserved own keys without prototype pollution", () => {
  const initial = JSON.parse('{"safe":{"__proto__":{"value":1}}}') as {
    safe: { [PROTO]: { value: number } };
  };
  const { value } = made(initial, (draft) => {
    draft.safe[PROTO].value = 2;
  });
  expect(value.safe[PROTO].value).toBe(2);
  expect(({} as Record<string, unknown>).value).toBeUndefined();
});
