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

test("finds bounded overlaps", () => {
  expect(overlap("abcdefgh", "defghxyz", 65_536)).toBe(5);
  expect(overlap("abcdef", "defghi", 0)).toBe(0);
});

// ─── Transactional overlay lifecycle ─────────────────────────────────────────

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

test("keeps a container put back equal, with its own key order", () => {
  const initial = { child: { a: 1, b: 2 }, count: 0 };
  const { value, ops } = made(initial, (draft) => {
    draft.child = { b: 2, a: 1 };
    draft.count = 1;
  });
  expect(ops).toEqual([["s", ["count"], 1]]);
  expect(Object.keys(value.child)).toEqual(["a", "b"]);
});

test("rejects array index gaps and delete holes without mutation while allowing replacement and append", () => {
  const initial = { values: [1, 2] };
  const { value } = made(initial, (draft) => {
    expect(() => {
      draft.values[3] = 4;
    }).toThrow(/holes/);
    expect(() => delete draft.values[0]).toThrow(/holes/);
    expect(draft.values).toEqual([1, 2]);
    draft.values[1] = 9;
    draft.values[2] = 3;
  });
  expect(value.values).toEqual([1, 9, 3]);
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

// Matter's rule for undefined fields: Chord refused a placed object with an
// undefined field (`{ nested: undefined }`); Matter leaves that field out, as
// JSON does. An undefined in an array is still refused.
test("rejects non-strict JSON placements before changing the draft, and strips undefined object fields", () => {
  const initial = {
    optional: "remove" as string | undefined,
    payload: null as JsonValue,
    row: null as { a: number; b?: number } | null,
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
    draft.row = { a: 1, b: undefined };
    const dictionary = Object.create(null) as Record<string, JsonValue>;
    dictionary.valid = true;
    draft.payload = dictionary;
    draft.values.push({ valid: true });
  });
  expect(value).toEqual({
    payload: { valid: true },
    row: { a: 1 },
    number: 0,
    values: [1, 2, { valid: true }],
  });
  expect(Object.keys(value.row ?? {})).toEqual(["a"]);
  expect(Object.getPrototypeOf(value.payload)).toBeNull();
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
