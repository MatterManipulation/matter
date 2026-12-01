// Adapted from Chord (MIT, © Earendil Works): @earendil-works/chord 1.0.4, test/delta-apply-immutable.test.ts, test/delta.test.ts
import { expect, test } from "vitest";
import { applyImmutable, type JsonValue, type Op } from "../src/state/delta/index.ts";
import { record } from "../src/state/delta/record.ts";

// Chord's mutable `apply` and `applyImmutableBatches` stayed behind, so its
// tests of path safety, index range and operation shape run here through
// `applyImmutable`, which validates and applies each operation the same way.
// Chord's error classes aren't exported: an error is matched by its message.
const UNSAFE = /unsafe path segment/;
const UNRESOLVABLE = /unresolvable path/;

function freezeDeep<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeDeep(child);
  return Object.freeze(value);
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** A target whose one field counts its reads, to show nothing traversed it. */
function trapTarget(): { target: object; reads: () => number } {
  let reads = 0;
  const target = Object.defineProperty({}, "trap", {
    enumerable: true,
    get() {
      reads += 1;
      return {};
    },
  });
  return { target, reads: () => reads };
}

// ─── Checked immutable application (test/delta-apply-immutable.test.ts) ──────

test("copies each touched container once while preserving input and payload ownership", () => {
  const shared = freezeDeep({ nested: { value: 1 } });
  const untouched = freezeDeep({ value: 9 });
  const rowPayload = freezeDeep({ id: 4, label: "placed" });
  const base = freezeDeep({
    text: "abcdef",
    stable: { value: 7 },
    branch: { value: 1 },
    copy: null as { value: number } | null,
    placed: null as typeof shared | null,
    untouched: null as typeof untouched | null,
    left: null as typeof shared | null,
    right: null as typeof shared | null,
    meta: { count: 0, obsolete: true },
    rows: [
      { id: 1, label: "one" },
      { id: 2, label: "two" },
      { id: 3, label: "three" },
    ],
  });
  const operations = freezeDeep([
    ["t", ["text"], 2],
    ["a", ["text"], "!"],
    ["s", ["meta", "count"], 1],
    ["s", ["meta", "count"], 2],
    ["d", ["meta", "obsolete"]],
    ["s", ["copy"], base.branch],
    ["s", ["copy", "value"], 2],
    ["s", ["placed"], shared],
    ["s", ["placed", "nested", "value"], 2],
    ["s", ["untouched"], untouched],
    ["s", ["left"], shared],
    ["s", ["right"], shared],
    ["s", ["left", "nested", "value"], 3],
    ["p", ["rows"], 1, 1, [rowPayload]],
    ["s", ["rows", 1, "label"], "edited"],
    ["m", ["rows"], [1, 0, 2]],
    ["s", ["rows", 0, "label"], "moved"],
  ] satisfies Op[]);

  const result = applyImmutable(base, operations);

  // Chord compared with its mutable applier; Matter has none, so the result is spelled out.
  expect(result).toEqual({
    text: "cdef!",
    stable: { value: 7 },
    branch: { value: 1 },
    copy: { value: 2 },
    placed: { nested: { value: 2 } },
    untouched: { value: 9 },
    left: { nested: { value: 3 } },
    right: { nested: { value: 1 } },
    meta: { count: 2 },
    rows: [
      { id: 4, label: "moved" },
      { id: 1, label: "one" },
      { id: 3, label: "three" },
    ],
  });
  expect(result.stable).toBe(base.stable);
  expect(result.untouched).toBe(untouched);
  expect(result.copy).not.toBe(base.branch);
  expect(result.placed).not.toBe(shared);
  expect(result.left).not.toBe(shared);
  expect(result.right).toBe(shared);
  expect(result.rows[0]).not.toBe(rowPayload);
  expect(base.branch.value).toBe(1);
  expect(shared.nested.value).toBe(1);
  expect(rowPayload.label).toBe("placed");
});

test("protects root replacement payloads before later object and array edits", () => {
  const replacement = freezeDeep({ nested: { value: 1 }, values: [1, 2, 3] });
  const result = applyImmutable<typeof replacement>(undefined, [
    ["r", replacement],
    ["s", ["nested", "value"], 2],
    ["p", ["values"], 1, 1, [4, 5]],
    ["m", ["values"], [3, 0, 1, 2]],
  ]);
  expect(result).toEqual({ nested: { value: 2 }, values: [3, 1, 4, 5] });
  expect(replacement).toEqual({ nested: { value: 1 }, values: [1, 2, 3] });

  const array = freezeDeep([1, 2, 3]);
  const arrayResult = applyImmutable<number[]>(array, [
    ["p", [], 1, 1, [4, 5]],
    ["m", [], [3, 0, 1, 2]],
    ["d", [1]],
  ]);
  expect(arrayResult).toEqual([3, 4, 5]);
  expect(array).toEqual([1, 2, 3]);
});

// Chord's version streamed the batches through `applyImmutableBatches`; here
// each batch is its own revision, as Matter's readers apply them.
test("a revision applied batch by batch matches the batches applied at once, and leaves each earlier revision as it was", () => {
  const base = freezeDeep({
    text: "abcdef",
    meta: { count: 0 },
    values: [
      { id: 1, value: 1 },
      { id: 2, value: 2 },
      { id: 3, value: 3 },
    ],
  });
  const batches: Op[][] = [
    [
      ["s", ["meta", "count"], 1],
      ["p", ["values"], 1, 1, [{ id: 4, value: 4 }]],
    ],
    [],
    [
      ["m", ["values"], [2, 0, 1]],
      ["s", ["values", 2, "value"], 40],
    ],
    [
      ["t", ["text"], 2],
      ["a", ["text"], "!"],
    ],
  ];

  const revisions = [base];
  for (const batch of batches) revisions.push(applyImmutable(revisions.at(-1), batch));
  const snapshots = revisions.map(clone);
  const flattened = applyImmutable(base, batches.flat());

  expect(revisions.at(-1)).toEqual(flattened);
  expect(flattened).toEqual({
    text: "cdef!",
    meta: { count: 1 },
    values: [
      { id: 3, value: 3 },
      { id: 1, value: 1 },
      { id: 4, value: 40 },
    ],
  });
  for (const [index, revision] of revisions.entries()) expect(revision).toEqual(snapshots[index]);
});

test("handles recorded batches across arbitrary revision boundaries", () => {
  type Document = { text: string; values: { id: number; score: number }[]; revision: number };
  const initial: Document = {
    text: "start",
    values: Array.from({ length: 8 }, (_, id) => ({ id, score: 0 })),
    revision: 0,
  };
  let current = initial;
  const batches: Array<readonly Op[]> = [];
  for (let revision = 1; revision <= 40; revision++) {
    const { value, ops } = record(current, (draft) => {
      const values = draft.values;
      draft.revision = revision;
      draft.text = `${draft.text.slice(1)}${revision}`;
      switch (revision % 5) {
        case 0:
          values.reverse();
          break;
        case 1:
          values.push({ id: 100 + revision, score: revision });
          break;
        case 2:
          values.shift();
          break;
        case 3: {
          const row = values[revision % values.length];
          if (row === undefined) throw new Error("expected a row");
          row.score = revision;
          break;
        }
        default:
          values.splice(1, 1, { id: 200 + revision, score: revision });
      }
    });
    batches.push(ops);
    current = value;
  }

  let replayed = initial;
  for (const batch of batches) replayed = applyImmutable(replayed, batch);
  expect(replayed).toEqual(current);
});

// Chord's version also fed `applyImmutableBatches` a failing and an invalid
// generator; Matter applies one array of operations, so those cases are gone.
test("does not expose partial application when validation fails", () => {
  const base = freezeDeep({ nested: { value: 1 } });
  expect(() =>
    applyImmutable(base, [
      ["s", ["nested", "value"], 2],
      ["s", ["constructor", "prototype", "polluted"], true],
    ]),
  ).toThrow(UNSAFE);
  expect(base.nested.value).toBe(1);
  expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

  const { target, reads } = trapTarget();
  expect(() => applyImmutable(target, [["s", "bad-path", 1] as never])).toThrow(/path/);
  expect(reads()).toBe(0);

  expect(() => applyImmutable({ values: [] }, [["s", ["values", "missing", "value"], 1]])).toThrow(
    UNRESOLVABLE,
  );
  expect(() => applyImmutable({ values: [{}] }, [["s", ["values", "0", "value"], 1]])).toThrow(
    UNSAFE,
  );
});

test("allows one immutable batch to fan out without mutating shared payloads", () => {
  const payload = freezeDeep({ nested: { value: 1 } });
  const operations: readonly Op[] = [
    ["s", ["placed"], payload],
    ["s", ["placed", "nested", "value"], 2],
  ];
  const base = freezeDeep({ placed: null as typeof payload | null });
  const first = applyImmutable(base, operations);
  const second = applyImmutable(base, operations);
  expect(first).toEqual(second);
  expect(first).not.toBe(second);
  expect(first.placed).not.toBe(second.placed);
  expect(payload.nested.value).toBe(1);
});

test("copies a wide object once rather than once per repeated write", () => {
  const width = 20_000;
  const base: Record<string, JsonValue> = {};
  for (let index = 0; index < width; index++) base[`field${index}`] = index;
  const operations: Op[] = Array.from(
    { length: 1_000 },
    (_, index): Op => ["s", [`field${index}`], -index],
  );
  const originalKeys = Object.keys;
  let shallowCopies = 0;
  Object.keys = ((value: object): string[] => {
    shallowCopies++;
    return originalKeys(value);
  }) as typeof Object.keys;
  let result: Record<string, JsonValue>;
  try {
    result = applyImmutable(base, operations);
  } finally {
    Object.keys = originalKeys;
  }

  expect(result.field999).toBe(-999);
  expect(base.field999).toBe(999);
  expect(shallowCopies).toBe(1);
});

test("rejects unsafe and malformed paths", () => {
  expect(() => applyImmutable({ values: [1] }, [["s", ["values", 3], 2]])).toThrow(UNSAFE);
  expect(() => applyImmutable([1, 2], [["m", [], [0, 0]]])).toThrow(/bijection/);
});

test("does not run inherited setters", () => {
  Object.defineProperty(Object.prototype, "trap", {
    set() {
      throw new Error("inherited setter ran");
    },
    configurable: true,
  });
  try {
    expect(applyImmutable({}, [["s", ["trap"], 1]])).toEqual({ trap: 1 });
  } finally {
    delete (Object.prototype as Record<string, unknown>).trap;
  }
});

test("allows reserved names inside values without prototype pollution", () => {
  const value = JSON.parse('{"__proto__":{"z":1}}') as JsonValue;
  const out = applyImmutable({}, [["s", ["value"], value]]);
  expect(Object.hasOwn((out as { value: object }).value, "__proto__")).toBe(true);
  expect(({} as Record<string, unknown>).z).toBeUndefined();
});

test("writes an existing index and appends exactly one past the end", () => {
  expect(applyImmutable({ values: [1, 2, 3] }, [["s", ["values", 1], 9]])).toEqual({
    values: [1, 9, 3],
  });
  expect(applyImmutable({ values: [1, 2, 3] }, [["s", ["values", 3], 9]])).toEqual({
    values: [1, 2, 3, 9],
  });
});

test("rejects gaps, huge indices, and string-spelled indices", () => {
  expect(() => applyImmutable({ values: [1, 2, 3] }, [["s", ["values", 5], 9]])).toThrow(UNSAFE);
  expect(() => applyImmutable({ values: [] }, [["s", ["values", 4_294_967_290], 1]])).toThrow(
    UNSAFE,
  );
  expect(() => applyImmutable({ values: [1] }, [["s", ["values", "0"], 9]])).toThrow(UNSAFE);
  expect(() => applyImmutable({ values: ["a"] }, [["a", ["values", "0"], "b"]])).toThrow(UNSAFE);
});

test("allows explicit growth values and rejects deletion past the end", () => {
  expect(applyImmutable({ values: [1] }, [["p", ["values"], 1, 0, [null, null, 9]]])).toEqual({
    values: [1, null, null, 9],
  });
  expect(() => applyImmutable({ values: [1] }, [["d", ["values", 1]]])).toThrow(UNRESOLVABLE);
});

test("applies large splice payloads without spreading them at once", () => {
  const items = Array<JsonValue>(300_000).fill(null);
  const result = applyImmutable({ values: [] as JsonValue[] }, [["p", ["values"], 0, 0, items]]);
  expect(result.values).toHaveLength(items.length);
});

test("rejects unknown verbs, malformed tuples, paths, and splice payloads", () => {
  expect(() => applyImmutable({ value: 1 }, [["ZZZ", ["value"], 9] as never])).toThrow(
    /unknown op verb/,
  );
  expect(() =>
    applyImmutable({ values: [1] }, [["p", ["values"], 0, 0, "not-an-array"] as never]),
  ).toThrow(/p items/);
  expect(() => applyImmutable({ value: 1 }, [["s", "value", 9] as never])).toThrow(
    /path is not an array/,
  );
  expect(() => applyImmutable({ value: 1 }, [{ op: "s" } as never])).toThrow(/not a tuple/);
  expect(() => applyImmutable({ value: 1 }, [null as never])).toThrow(/not a tuple/);
});

test("rejects invalid append and truncation operations", () => {
  expect(() => applyImmutable({ value: 1 }, [["a", ["missing"], "x"]])).toThrow(UNRESOLVABLE);
  expect(() => applyImmutable({ value: 1 }, [["a", ["value"], "x"]])).toThrow(UNRESOLVABLE);
  expect(() => applyImmutable({ value: "abc" }, [["t", ["value"], -1]])).toThrow(/t shape/);
});

test("clamps splice removal past the end", () => {
  expect(applyImmutable({ values: [1, 2] }, [["p", ["values"], 0, 1e9, []]])).toEqual({
    values: [],
  });
});

// Chord called its validator directly; Matter keeps it private, so it is checked
// through `applyImmutable`.
test("accepts each operation, and rejects one with its path left out or numbered", () => {
  const whole: [Op, unknown][] = [
    [["r", { value: 1 }], undefined],
    [["s", ["value"], 1], {}],
    [["d", ["value"]], { value: 1 }],
    [["a", ["value"], "x"], { value: "" }],
    [["t", ["value"], 2], { value: "abc" }],
    [["p", ["value"], 0, 0, []], { value: [] }],
    [["m", ["value"], [0]], { value: [1] }],
  ];
  for (const [operation, target] of whole)
    expect(() => applyImmutable(target, [operation])).not.toThrow();

  const short = [
    ["s", 1],
    ["d"],
    ["a", "x"],
    ["t", 2],
    ["p", 0, 0, []],
    ["#", 0, ["value"]],
    ["s", 0, 1],
  ] as never[];
  for (const operation of short) {
    const { target, reads } = trapTarget();
    expect(() => applyImmutable(target, [operation])).toThrow(TypeError);
    expect(reads()).toBe(0);
  }
});

test("does not recursively inspect operation payloads", () => {
  expect(() => applyImmutable({}, [["s", ["value"], new Map()] as never])).not.toThrow();
  expect(() => applyImmutable({}, [["r", new Date()] as never])).not.toThrow();
});
