import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { applyImmutable, type JsonValue, type Op, overlap } from "../src/state/delta/index.ts";
import { record, replace } from "../src/state/delta/record.ts";

const options = { arbitrary: { seed: "matter-delta-20261111", runs: 100, size: 12 } };
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
// Schema's recursive JSON generator reaches nested objects, arrays and every scalar.
// Normalise through JSON so -0, which the transport writes as 0, isn't a separate value.
const json = Arbitrary.schema(Schema.MutableJson).pipe(Arbitrary.map(clone));
const text = Schema.String.check(Schema.isMaxLength(96));
const index = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1024 }));

function replay<T>(base: T, ops: readonly Op[]): T {
  return applyImmutable(clone(base), clone(ops));
}

it.effect.prop(
  "a replacement from any JSON a to b replays directly and through the wire",
  { a: json, b: json },
  ({ a, b }) =>
    Effect.sync(() => {
      // A recorded root is a container; its value member covers scalar transitions too.
      const base = { value: a };
      const { value, ops } = record(base, (draft) => {
        draft.value = b;
      });
      expect(value).toEqual({ value: b });
      expect(applyImmutable({ value: a }, ops)).toEqual({ value: b });
      expect(replay({ value: a }, ops)).toEqual({ value: b });
      expect(base).toEqual({ value: a });
    }),
  options,
);

it.effect.prop(
  "setting a JSON value to itself emits no delta and preserves the immutable root",
  { value: json },
  ({ value }) =>
    Effect.sync(() => {
      const base = { value };
      const same = record(base, (draft) => {
        draft.value = clone(value);
      });
      expect(same.ops).toEqual([]);
      expect(same.value).toBe(base);
      const replaced = replace(base, clone(base));
      expect(replaced.ops).toEqual([]);
      expect(replaced.value).toBe(base);
    }),
  options,
);

const edit = Schema.Struct({
  kind: Schema.Literals(["insert", "remove", "reverse", "sort", "patch", "append", "trim"]),
  at: index,
  text,
  value: Schema.MutableJson,
});
type Edit = typeof edit.Type;
type Row = { id: number; value: JsonValue; text: string };
type State = { rows: Row[]; nested: { text: string }; untouched: { value: JsonValue } };

// There is no id/key matcher: list operations retain the draft's entries. Reverse
// and sort exercise its permutation plan; splice exercises removal/insertion runs.
// A native mutable copy is the oracle, independent of made and its ops.
function editState(state: State, edits: readonly Edit[]): void {
  for (const [step, edit] of edits.entries()) {
    const at = edit.at % Math.max(1, state.rows.length);
    switch (edit.kind) {
      case "insert":
        state.rows.splice(at, 0, { id: -step - 1, value: clone(edit.value), text: edit.text });
        break;
      case "remove":
        state.rows.splice(at, 1);
        break;
      case "reverse":
        state.rows.reverse();
        break;
      case "sort":
        state.rows.sort((a, b) => a.id - b.id);
        break;
      case "patch": {
        const row = state.rows[at];
        if (row) row.value = clone(edit.value);
        break;
      }
      case "append":
        state.nested.text += edit.text;
        break;
      case "trim":
        state.nested.text = state.nested.text.slice(edit.at % (state.nested.text.length + 1));
        break;
    }
  }
}

it.effect.prop(
  "nested edits and list moves, insertions and removals replay and preserve untouched branches",
  {
    values: Arbitrary.array(json, { minLength: 3, maxLength: 48 }),
    edits: Schema.Array(edit).check(Schema.isMaxLength(24)),
    untouched: json,
  },
  ({ values, edits, untouched }) =>
    Effect.sync(() => {
      const base: State = {
        rows: values.map((value, id) => ({ id, value, text: "row" })),
        nested: { text: "original text" },
        untouched: { value: untouched },
      };
      const before = clone(base);
      const expected = clone(base);
      // Each case reaches movement, insertion, removal and append/trim even when
      // the generated tail shrinks to empty. The tail composes these in new orders.
      const commands: Edit[] = [
        { kind: "reverse", at: 0, text: "", value: null },
        { kind: "insert", at: 1, text: "new", value: null },
        { kind: "remove", at: 0, text: "", value: null },
        { kind: "append", at: 0, text: " more", value: null },
        { kind: "trim", at: 3, text: "", value: null },
        ...edits,
      ];
      editState(expected, commands);
      const { value: made, ops } = record(base, (draft) => {
        editState(draft, commands);
      });
      expect(made).toEqual(expected);
      const applied = applyImmutable(base, ops);
      expect(applied).toEqual(expected);
      expect(replay(base, ops)).toEqual(expected);
      expect(applied.untouched).toBe(base.untouched);
      expect(made.untouched).toBe(base.untouched);
      expect(base).toEqual(before);
    }),
  options,
);

// These sizes straddle the 256-dirty-row dense-splice threshold, the 128-node
// simple-object path, and the 4096-operation whole-root fallback. Fixed bounds
// keep even the fallback cases small; they are separate properties, so every
// boundary runs rather than depending on a rare choice in the recursive JSON.
for (const size of [127, 128, 129, 255, 256, 257, 4095, 4096, 4097]) {
  it.effect.prop(
    `replays ${size} dirty object nodes across the operation and materialisation thresholds`,
    { value: json },
    ({ value }) =>
      Effect.sync(() => {
        const base = Object.fromEntries(
          Array.from({ length: size }, (_, key) => [`row-${key}`, { value: null as JsonValue }]),
        );
        const { value: made, ops } = record(base, (draft) => {
          for (const row of Object.values(draft)) row.value = { changed: clone(value) };
        });
        const expected = Object.fromEntries(
          Object.keys(base).map((key) => [key, { value: { changed: value } }]),
        );
        expect(made).toEqual(expected);
        expect(applyImmutable(base, ops)).toEqual(expected);
        expect(replay(base, ops)).toEqual(expected);
        if (size > 4096) expect(ops).toEqual([["r", expected]]);
        expect(Object.values(base).every((row) => row.value === null)).toBe(true);
      }),
    { arbitrary: { ...options.arbitrary, runs: 4, size: 3 } },
  );
}

for (const size of [255, 256, 257, 512]) {
  it.effect.prop(
    `replays a dense update of ${size} rows and keeps the unchanged tail`,
    { increment: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })) },
    ({ increment }) =>
      Effect.sync(() => {
        const base = { rows: Array.from({ length: size + 1 }, (_, id) => ({ id, n: 0 })) };
        const { value: made, ops } = record(base, (draft) => {
          for (const row of draft.rows.slice(0, size)) row.n = increment;
        });
        const expected = {
          rows: base.rows.map((row, at) => ({ ...row, n: at < size ? increment : 0 })),
        };
        const applied = applyImmutable(base, ops);
        expect(made).toEqual(expected);
        expect(applied).toEqual(expected);
        expect(replay(base, ops)).toEqual(expected);
        expect(applied.rows[size]).toBe(base.rows[size]);
        expect(made.rows[size]).toBe(base.rows[size]);
        expect(base.rows.every((row) => row.n === 0)).toBe(true);
      }),
    { arbitrary: { ...options.arbitrary, runs: 12 } },
  );
}

it.effect.prop(
  "bounded overlap always denotes an exact suffix and prefix",
  { a: text, b: text, scan: index },
  ({ a, b, scan }) =>
    Effect.sync(() => {
      const shared = overlap(a, b, scan);
      expect(shared).toBeGreaterThanOrEqual(0);
      expect(shared).toBeLessThanOrEqual(Math.min(a.length, b.length, scan));
      expect(a.slice(a.length - shared)).toBe(b.slice(0, shared));
    }),
  options,
);

it.effect.prop(
  "long root arrays replay movement and splices as well as nested row edits",
  {
    length: Schema.Int.check(Schema.isBetween({ minimum: 256, maximum: 512 })),
    value: json,
    edits: Schema.Array(edit).check(Schema.isMaxLength(12)),
  },
  ({ length, value, edits }) =>
    Effect.sync(() => {
      const base = Array.from({ length }, (_, id) => ({ id, value: clone(value), text: "row" }));
      const before = clone(base);
      const expected = clone(base);
      const { value: made, ops } = record(base, (draft) => {
        const commands: Edit[] = [
          { kind: "reverse", at: 0, text: "", value: null },
          { kind: "insert", at: length / 2, text: "inserted", value: null },
          { kind: "remove", at: 0, text: "", value: null },
          { kind: "patch", at: 1, text: "", value: false },
          ...edits,
        ];
        const state = (rows: Row[]): State => ({
          rows,
          nested: { text: "" },
          untouched: { value: null },
        });
        editState(state(expected), commands);
        editState(state(draft), commands);
      });
      expect(made).toEqual(expected);
      expect(applyImmutable(base, ops)).toEqual(expected);
      expect(replay(base, ops)).toEqual(expected);
      expect(base).toEqual(before);
    }),
  { arbitrary: { ...options.arbitrary, runs: 12, size: 4 } },
);
