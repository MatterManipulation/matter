import { randomUUID } from "node:crypto";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import type { Heard, OnePush, PushPath } from "../contract/channels.ts";
import { type CodedFailure, matterFailure } from "../sdk/coded-error.ts";
import type { Presence } from "../sdk/desktop.ts";

/** The client a call was made of went away before it answered. */
export class ClientGone extends matterFailure<ClientGone>()("CLIENT_GONE", {
  message: "The device Matter asked went away before it answered",
}) {}

/** What a transport gives the connection it opens: how it reaches its client. */
export interface Sides {
  /** Sends the client one of the table's pushes, as its kind allows: false
   * while it can't hear it. */
  readonly send: (path: PushPath, args: readonly unknown[]) => boolean;
  /** Calls the client in its turn, by a path of its own: its reply, its
   * failure in its own words, or `ClientGone`. Interrupted, the call is
   * cancelled on the client. */
  readonly ask: (path: string, args: readonly unknown[]) => Effect.Effect<unknown, CodedFailure>;
  /** Whether its page shows and has the person's focus, now. */
  readonly presence: () => Presence;
  /** What its client says of its presence; Matter's window's is its window's,
   * so what its page says changes nothing. */
  readonly report: (presence: Presence) => void;
}

/** Whose a connection is: Matter's window's, which alone is asked what only
 * a window can answer; the desk's, which the server asks what only a desktop
 * can do, and which alone tells it the desk's events; or a page of a device
 * the person paired, by that device's ID. */
export type Whose =
  | { readonly kind: "window" }
  | { readonly kind: "desk" }
  | { readonly kind: "device"; readonly device: string };

/** How a transport names whose a connection is as it opens it. */
export type Opened = "window" | "desk" | { readonly device: string };

const whoseOf = (opened: Opened): Whose =>
  typeof opened === "string" ? { kind: opened } : { kind: "device", device: opened.device };

/**
 * One client connected to the door, for as long as it is: Matter's window,
 * one per document of its page, the desk, or a paired device's page. What is
 * its own lives in its scope and ends with it: its subscriptions, the gluons
 * it shows, its quarks on screen, the reviews and app documents it opened. A handler reads it from its context, as
 * `yield* Connection`.
 */
export class Connection extends Context.Service<
  Connection,
  Whose & {
    /** Tells it from every other, in names given for it (a watch's, in its quark). */
    readonly id: string;
    /** Its life: closes as it ends. */
    readonly scope: Scope.Scope;
    /** One of the table's pushes to one connection, to this one: false while
     * it can't hear it. */
    readonly push: <P extends OnePush>(path: P, ...args: Heard<P>) => boolean;
    readonly ask: Sides["ask"];
    readonly presence: Sides["presence"];
    readonly report: Sides["report"];
  }
>()("@matter/Connection") {
  /** A connection that lives as long as the scope this is made in. */
  static readonly make = (opened: Opened, sides: Sides) =>
    Effect.gen(function* () {
      return Connection.of({
        ...whoseOf(opened),
        id: randomUUID(),
        scope: yield* Effect.scope,
        push: (path, ...args) => sides.send(path, args),
        ask: sides.ask,
        presence: sides.presence,
        report: sides.report,
      });
    });
}

/** Each live connection's own `A` of one owner's state. */
export interface PerConnection<A> {
  /** The asking connection's own: what `fresh` made at its first use. */
  readonly own: Effect.Effect<A, never, Connection>;
  /** Changes the asking connection's own, answering what `change` says. */
  readonly modify: <B>(change: (now: A) => readonly [B, A]) => Effect.Effect<B, never, Connection>;
  /** Every live connection's, beside it. */
  readonly all: Effect.Effect<ReadonlyArray<readonly [Connection["Service"], A]>>;
  /** `connection`'s own now, in the turn it is asked; none before its first use. */
  readonly peek: (connection: Connection["Service"]) => A | undefined;
  /** Changes every live connection's own. */
  readonly updateAll: (change: (now: A) => A) => Effect.Effect<void>;
}

/**
 * What each connection holds of an owner's state, made at its first use and
 * dropped as the connection ends, after which `left` runs on what it held: a
 * connection's end releases only its own.
 */
export const perConnection = <A>(
  fresh: () => A,
  left: (held: A) => Effect.Effect<void> = () => Effect.void,
) =>
  Effect.gen(function* () {
    const held = yield* Ref.make<ReadonlyMap<Connection["Service"], A>>(new Map());
    const modify = <B>(change: (now: A) => readonly [B, A]) =>
      Effect.gen(function* () {
        const connection = yield* Connection;
        const [answer, first] = yield* Ref.modify(held, (all) => {
          const now = all.get(connection);
          const [answer, next] = change(now === undefined ? fresh() : now);
          return [[answer, now === undefined] as const, new Map(all).set(connection, next)];
        });
        if (first)
          yield* Scope.addFinalizer(
            connection.scope,
            Effect.gen(function* () {
              const gone = yield* Ref.modify(held, (all) => {
                const rest = new Map(all);
                rest.delete(connection);
                return [all.get(connection), rest] as const;
              });
              if (gone !== undefined) yield* left(gone);
            }),
          );
        return answer;
      });
    return {
      own: modify((now) => [now, now] as const),
      modify,
      all: Effect.map(Ref.get(held), (all) => [...all]),
      peek: (connection) => Ref.getUnsafe(held).get(connection),
      updateAll: (change) =>
        Ref.update(held, (all) => new Map([...all].map(([each, now]) => [each, change(now)]))),
    } satisfies PerConnection<A>;
  });
