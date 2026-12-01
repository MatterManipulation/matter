import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import type { DriverSession, MatterTools } from "../drivers/engine.ts";
import { loggedAccount } from "../engine-failures.ts";
import type { Live } from "./connection.ts";

/** How a watcher looks again while Matter's tools don't reach its engine:
 * `tries` times, the first after `firstMs`, each wait twice the last, with
 * jitter; a reconnect at each where the engine says they failed, never while
 * it still connects; then the person's line, with Reconnect. */
export const TOOLS_REPAIR = { firstMs: 1_000, tries: 3 };
/** The longest a status read or a reconnect may take before it counts as a
 * failed try: an engine that doesn't answer is no answer. */
const ASK_MS = 10_000;

/** What the agent is told before its next prompt, once per native session,
 * when its tools went and when they are back. A restart of Matter forgets
 * what was told, so the first never strands a model that hears no second. */
export const TOOLS_WENT =
  "Matter: its tools don't reach this session right now. Try a call again when you next need one; the person also has Reconnect beside the conversation, which keeps this conversation. A new session isn't needed.";
export const TOOLS_BACK = "Matter: its tools reach this session again.";

/** The wait before try `tries`: exponential, from a minimum, with jitter. */
const delay = (tries: number, random: number) =>
  Duration.millis(TOOLS_REPAIR.firstMs * 2 ** (tries - 1) * (1 + random / 2));

type Tools = NonNullable<DriverSession["matterTools"]>;
/** A watcher's reading: the engine's, or none it gave. */
type Reading = MatterTools | "unsaid" | "unread";

/**
 * Matter's tools in a conversation: one watcher per live connection, the only
 * reader of its engine's connection to Matter's endpoint and the only writer
 * of what the conversation shows of it. Everything else pokes it ("look
 * again", never a value): its open, each turn's start, a failed call of
 * Matter's. A poke that comes while it looks waits as one more look, so no
 * reading can overtake a newer one. Its verdict is the session's
 * (`toolsLost`), which a connection that replaces this one keeps until its
 * own watcher says they reach it; the connection itself only records that its
 * watcher has answered (`Live.toolsAnswered`).
 *
 * Matter's endpoint serves from before any agent process starts (it starts on
 * a request, all of which come once the routes are attached) until Matter
 * begins to quit, when it answers `MATTER_QUITTING` before the engines stop:
 * a watcher that meets that ends with its connection, which says why.
 */
export function makeMatterTools(port: {
  readonly toolsLost: Ref.Ref<boolean>;
  /** The connection live now, if any: a replaced one's watcher writes nothing. */
  readonly current: Effect.Effect<Live | undefined>;
  readonly changed: () => void;
  readonly log: (text: string) => void;
}) {
  const ask = <A, E>(effect: Effect.Effect<A, E>, what: string) =>
    effect.pipe(
      Effect.timeout(ASK_MS),
      Effect.tapError((error) => Effect.sync(() => port.log(`${what}: ${loggedAccount(error)}`))),
    );
  const read = (tools: Tools): Effect.Effect<Reading> =>
    ask(tools.read, "Matter's tools").pipe(
      Effect.map((state) => state ?? "unsaid"),
      Effect.catch(() => Effect.succeed("unread" as const)),
    );
  /** One look: until the engine says they reach it, or the tries run out. */
  const look = Effect.fn("MatterTools.look")(function* (tools: Tools) {
    let now = yield* read(tools);
    for (let tries = 1; tries <= TOOLS_REPAIR.tries && now !== "connected"; tries++) {
      // Nothing else can be tried where the engine can't connect again.
      if (now === "lost" && !tools.reconnect) break;
      yield* Effect.sleep(delay(tries, yield* Random.next));
      // Only a connection that failed is made again: one still being made is
      // waited for, and one Matter couldn't read is read again.
      if (now === "lost" && tools.reconnect)
        yield* ask(tools.reconnect, "reconnect").pipe(Effect.ignore);
      now = yield* read(tools);
    }
    return now;
  });
  /** What the watcher of `live` says once it has looked. */
  const answer = (live: Live, now: Reading) =>
    Effect.gen(function* () {
      if ((yield* port.current) !== live) return;
      live.toolsAnswered = true;
      // An engine that never said keeps what the conversation shows.
      if (now !== "unsaid") yield* Ref.set(port.toolsLost, now !== "connected");
      port.changed();
    });
  const watch = (live: Live, tools: Tools, pokes: Queue.Dequeue<void>) =>
    Effect.forever(
      Queue.take(pokes).pipe(
        Effect.andThen(look(tools)),
        Effect.flatMap((now) => answer(live, now)),
      ),
    );
  return {
    /** The engine of `live` has news of Matter's tools: its watcher, started
     * at the first, looks again. Run in the conversation's lane. */
    poke: (live: Live) =>
      Effect.gen(function* () {
        const tools = live.session.matterTools;
        if (!tools) return;
        if (!live.toolsPokes) {
          const pokes = yield* Queue.sliding<void>(1);
          live.toolsPokes = pokes;
          yield* watch(live, tools, pokes).pipe(Effect.forkIn(live.link.scope));
        }
        yield* Queue.offer(live.toolsPokes, undefined);
      }),
  };
}

/** The line the agent hears before its next prompt: once to a native session
 * when its tools are lost, and once to the same one when they are back
 * (`heard`: the native sessions told they were lost). A new native session
 * (`/clear`, or one Matter starts anew) has heard nothing. */
export const toolsNews = (
  heard: Ref.Ref<ReadonlySet<string>>,
  session: string,
  lost: boolean,
): Effect.Effect<string | undefined> =>
  Ref.modify(heard, (told): [string | undefined, ReadonlySet<string>] => {
    if (lost === told.has(session)) return [undefined, told];
    const next = new Set(told);
    if (lost) next.add(session);
    else next.delete(session);
    return [lost ? TOOLS_WENT : TOOLS_BACK, next];
  });
