import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Unsaved } from "./file.ts";
import { HomeFiles } from "./home-files.ts";

const FILE = "door.json";

/** The port of every Matter's address on the person's Tailscale network, so
 * another of their computers finds Matter by the computer's Tailscale name
 * alone (Add a computer). Serve's port on the tailnet, never one bound here,
 * and none of the three Funnel opens (443, 8443, 10000). */
export const ADDRESS_PORT = 7345;

const port = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }));
/** What `door.json` keeps: the door's port where its listener binds at
 * 127.0.0.1, which Tailscale Serve forwards `ADDRESS_PORT` to. `forward` is
 * there while the person's Remote access switch is on: Matter forwards the
 * address port to the door while it runs. */
const formatSchema = Schema.Struct({
  door: port,
  forward: Schema.optional(Schema.Literal(true)),
});

/** The two ports Matter is reached at: the compiled tailnet address port
 * (`ADDRESS_PORT`) and the persisted local door port, plus whether Serve
 * forwarding is on. */
export interface DoorPorts {
  readonly address: typeof ADDRESS_PORT;
  readonly door: number;
  readonly forward?: true;
}

/** Where this home's door was reached before this start, when another program
 * held its kept port: its own forward there is this home's to replace. */
export interface LeftPorts {
  readonly door?: number;
}

/** The door listening, where, and where it was before, if that moved. */
interface DoorListening<A> {
  readonly served: A;
  readonly ports: DoorPorts;
  readonly left: LeftPorts;
}

/** A listen that failed only because another program holds the port. */
const taken = (failure: { readonly cause: unknown }) =>
  (failure.cause as NodeJS.ErrnoException | undefined)?.code === "EADDRINUSE";

/**
 * Listens on the door's kept port, and keeps where it listens: a first
 * start, or one whose `door.json` can't be read (said in the log, and
 * replaced), takes the port the system picks for the door; a start whose kept
 * port another program holds takes another for the door, keeps it, and says so
 * in the log. The address's port is always `ADDRESS_PORT`. The file is written
 * before anything is told the port, and a write that fails fails the start:
 * no Matter listens elsewhere than the file says.
 */
export const listenKept = <
  A extends { readonly port: number },
  E extends { readonly cause: unknown },
  R,
>(
  listen: (port: number) => Effect.Effect<A, E, R>,
): Effect.Effect<DoorListening<A>, E | Unsaved, R | HomeFiles> =>
  Effect.gen(function* () {
    const files = yield* HomeFiles;
    const kept = yield* files
      .read(FILE, formatSchema)
      .pipe(
        Effect.catch((unreadable) =>
          Effect.as(
            Effect.logWarning(
              `${FILE} couldn't be read, so the door takes a new port and keeps it over it: ${unreadable.report}`,
            ),
            undefined,
          ),
        ),
      );
    const served = yield* kept === undefined
      ? listen(0)
      : listen(kept.door).pipe(Effect.catchIf(taken, () => listen(0)));
    const stored = {
      door: served.port,
      ...(kept?.forward ? { forward: true as const } : {}),
    };
    const ports: DoorPorts = { address: ADDRESS_PORT, ...stored };
    const moved = kept !== undefined && kept.door !== ports.door;
    if (kept === undefined || moved) yield* files.write(FILE, formatSchema, stored);
    if (moved)
      yield* Effect.logWarning(
        `Another program holds port ${kept.door}, so Matter listens on ${ports.door}: with Remote access on, its forward follows.`,
      );
    const left: LeftPorts = moved ? { door: kept.door } : {};
    return { served, ports, left };
  });

/** Keeps the person's Remote access switch with the door port, whole. */
export const keepForward = ({ door }: DoorPorts, on: boolean) =>
  HomeFiles.use((files) =>
    files.write(FILE, formatSchema, on ? { door, forward: true } : { door }),
  );
