import { type CallToolResult, CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import type { QuarkIdentity } from "../contract/quark-identity.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { InvalidInput } from "../sdk/failures.ts";
import { codedFailureIn } from "../sdk/mcp-results.ts";
import type {
  PaletteBridge,
  PaletteChange,
  PaletteEntry,
  PaletteIndex,
  PaletteRun,
  PaletteSearch,
  PaletteTarget,
} from "../sdk/palette.ts";

/**
 * How an operation the person ran from the palette ended, from its tool's
 * answer: done, its coded failure, or an unexpected one's words. A coded
 * failure's guidance stays out: the answer's is the agent's where the quark
 * gave one (`codedResult`), which no screen shows.
 */
export function paletteOutcome(answer: unknown): Awaited<ReturnType<PaletteBridge["run"]>> {
  const result: CallToolResult = CallToolResultSchema.parse(answer);
  const coded = codedFailureIn(result);
  if (coded) return { ok: false, problem: { code: coded.code, message: coded.message } };
  if (!result.isError) return { ok: true };
  const first = result.content[0];
  const said = first?.type === "text" ? first.text.trim() : "";
  return { ok: false, problem: { message: said || "It didn't work." } };
}

/** A quark's index reaches the window at most this often: a quark that
 * publishes on every change sends one index a beat, the latest. */
const PUSH_MS = 100;

class PaletteStale extends matterFailure<PaletteStale>()("PALETTE_STALE", {
  message: "That changed while you were choosing.",
  guidance: "Search again.",
}) {}
class PaletteQuarkStopped extends matterFailure<PaletteQuarkStopped>()("QUARK_NOT_RUNNING", {
  message: "Its quark isn't running.",
  guidance: "Turn it on, or wait until it has started.",
}) {}
const opensPlace = () =>
  new InvalidInput({ description: "That opens a place: the window opens it." });
type OperationFailed = PaletteStale | PaletteQuarkStopped | InvalidInput;
/** What a palette pick runs: its target, and the installation and the run
 * that published the index naming it, which alone runs it. */
interface Operation {
  readonly installation: string;
  readonly run: number;
  readonly target: Exclude<PaletteTarget, { kind: "place" }>;
}

/** An index, with the run that published it: what it names runs there
 * alone, since no later run published it. */
interface Published {
  readonly index: PaletteIndex;
  readonly run: number;
}

/** Each quark's latest index, the generation the next publish takes, and the
 * quarks whose index changed since the window last heard. */
interface Indexes {
  readonly indexes: ReadonlyMap<string, Published>;
  readonly generation: number;
  readonly due: ReadonlySet<string>;
}

/** What `run` names, as the index it was read from has it, or why it can't run. */
function operationOf(
  published: Published | undefined,
  run: PaletteRun,
  running: (installation: string) => boolean,
): Result.Result<Operation, OperationFailed> {
  if (!published || published.index.generation !== run.generation)
    return Result.fail(new PaletteStale());
  const { index } = published;
  const entry = index.entries.find(({ id }) => id === run.entry);
  const target =
    run.action === undefined
      ? entry?.target
      : entry?.actions?.find(({ id }) => id === run.action)?.target;
  if (!target) return Result.fail(new PaletteStale());
  if (target.kind === "place") return Result.fail(opensPlace());
  if (!running(index.installation)) return Result.fail(new PaletteQuarkStopped());
  return Result.succeed({ installation: index.installation, run: published.run, target });
}

/**
 * Main's palette: each quark's latest index, stamped with the installation
 * and revision that published it and a generation that grows with every
 * publish. An index outlives its quark's process, whose operations run only
 * while the quark runs, and goes once its quark is removed or another
 * revision of it is installed. Matter's window reads it whole, then hears
 * each quark's index as it changes (`changed`), one a beat.
 */
export class Palettes extends Context.Service<
  Palettes,
  {
    /** The index `identity`'s process published in `run`, in place of any
     * before, as the host checked it against the package it runs. */
    readonly published: (
      identity: QuarkIdentity,
      run: number,
      entries: readonly PaletteEntry[],
      search?: PaletteSearch,
    ) => Effect.Effect<void>;
    /** The quarks installed now: an index of one removed, or of another
     * installation or revision, goes. */
    readonly follow: (quarks: readonly QuarkIdentity[]) => Effect.Effect<void>;
    readonly snapshot: Effect.Effect<readonly PaletteIndex[]>;
    /** What `run` names, as the index it was read from has it: an operation,
     * and the installation and the run that published it, while that
     * installation's quark runs (`running`). */
    readonly operation: (
      run: PaletteRun,
      running: (installation: string) => boolean,
    ) => Effect.Effect<Operation, OperationFailed>;
    /** Hears each quark's index that changed, at most once a beat. */
    readonly changed: Listeners<PaletteChange>["heard"];
  }
>()("@matter/Palettes") {
  static readonly layer: Layer.Layer<Palettes> = Layer.effect(
    Palettes,
    Effect.gen(function* () {
      const state = yield* Ref.make<Indexes>({ indexes: new Map(), generation: 0, due: new Set() });
      const told = listeners<PaletteChange>();
      const changed = beating(state, told, yield* FiberHandle.make());
      return Palettes.of({
        published: Effect.fn("Palettes.published")(function* (
          identity: QuarkIdentity,
          run: number,
          entries: readonly PaletteEntry[],
          search?: PaletteSearch,
        ) {
          yield* Ref.update(state, (now) => ({
            ...now,
            generation: now.generation + 1,
            indexes: new Map(now.indexes).set(identity.id, {
              run,
              index: {
                quark: identity.id,
                installation: identity.installation,
                revision: identity.revision,
                generation: now.generation + 1,
                entries,
                ...(search ? { search } : {}),
              },
            }),
          }));
          yield* changed([identity.id]);
        }),
        follow: Effect.fn("Palettes.follow")(function* (quarks: readonly QuarkIdentity[]) {
          yield* changed(yield* Ref.modify(state, (now) => following(now, quarks)));
        }),
        snapshot: Effect.map(Ref.get(state), ({ indexes }) =>
          [...indexes.values()].map(({ index }) => index),
        ),
        operation: Effect.fn("Palettes.operation")(function* (
          run: PaletteRun,
          running: (installation: string) => boolean,
        ) {
          const { indexes } = yield* Ref.get(state);
          return yield* Effect.fromResult(operationOf(indexes.get(run.quark), run, running));
        }),
        changed: told.heard,
      });
    }),
  );
}

/** Marks quarks changed, and tells the window what changed since it last
 * heard on the next beat, one beat at a time. */
const beating =
  (state: Ref.Ref<Indexes>, told: Listeners<PaletteChange>, beat: FiberHandle.FiberHandle) =>
  (quarks: readonly string[]) =>
    Effect.gen(function* () {
      if (!quarks.length) return;
      yield* Ref.update(state, (now) => ({ ...now, due: new Set([...now.due, ...quarks]) }));
      const tell = Effect.gen(function* () {
        const { indexes, due } = yield* Ref.getAndUpdate(state, (now) => ({
          ...now,
          due: new Set<string>(),
        }));
        for (const quark of due)
          yield* told.tell(indexes.get(quark)?.index ?? { quark, gone: true });
      });
      yield* FiberHandle.run(beat, Effect.andThen(Effect.sleep(PUSH_MS), tell), {
        onlyIfMissing: true,
      });
    });

/** The indexes kept for `quarks`, installed now, and the quarks whose went. */
function following(now: Indexes, quarks: readonly QuarkIdentity[]): [string[], Indexes] {
  const kept = new Map(now.indexes);
  const gone: string[] = [];
  for (const [id, { index }] of now.indexes) {
    const quark = quarks.find((each) => each.id === id);
    if (quark?.installation === index.installation && quark.revision === index.revision) continue;
    kept.delete(id);
    gone.push(id);
  }
  return [gone, { ...now, indexes: kept }];
}

/** A palette entry whose tool its quark no longer has. */
export class ToolNoLongerAvailable extends matterFailure<ToolNoLongerAvailable>()(
  "UNKNOWN_OPERATION",
  { message: "That tool is no longer available." },
) {}
