import * as Data from "effect/Data";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  type Catalogue,
  DEFAULT_CHOICE,
  type EngineEnded,
  type EngineOption,
  EngineRefused,
  EngineSessionGone,
  EngineStartFailed,
  EngineUnreadable,
  effortName,
  type InputPart,
  MODEL_OPTION,
} from "./engine.ts";
import { ENGINE_MODES } from "./opencode-modes.ts";
import type { Connection } from "./opencode-server.ts";
import * as Wire from "./opencode-wire.ts";

/** The option that picks a model's variant, OpenCode's word for its effort. */
export const EFFORT_OPTION = "effort";

/** OpenCode answered no, with its reason: its refusal's tag and words. */
export class Refused extends Data.TaggedError("Refused")<{
  readonly status: number;
  readonly tag: string;
  readonly report: string;
}> {}

/** `effect`, OpenCode's refusal turned into `as`'s failure. */
export const refusing =
  <F>(as: (refused: Refused) => F) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, Exclude<E, Refused> | F, R> =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.fail(error instanceof Refused ? as(error) : (error as Exclude<E, Refused>)),
      ),
    );

export type Failure = Refused | EngineEnded | EngineUnreadable;

export const unreadable = (what: string) =>
  new EngineUnreadable({
    message: "OpenCode answered what Matter can't read",
    detail: { report: what },
  });

/** Gives `take` every event the server sends, for the scope, and returns once
 * the stream is open. A stream that closes before that fails the start; after,
 * its end is the caller's, which `closed` tells it either way. */
export const eventsOpened = Effect.fn("OpenCode.eventsOpened")(function* (
  connection: Connection,
  take: (event: unknown) => Effect.Effect<unknown>,
  closed: Effect.Effect<unknown>,
) {
  const connected = yield* Deferred.make<void, EngineStartFailed>();
  const failure = (report: string) =>
    new EngineStartFailed({ message: "OpenCode didn't start", detail: { report } });
  const notConnected = (report: string) => Deferred.fail(connected, failure(report));
  yield* connection.events.pipe(
    Stream.runForEach((event) =>
      Schema.is(Wire.Envelope)(event) && event.type === "server.connected"
        ? Deferred.succeed(connected, undefined)
        : take(event),
    ),
    Effect.ensuring(Effect.andThen(notConnected("its event stream closed"), closed)),
    Effect.forkScoped,
  );
  yield* Effect.raceFirst(
    Deferred.await(connected),
    connection.exited.pipe(
      Effect.flatMap((how) => notConnected(how).pipe(Effect.andThen(Deferred.await(connected)))),
    ),
  ).pipe(
    Effect.timeoutOrElse({
      duration: "60 seconds",
      orElse: () => Effect.fail(failure("its event stream didn't open within a minute")),
    }),
  );
});

/** One request, its answer decoded by `schema` when OpenCode took it. */
export function call<A>(
  connection: Connection,
  method: Parameters<Connection["request"]>[0],
  path: string,
  body: unknown,
  schema: Schema.Decoder<A>,
): Effect.Effect<A, Failure> {
  return connection.request(method, path, body).pipe(
    Effect.flatMap((reply): Effect.Effect<A, Failure> => {
      if (reply.status >= 200 && reply.status < 300)
        return Schema.decodeUnknownEffect(schema)(reply.body).pipe(
          Effect.mapError(() => unreadable(`${method} ${path}: ${reply.status}`)),
        );
      const refusal = Schema.decodeUnknownOption(Wire.Refusal)(reply.body);
      if (reply.status >= 500 || Option.isNone(refusal))
        return Effect.fail(unreadable(`${method} ${path}: ${reply.status}`));
      return Effect.fail(
        new Refused({
          status: reply.status,
          tag: refusal.value._tag,
          report: `${refusal.value._tag}: ${refusal.value.message}`,
        }),
      );
    }),
  );
}

export const Done = Schema.Unknown;

/** A refusal where the contract has no reason of its own: OpenCode said no. */
export const refusedAs = (message: string) =>
  refusing((refused) => new EngineRefused({ message, detail: { report: refused.report } }));

/** A refusal for a session OpenCode doesn't have, or any other. */
export const goneWhen = (message: string) =>
  refusing((refused) =>
    refused.tag === "SessionNotFoundError"
      ? new EngineSessionGone({ message, detail: { report: refused.report } })
      : new EngineRefused({ message, detail: { report: refused.report } }),
  );

export const located = (folder: string) => `location%5Bdirectory%5D=${encodeURIComponent(folder)}`;

/** OpenCode can listen before its providers load. Only an empty first list
 * needs a watch. Read again on connection in case the update already passed,
 * and bound the wait for folders that genuinely have no models. */
export const listedModels = Effect.fn("OpenCode.listedModels")(function* (
  connection: Connection,
  folder: string,
) {
  const read = call(connection, "GET", `/api/model?${located(folder)}`, undefined, Wire.Models);
  const first = yield* read;
  if (first.data.length) return first;
  const loaded = yield* connection.events.pipe(
    Stream.interruptWhen(Effect.sleep("5 seconds")),
    Stream.filter(
      (event) =>
        Schema.is(Wire.Envelope)(event) &&
        (event.type === "server.connected" || event.type === "model.updated"),
    ),
    Stream.mapEffect(() => read),
    Stream.filter(({ data }) => data.length > 0),
    Stream.runHead,
  );
  // The event stream can close without reporting a change. Check the
  // current list before Matter saves an empty one.
  return Option.isSome(loaded) ? loaded.value : yield* read;
});

/** A model as Matter's option names it, `<provider>/<model>`. */
export const modelValue = (model: { providerID: string; id: string }) =>
  `${model.providerID}/${model.id}`;
export function modelRef(value: string, variant?: string) {
  const at = value.indexOf("/");
  if (at <= 0 || at === value.length - 1) return undefined;
  return {
    providerID: value.slice(0, at),
    id: value.slice(at + 1),
    ...(variant && variant !== DEFAULT_CHOICE ? { variant } : {}),
  };
}

/** What a session offers to choose: its models, the one OpenCode runs when
 * none is chosen (`own`, where it says), and the variants of the one it
 * runs, of which OpenCode names no default. */
function optionsOf(
  models: readonly Wire.Model[],
  model: string | undefined,
  variant: string,
  own: string | undefined,
): EngineOption[] {
  const values = models.map((each) => ({ value: modelValue(each), name: each.name }));
  const variants = models.find((each) => modelValue(each) === (model ?? own))?.variants ?? [];
  return [
    {
      id: MODEL_OPTION,
      name: "Model",
      current: model ?? DEFAULT_CHOICE,
      values,
      ...(own && values.some((each) => each.value === own) ? { default: own } : {}),
    },
    ...(variants.length
      ? [
          {
            id: EFFORT_OPTION,
            name: "Effort",
            current: variants.some((each) => each.id === variant) ? variant : DEFAULT_CHOICE,
            values: variants.map((each) => ({ value: each.id, name: effortName(each.id) })),
          },
        ]
      : []),
  ];
}

export function catalogueOf(
  models: readonly Wire.Model[],
  model: string | undefined,
  variant: string,
  mode: string,
  own?: string,
): Catalogue {
  const current = models.find((each) => modelValue(each) === (model ?? own));
  return {
    options: optionsOf(models, model, variant, own),
    modes: ENGINE_MODES,
    mode,
    commands: [],
    images: current?.capabilities.input.includes("image") ?? false,
  };
}

/** What OpenCode is sent for one message: its words, and its pictures as data,
 * and how its inbox delivers it (`steer`, at the next step, with whatever
 * else waits for it; `queue`, behind an execution that runs). */
export function promptBody(
  inbox: string,
  input: readonly InputPart[],
  delivery: "steer" | "queue",
) {
  const text = input.flatMap((part) => (part.kind === "text" ? [part.text] : [])).join("\n\n");
  const files = input.flatMap((part, index) =>
    part.kind === "image"
      ? [{ uri: `data:${part.mimeType};base64,${part.data}`, name: `image-${index + 1}` }]
      : [],
  );
  return { id: inbox, text, ...(files.length ? { files } : {}), delivery };
}
