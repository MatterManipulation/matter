import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { DESK, type DeskService, deskFailure } from "../contract/desk.ts";
import { type CodedFailure, type MatterFailure, matterFailure } from "../sdk/coded-error.ts";
import { ClientGone } from "./connection.ts";
import type { Connections } from "./connections.ts";

/** No desk is connected: what only a desktop can do waits for none. */
export class DeskUnavailable extends matterFailure<DeskUnavailable>()("DESK_UNAVAILABLE", {
  message: "This needs Matter open on a desktop",
}) {}

/** Why a call of the desk got no answer: none was connected, or it went
 * before it answered. */
export type DeskGone = DeskUnavailable | ClientGone;

type Calls = typeof DESK.calls;
interface Entry {
  readonly args: Schema.Top;
  readonly result: Schema.Top;
  readonly failure: Schema.Top;
}

const STRICT = { onExcessProperty: "error" } as const;

/** A failure the desk answered `path` with, as the entry gives it; one it
 * doesn't give is the desk's bug, a defect. */
const failedAs = (path: string, entry: Entry, failure: CodedFailure) => {
  if (failure instanceof ClientGone) return Effect.fail(failure);
  const known = deskFailure(entry.failure, failure as MatterFailure);
  return known === undefined
    ? Effect.die(new Error(`The desk answered ${path} with ${failure.code}, which it doesn't give`))
    : Effect.fail(known);
};

/** One call of the desk's table, on the desk's connection when it is asked:
 * its arguments checked by its schema before they leave, its answer read by
 * its result's, and its failure its class again. Interrupted, it is
 * cancelled on the desk. */
const called = (connections: Connections["Service"], path: string, entry: Entry, args: unknown) =>
  Effect.suspend(() => {
    const desk = connections.desk();
    if (!desk) return Effect.fail(new DeskUnavailable());
    // The table's types made the call: a value its checks refuse is the server's bug.
    return Schema.encodeUnknownEffect(entry.args as Schema.Codec<unknown, readonly unknown[]>)(
      args,
    ).pipe(
      Effect.orDie,
      Effect.flatMap((sent) =>
        desk.ask(path, sent).pipe(Effect.catch((failure) => failedAs(path, entry, failure))),
      ),
      // An answer its schema refuses is the desk's bug.
      Effect.flatMap((answer) =>
        Effect.orDie(
          Schema.decodeUnknownEffect(entry.result as Schema.Codec<unknown>, STRICT)(answer),
        ),
      ),
    );
  });

/**
 * The desk service `service` as the server calls it: each member a call of
 * the desk's connection (`Connections.desk`), by its path in the table
 * (`service.member`). With no desk connected, a call fails
 * `DESK_UNAVAILABLE` at once; a desk that goes before it answers fails it
 * `CLIENT_GONE`. Nothing the desk held is kept for the next one.
 */
export const deskOf = <K extends keyof Calls>(
  connections: Connections["Service"],
  service: K,
): DeskService<K, DeskGone> =>
  Object.fromEntries(
    Object.entries(DESK.calls[service] as Record<string, Entry>).map(([member, entry]) => {
      const path = `${service}.${member}`;
      const takes = (entry.args as unknown as Schema.Tuple<readonly Schema.Top[]>).elements.length;
      return [
        member,
        takes === 0
          ? called(connections, path, entry, [])
          : (...args: unknown[]) => called(connections, path, entry, args),
      ];
    }),
  ) as DeskService<K, DeskGone>;
