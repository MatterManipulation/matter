// What one `state.change` on 10,000 rows costs, by hand, never in CI.
//
//   pnpm state:bench [other checkout]
//
// Pairs this checkout with another (with itself: the machine's own noise), a
// fresh process a run, the two taking turns at going first. Each line runs with
// the rows' schema, as a quark's does, and with one that checks nothing, where
// the engine's own cost shows: the check of 10,000 rows is most of a write.
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { quarkState, watchedOf } from "../src/quark-host/quark-state.ts";
import { defineService } from "../src/sdk/service.ts";
import type { Op } from "../src/state/delta/index.ts";

const ROWS = 10_000;
const SAMPLES = 40;
const WARMUP = 15;
const ROUNDS = 8;
/** Changes timed together where one is too short to time, on one state. */
const TOGETHER = { checked: 10, bare: 100 };
const TAIL = 16_384;

const Rows = Schema.Struct({
  rows: Schema.mutable(Schema.Array(Schema.Struct({ id: Schema.Int, label: Schema.String }))),
  log: Schema.String,
});
type Draft = { rows: { id: number; label: string }[]; log: string };
const States = defineService("bench", { checked: Rows, bare: Schema.Unknown });

const row = (id: number) => ({ id, label: `item-${id}` });
const initial = (): Draft => ({
  // 7,919 is prime, so every id appears once, in no order a sort could skip.
  rows: Array.from({ length: ROWS }, (_, at) => row((at * 7_919) % ROWS)),
  log: Array.from({ length: TAIL / 16 }, (_, line) => `line ${line}`.padEnd(15).concat("\n")).join(
    "",
  ),
});
const spots = Array.from({ length: 100 }, (_, spot) => spot * 100);

/** Lines whose second change on one state isn't the first one's work. */
const ALONE = new Set(["sort", "every row", "10,000 shift+push pairs"]);
const LINES: Record<string, (draft: Draft) => void> = {
  field: ({ rows }) => {
    const found = rows[ROWS / 2];
    if (found) found.label += "x";
  },
  append: ({ rows }) => void rows.push(row(ROWS)),
  unshift: ({ rows }) => void rows.unshift(row(ROWS)),
  replace: ({ rows }) => void rows.splice(ROWS / 2, 1, row(ROWS)),
  sort: ({ rows }) => void rows.sort((left, right) => left.id - right.id),
  reverse: ({ rows }) => void rows.reverse(),
  "every row": ({ rows }) => {
    for (const each of rows) each.label = "changed";
  },
  "100 separated splices": ({ rows }) => {
    for (const spot of spots) rows.splice(spot, 1, row(ROWS + spot));
  },
  "rolling text": (draft) => {
    draft.log = `${draft.log}a line of a script's output\n`.slice(-TAIL);
  },
  "10,000 shift+push pairs": ({ rows }) => {
    for (let pair = 0; pair < ROWS; pair++) {
      rows.shift();
      rows.push(row(ROWS + pair));
    }
  },
};

interface Measured {
  readonly ms: number;
  readonly ops: number;
  readonly bytes: number;
}
const median = (values: readonly number[]) =>
  values.toSorted((left, right) => left - right)[values.length >> 1] ?? Number.NaN;

const sample = (
  ref: typeof States.checked | typeof States.bare,
  mutate: (draft: Draft) => void,
  times: number,
) =>
  Effect.gen(function* () {
    const state = yield* quarkState("").memory(ref as typeof States.checked, initial());
    let sent: readonly Op[] = [];
    watchedOf(state)?.watch((ops) => {
      sent = ops;
    });
    const started = performance.now();
    for (let time = 0; time < times; time++) yield* state.change(mutate as never);
    return { ms: (performance.now() - started) / times, sent };
  }).pipe(Effect.scoped);

/** This checkout's medians, by line. */
function measured(): Record<string, Measured> {
  const found: Record<string, Measured> = {};
  for (const [line, mutate] of Object.entries(LINES))
    for (const [kind, ref] of [
      ["checked", States.checked],
      ["bare", States.bare],
    ] as const) {
      const runs = Array.from({ length: SAMPLES }, () =>
        Effect.runSync(sample(ref, mutate, ALONE.has(line) ? 1 : TOGETHER[kind])),
      );
      const sent = runs.at(-1)?.sent ?? [];
      found[`${line}, ${kind}`] = {
        ms: median(runs.slice(WARMUP).map(({ ms }) => ms)),
        ops: sent.length,
        bytes: JSON.stringify(sent).length,
      };
    }
  return found;
}

async function compare(checkouts: readonly [string, string]): Promise<void> {
  const run = async (checkout: string) =>
    JSON.parse(
      (
        await promisify(execFile)(process.execPath, ["scripts/state-bench.ts", "--run"], {
          cwd: checkout,
        })
      ).stdout,
    ) as Record<string, Measured>;
  const rounds: [Record<string, Measured>, Record<string, Measured>][] = [];
  for (let round = 0; round < ROUNDS; round++) {
    const [first, second] = round % 2 ? [1, 0] : [0, 1];
    const pair = {} as Record<number, Record<string, Measured>>;
    for (const side of [first, second] as const) pair[side] = await run(checkouts[side] as string);
    rounds.push([pair[0], pair[1]] as [Record<string, Measured>, Record<string, Measured>]);
  }
  console.log(`A ${checkouts[0]}\nB ${checkouts[1]}`);
  for (const line of Object.keys(rounds[0]?.[0] ?? {})) {
    const sides = ([0, 1] as const).map((side) =>
      rounds.map((pair) => pair[side][line] as Measured),
    );
    const ratios = rounds.map(([a, b]) => (b[line]?.ms ?? 0) / (a[line]?.ms ?? 0));
    const shown = sides.map((runs) => {
      const last = runs.at(-1);
      return `${median(runs.map(({ ms }) => ms)).toFixed(3)} ms ${last?.ops} ops ${last?.bytes} B`;
    });
    console.log(
      `${line}: A ${shown[0]} | B ${shown[1]} | B/A ${median(ratios).toFixed(2)} (${Math.min(...ratios).toFixed(2)}-${Math.max(...ratios).toFixed(2)})`,
    );
  }
}

const [argument] = process.argv.slice(2);
if (argument === "--run") console.log(JSON.stringify(measured()));
else await compare([resolve("."), resolve(argument ?? ".")]);
