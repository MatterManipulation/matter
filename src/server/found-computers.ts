import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { PAIR_HEADER, PAIR_PATH } from "../contract/computer-paths.ts";
import type { FoundComputer, FoundView } from "../contract/computers.ts";
import { asked } from "../contract/forwarded.ts";
import type { Connection } from "../door/connection.ts";
import {
  machineName,
  type Peer,
  type TailnetFailure,
  type Tailscale,
  tailscale,
} from "../door/tailnet.ts";
import { ADDRESS_PORT } from "../home/door-ports.ts";
import { type Listeners, listeners } from "../listeners.ts";
import { pollerOf } from "../quark-host/poller.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { problemOf } from "../sdk/problems.ts";
import { Computers, type Reach } from "./computers.ts";

/** How often Add a computer looks again while it is open. */
const FIND_EVERY = Duration.seconds(15);
/** How long one computer has to answer whether Matter runs there. */
const PROBE_WITHIN = Duration.seconds(3);
/** How many computers are asked at once. */
const PROBES_AT_ONCE = 4;

/** The computer a knock names isn't one of the person's own online on
 * their Tailscale network now. */
class ComputerNotOnNetwork extends matterFailure<ComputerNotOnNetwork>()(
  "COMPUTER_NOT_ON_NETWORK",
  {
    message: "Matter couldn't find that computer on your Tailscale network.",
    guidance: "Check that it is on and signed in to Tailscale, then try again.",
  },
) {}

/** Where Matter's address is on `peer`: every Matter's is at `ADDRESS_PORT`. */
const originOf = ({ name }: Peer) => `https://${name}:${ADDRESS_PORT}`;

/**
 * The person's own other computers on their Tailscale network that run
 * Matter and aren't added here, for Add a computer: read only while a page
 * shows it, once as the first opens, then every 15 seconds, never two reads
 * at once and less often after a failure (`pollerOf`), every page reading
 * the one view. A read is one run of `tailscale status` and a `HEAD` of
 * each computer's pairing path at Matter's one port, through `asked`, four
 * at a time, three seconds each: one that answers `PAIR_HEADER` runs
 * Matter. Nothing else of it is asked. With no page showing it, nothing
 * runs: a read under way ends, and the view is back to looking. Reopened,
 * it reads once the declared gap (and its backoff) since the last has
 * passed. Tailscale missing, signed out or silent is said in its own words.
 */
export class FoundComputers extends Context.Service<
  FoundComputers,
  {
    readonly view: Effect.Effect<FoundView>;
    /** Hears each change of the view. */
    readonly heard: Listeners<FoundView>["heard"];
    /** A page of `connection` shows Add a computer (`shows`), or no longer
     * does, as its connection's end says too. */
    readonly showing: (connection: Connection["Service"], shows: boolean) => Effect.Effect<void>;
    /** Where the computer `peer` names (its name on the network, or one of
     * its addresses) is reached, and its machine name: read from Tailscale
     * now, one of the person's own online. */
    readonly at: (
      peer: string,
    ) => Effect.Effect<
      { readonly origin: string; readonly name: string; readonly peer: string },
      TailnetFailure | ComputerNotOnNetwork
    >;
  }
>()("@matter/FoundComputers") {
  /** Over `tailnet`, asking each computer at `reach` of its origin. */
  static readonly layerWith = (tailnet: Tailscale, reach: Reach) =>
    Layer.effect(
      FoundComputers,
      Effect.gen(function* () {
        const computers = yield* Computers;
        const looking: FoundView = { kind: "looking" };
        const view = yield* Ref.make<FoundView>(looking);
        const changed = listeners<FoundView>();
        const set = (now: FoundView) => Effect.andThen(Ref.set(view, now), changed.tell(now));
        /** The connections whose page shows Add a computer. */
        const shown = yield* Ref.make<ReadonlySet<string>>(new Set());
        const seen = yield* SubscriptionRef.make(false);

        /** Whether Matter answers at `peer`'s pairing path, within `PROBE_WITHIN`. */
        const answers = (peer: Peer) =>
          Effect.tryPromise({
            try: (signal) =>
              new Promise<boolean>((answered, failed) => {
                const origin = originOf(peer);
                const sent = asked(
                  {
                    url: Object.assign(new URL(reach(origin)), { pathname: PAIR_PATH, search: "" }),
                    host: new URL(origin).host,
                    headers: {},
                  },
                  "HEAD",
                  {},
                  (response) => {
                    response.resume();
                    answered(response.statusCode === 200 && response.headers[PAIR_HEADER] === "1");
                  },
                  signal,
                  true,
                );
                sent.on("error", failed);
                sent.end();
              }),
            // Not reached, or outside the person's own network: not found.
            catch: () => false as const,
          }).pipe(
            Effect.timeoutOption(PROBE_WITHIN),
            Effect.map((said) => Option.getOrElse(said, () => false)),
            Effect.orElseSucceed(() => false),
          );

        // One turn at a time with the sheets' showing and hiding: a read
        // whose last sheet closed sets nothing over "looking".
        const lane = yield* Semaphore.make(1);
        /** `now`, while a sheet still shows: else nothing. */
        const setShown = (now: FoundView) =>
          lane.withPermit(
            Effect.flatMap(SubscriptionRef.get(seen), (on) => (on ? set(now) : Effect.void)),
          );
        /** Done once no sheet shows: a read under way ends there. */
        const unseen = SubscriptionRef.changes(seen).pipe(
          Stream.filter((on) => !on),
          Stream.runHead,
          Effect.asVoid,
        );

        const scope = yield* Effect.scope;
        const lastFailed = yield* Ref.make(false);
        const read = Effect.gen(function* () {
          const peers = yield* tailnet.peers;
          const listed = yield* Effect.orElseSucceed(computers.listed, () => []);
          const added = new Set(
            listed.map(({ origin }) => new URL(origin).hostname.replace(/^\[|\]$/g, "")),
          );
          const found = yield* Effect.forEach(
            peers.filter(
              ({ name, addresses }) =>
                !added.has(name) && !addresses.some((address) => added.has(address)),
            ),
            (peer) =>
              Effect.map(answers(peer), (yes): FoundComputer[] =>
                yes ? [{ name: machineName(peer), peer: peer.name }] : [],
              ),
            { concurrency: PROBES_AT_ONCE },
          );
          yield* Ref.set(lastFailed, false);
          yield* setShown({ kind: "found", computers: found.flat() });
        }).pipe(
          // Tailscale unread here: said in its own words, and the pace backs off.
          Effect.tapError((failure) =>
            Effect.andThen(
              Ref.set(lastFailed, true),
              setShown({ kind: "failed", problem: problemOf(failure) }),
            ),
          ),
        );
        /** One read, ended (nothing probed after) as the last sheet closes. */
        const look = Effect.raceFirst(read, unseen);
        // Opening shows the view and lets the pace look (`seen`): the first
        // read at once, a later one once the gap since the last has passed.
        // After a Tailscale failure (whose backoff can grow to an hour),
        // reopening the sheet checks right away instead of sticking on "Looking…".
        const checkNow = yield* pollerOf(seen).every(FIND_EVERY, look, undefined);

        /** `connection` shows it or no longer does: with the last gone, the
         * read under way ends and the view is looking again. */
        const shows = (connection: string, on: boolean) =>
          lane.withPermit(
            Effect.gen(function* () {
              const before = yield* Ref.get(shown);
              const after = new Set(before);
              if (on) after.add(connection);
              else after.delete(connection);
              yield* Ref.set(shown, after);
              yield* SubscriptionRef.set(seen, after.size > 0);
              if (before.size === 0 && after.size > 0 && (yield* Ref.get(lastFailed)))
                yield* Effect.forkIn(Effect.ignore(checkNow), scope);
              if (before.size > 0 && after.size === 0) yield* set(looking);
            }),
          );

        return FoundComputers.of({
          view: Ref.get(view),
          heard: changed.heard,
          showing: (connection, on) =>
            Effect.uninterruptible(
              Effect.gen(function* () {
                const before = (yield* Ref.get(shown)).has(connection.id);
                yield* shows(connection.id, on);
                // Never left showing with nobody showing it.
                if (on && !before)
                  yield* Scope.addFinalizer(connection.scope, shows(connection.id, false));
              }),
            ),
          at: Effect.fn("FoundComputers.at")(function* (peer: string) {
            const found = (yield* tailnet.peers).find(
              ({ name, addresses }) => name === peer || addresses.includes(peer),
            );
            if (!found) return yield* new ComputerNotOnNetwork();
            return { origin: originOf(found), name: machineName(found), peer: found.name };
          }),
        });
      }),
    );

  static readonly layer = FoundComputers.layerWith(tailscale, (origin) => new URL(origin));
}
