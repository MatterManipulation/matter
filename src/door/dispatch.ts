import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type ArgsAt,
  leafAt,
  type ReadPath,
  type ReadValue,
  type Reply,
  type RequestPath,
  RequestUnreadable,
  shape,
  type Where,
} from "../contract/channels.ts";
import { type DeskRaise, deskEntries } from "../contract/desk.ts";
import { ON_THE_COMPUTER } from "../contract/on-the-computer.ts";
import { type PortFailure, unthrown } from "../quark-host/ports.ts";
import {
  type CodedFailure,
  isCodedFailure,
  isMatterFailure,
  matterFailure,
} from "../sdk/coded-error.ts";
import { failureAccount, INTERRUPTED } from "../sdk/errors.ts";
import { IPC_FAILURE, type IpcFailure, UNEXPECTED_MESSAGE } from "../sdk/ipc-failure.ts";
import { Connection } from "./connection.ts";

/** What a client reads of what it asked: the reply, or the failure, coded
 * where it was declared. */
export type Answer =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: IpcFailure };

/** What a handler may fail with: a coded failure, which the client reads. */
type Declared = CodedFailure;

/** A request's handler: it fails only as it declares, and may read the
 * connection that asked. */
type Handler<P extends RequestPath, R> = (
  ...args: ArgsAt<P>
) => Effect.Effect<Reply<P>, Declared, R | Connection>;

/** `effect` as a handler fails: a coded failure as it is, for the client to
 * read; any other is a defect, which the client reads only as unexpected and
 * Matter's log keeps whole. */
export const declared = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Declared, R> =>
  Effect.catch(effect, (error) => {
    const failure = unthrown(error as PortFailure);
    return isMatterFailure(failure) || isCodedFailure(failure)
      ? Effect.fail(failure)
      : Effect.die(failure);
  });

/** The door's handlers, as each domain registers its own. `answer` is a
 * property, never a method: a method's parameters are compared both ways,
 * which would let these answers stand in where handlers need services their
 * runtime lacks. */
export interface Answers<R> {
  /** `handler` answers `path`. A call its client cancels is interrupted and
   * answers `stopped()`, or with none `ABORTED`, its outcome unknown. */
  readonly answer: <P extends RequestPath>(
    path: P,
    handler: Handler<P, R>,
    stopped?: () => Reply<P>,
  ) => void;
  /** A read's value, which every connection's snapshot carries. */
  readonly read: <P extends ReadPath>(
    path: P,
    value: Effect.Effect<ReadValue<P>, never, R | Connection>,
  ) => void;
  /** Where each of the desk's events goes, all of them at once: the desk's
   * calls of the server, which only it may make, answered as the table says.
   * Each starts in the turn its frame is read and doesn't wait, so they
   * reach their owners in the order the desk told them. */
  readonly hear: (raise: DeskRaise<never, R>) => void;
}

/** The door: every handler, and the one way to them. */
export interface Door<R> extends Answers<R> {
  /**
   * `connection` asks `path` with `args`, as they arrived: whether it may
   * (`refusal`), then the entry's schema, strictly, then its handler, which
   * reads the connection from its context. The entry is the page's table's
   * request, or the desk's table's event (`DESK.events`). Answered once, never failing: a
   * coded failure as the client reads it, a defect as only that it failed.
   * A read is never asked: its value comes in the snapshot.
   */
  readonly dispatch: (
    connection: Connection["Service"],
    path: string,
    args: readonly unknown[],
  ) => Effect.Effect<Answer, never, R>;
  /** The value of every read, by path, as `connection` is sent it first. */
  readonly snapshot: (
    connection: Connection["Service"],
  ) => Effect.Effect<Record<string, unknown>, never, R>;
  /** What a call of `path` its client cancelled answers. */
  readonly stopped: (path: string) => Answer;
  /** The table's requests and reads no handler answers yet. */
  readonly unanswered: () => string[];
}

/** A failure the client reads less of than happened, said whole in Matter's log. */
type Log = (why: string, detail?: string) => void;

class NotAllowed extends matterFailure<NotAllowed>()("NOT_ALLOWED", {
  message: "This connection can't do that",
}) {}

/** What acts on the desktop's screen, asked by a connection that isn't on it. */
class OnTheComputer extends matterFailure<OnTheComputer>()("ON_THE_COMPUTER", {
  message: ON_THE_COMPUTER,
}) {}

/** What a path asks: a request of the page's table, or an event of the
 * desk's; where it acts, by the entry's mark (`Where`; a desk's event acts
 * nowhere of its own); and how its arguments decode. */
interface Asked {
  readonly table: "page" | "desk";
  readonly where: Where | "nowhere";
  readonly decode: (args: unknown) => readonly unknown[];
}

/**
 * What refuses `connection` the path of `table` that acts `where`, or
 * nothing: the one place a check by who is connected goes. In this release
 * every connection is the owner's (a device the owner paired is the owner),
 * so each may ask its own table: the desk only the desk's events, which tell
 * the server what the desktop did, and every other connection only the
 * page's, whose answers to cards are the person's. What acts on the desktop
 * (its choosers, opening its files, drawing on its screen) only Matter's
 * window, which is on it, may ask: a page on another device would make it
 * happen in front of nobody. The same holds for what acts on the device that
 * asked: the server does it only for Matter's window, whose device is the
 * computer, and a page on another device does it itself and never asks.
 */
const refusal = (
  connection: Connection["Service"],
  table: Asked["table"],
  where: Where | "nowhere",
): CodedFailure | undefined =>
  (connection.kind === "desk") !== (table === "desk")
    ? new NotAllowed()
    : (where === "desktop" || where === "device") && connection.kind !== "window"
      ? new OnTheComputer()
      : undefined;

const STRICT = { onExcessProperty: "error" } as const;
/** Each of the desk's events, by its path, as its arguments decode. */
const deskEvents: ReadonlyMap<string, (args: unknown) => readonly unknown[]> = new Map(
  deskEntries().flatMap(({ path, kind, entry }) =>
    kind === "event"
      ? [
          [
            path,
            (args: unknown) => {
              try {
                const each = entry.args as Schema.Codec<readonly unknown[]>;
                return Schema.decodeUnknownSync(each, STRICT)(args);
              } catch (error) {
                if (!Schema.isSchemaError(error)) throw error;
                throw new RequestUnreadable();
              }
            },
          ] as const,
        ]
      : [],
  ),
);

const UNEXPECTED: IpcFailure = { [IPC_FAILURE]: true, message: UNEXPECTED_MESSAGE };
const failed = (failure: IpcFailure): Answer => ({ ok: false, failure });

/** A coded failure as the client reads it: its message and next step. Its
 * report, which is an agent's, and the failure it wraps (`cause`) are never
 * the client's: the log keeps both. */
function codedFailure(path: string, failure: CodedFailure, log: Log): IpcFailure {
  const { code, message, guidance, cause } = failure;
  const report = failure.detail?.report;
  if ((typeof report === "string" && report) || cause !== undefined)
    log(
      `${path} failed: ${failureAccount(failure)}`,
      cause === undefined ? undefined : Cause.pretty(Cause.die(cause)),
    );
  return {
    [IPC_FAILURE]: true,
    ...(code ? { code } : {}),
    message,
    ...(guidance ? { guidance } : {}),
  };
}

/** Arguments that don't fit the table's schema: coded data the client reads. */
function refusedInput(path: string, error: unknown, log: Log): IpcFailure {
  if (isCodedFailure(error)) return codedFailure(path, error, log);
  log(`${path} failed: ${failureAccount(error)}`, error instanceof Error ? error.stack : undefined);
  return UNEXPECTED;
}

/** What the client reads of a handler that didn't succeed. A declared failure
 * is coded data. Work that was only interrupted answers `ABORTED`, its outcome
 * unknown. Anything else is only that it failed, its cause in Matter's log: a
 * defect, also beside a declared failure. */
function failureOf(path: string, cause: Cause.Cause<Declared>, log: Log): IpcFailure {
  const died = cause.reasons.find(Cause.isDieReason);
  const found = Cause.findErrorOption(cause);
  if (!died && Option.isSome(found)) return codedFailure(path, found.value, log);
  if (Cause.hasInterruptsOnly(cause)) return { [IPC_FAILURE]: true, ...INTERRUPTED };
  log(
    `${path} failed: ${failureAccount(died ? died.defect : Cause.squash(cause))}`,
    Cause.pretty(cause),
  );
  return UNEXPECTED;
}

/**
 * The door over handlers that need `R`: each domain registers its own with
 * `answer` and `read`, and every transport reaches them through
 * `dispatch` alone. `unanswered` names the table's entries no handler answers
 * yet, so no client is let in to a request nobody takes.
 */
export const makeDoor = <R>(log: Log): Door<R> => {
  type Run = (args: readonly unknown[]) => Effect.Effect<unknown, Declared, R | Connection>;
  type Told = (...args: readonly unknown[]) => Effect.Effect<unknown, never, R>;
  /** Each request's handler, and what it answers cancelled, if not `ABORTED`. */
  const handlers = new Map<string, { readonly run: Run; readonly stopped?: () => unknown }>();
  const reads = new Map<string, Effect.Effect<unknown, never, R | Connection>>();
  const told = new Map<string, Told>();
  return {
    answer: (path, handler, stopped) => {
      if (leafAt(path)?.kind !== "request") throw new Error(`${path} isn't a request`);
      const run: Run = (args) => handler(...(args as ArgsAt<typeof path>));
      handlers.set(path, stopped ? { run, stopped } : { run });
    },
    read: (path, value) => {
      if (leafAt(path)?.kind !== "read") throw new Error(`${path} isn't a read`);
      reads.set(path, value);
    },
    hear: (raise) => {
      // Each takes the value its event's schema decoded, which `dispatch` checks.
      for (const [path, each] of Object.entries(raise)) told.set(path, each as Told);
    },
    dispatch: (connection, path, args) => {
      const leaf = leafAt(path);
      const event = deskEvents.get(path);
      const asked: Asked | undefined =
        leaf?.kind === "request"
          ? { table: "page", where: leaf.where, decode: leaf.decode }
          : event
            ? { table: "desk", where: "nowhere", decode: event }
            : undefined;
      if (!asked) return Effect.succeed(failed(refusedInput(path, new RequestUnreadable(), log)));
      const { table, where } = asked;
      // Refused before its arguments are read.
      const refused = refusal(connection, table, where);
      if (refused) return Effect.succeed(failed(codedFailure(path, refused, log)));
      let parsed: readonly unknown[];
      try {
        parsed = asked.decode(args);
      } catch (error) {
        return Effect.succeed(failed(refusedInput(path, error, log)));
      }
      const raise = told.get(path);
      const handler: Run | undefined =
        table === "page" ? handlers.get(path)?.run : raise && ((args) => raise(...args));
      return Effect.suspend(() =>
        handler ? handler(parsed) : Effect.die(new Error(`No handler answers ${path}`)),
      ).pipe(
        Effect.provideService(Connection, connection),
        Effect.exit,
        Effect.map(
          (exit): Answer =>
            Exit.isSuccess(exit)
              ? { ok: true, value: exit.value }
              : failed(failureOf(path, exit.cause, log)),
        ),
      );
    },
    stopped: (path) => {
      const stopped = handlers.get(path)?.stopped;
      return stopped
        ? { ok: true, value: stopped() }
        : failed({ [IPC_FAILURE]: true, ...INTERRUPTED });
    },
    snapshot: (connection) =>
      Effect.forEach([...reads], ([path, value]) => Effect.map(value, (read) => [path, read])).pipe(
        Effect.map(Object.fromEntries),
        Effect.provideService(Connection, connection),
      ),
    unanswered: () =>
      shape()
        .filter((entry) => entry.kind !== "push")
        .map((entry) => [entry.global, ...entry.path].join("."))
        .filter((path) => !handlers.has(path) && !reads.has(path)),
  };
};
