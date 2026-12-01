import type * as Cause from "effect/Cause";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaIssue from "effect/SchemaIssue";

/** Who raised a coded failure: the quark, from its own `CodedError`s, or
 * Matter, from its services (`MatterFailure`). Only the second may reach a
 * method's caller without the method declaring it. */
type Raiser = "quark" | "matter";

/** What marks a coded failure on its prototype, the same symbol in every copy
 * of the kit a process loads. */
const RAISER: unique symbol = Symbol.for("matter.coded-failure") as never;

/** An expected failure: its `_tag` is its code, and its class owns the words
 * the person (`message`, `guidance`) and an agent (`agentGuidance`, else
 * `guidance`) read. */
export interface CodedFailure extends Cause.YieldableError {
  readonly _tag: string;
  /** Its `_tag`, as today's coded failures name it. */
  readonly code: string;
  /** Its fields but its cause and unsent fields, as MCP spreads them. */
  readonly detail?: Readonly<Record<string, unknown>>;
  readonly guidance?: string;
  readonly agentGuidance?: string;
  readonly [RAISER]: Raiser;
}

/** A failure Matter's own services raise (a declined confirmation, a provider
 * that isn't connected, a write that failed): any method may fail with one
 * without declaring it, and its caller reads it as Matter's. */
export interface MatterFailure extends CodedFailure {
  readonly [RAISER]: "matter";
}

/** The error envelope's own fields: the contract agents branch on, so no
 * detail may overwrite them. */
export const ENVELOPE_KEYS = ["ok", "code", "message", "guidance"] as const;

/** Keys a failure's fields can't take: its own words, the coded envelope's
 * (`ENVELOPE_KEYS`) and the ones Effect's errors already have. */
const RESERVED = [...ENVELOPE_KEYS, "_tag", "agentGuidance", "detail", "name", "stack"] as const;
type ReservedKey = (typeof RESERVED)[number];
const RESERVED_KEYS: ReadonlySet<string> = new Set(RESERVED);

/** How a failure says what happened, from its own fields. */
export interface CodedErrorWords<Fields extends Schema.Struct.Fields> {
  /** Its fields: what the call site knows. None by default. A failure that
   * wraps another keeps it as `cause: Schema.Defect()`, which Matter logs and
   * never sends to a window or an agent; its words never come from it. */
  readonly fields?: Fields & {
    readonly [K in ReservedKey]?: never;
  } & { readonly cause?: Schema.Defect };
  /** Fields that hold only prose for its own words (an underlying error's
   * text inside its sentence, a step passed on to it whole): an agent reads
   * them there, once, so they stay out of its detail. Data a caller needs,
   * such as an ID or a path, is sent. */
  readonly unsent?: readonly (keyof Fields & string)[];
  /** What happened, in the person's words, from fields the call site knows. */
  readonly message: string | ((fields: Schema.Struct.Type<Omit<Fields, "cause">>) => string);
  /** What the person can do about it, where that isn't obvious: from its
   * fields too, where one code has several ways out, and none where a case
   * has none. */
  readonly guidance?:
    | string
    | ((fields: Schema.Struct.Type<Omit<Fields, "cause">>) => string | undefined);
  /** What an agent does next, where it differs from the person's step: from
   * its fields too, as `guidance` is. */
  readonly agentGuidance?:
    | string
    | ((fields: Schema.Struct.Type<Omit<Fields, "cause">>) => string | undefined);
}

/** A family's detail where it isn't its fields as they cross: what one of
 * them holds already, as the call site gave it (`matterFailures`). */
type DetailOf<Fields extends Schema.Struct.Fields> = (
  fields: Schema.Struct.Type<Omit<Fields, "cause">>,
) => Readonly<Record<string, unknown>> | undefined;

/** The class `CodedError` makes: a `Schema.TaggedError` whose instances are
 * coded failures, yieldable in `Effect.gen`. */
export type CodedErrorClass<
  Self,
  Code extends string,
  Fields extends Schema.Struct.Fields,
> = Schema.Class<
  Self,
  Schema.TaggedStruct<Code, Fields>,
  CodedFailure & { readonly _tag: Code; readonly code: Code; readonly [RAISER]: "quark" }
>;

/** Any class `CodedError` made: what a method's `errors` lists. */
export type AnyCodedErrorClass = Schema.Top & (abstract new (...args: never) => CodedFailure);

/** A next step as its class reads it: the same for every instance, or said
 * from each one's fields. None where the class names none. */
const stepOf = (step: string | ((fields: never) => string | undefined) | undefined) =>
  step === undefined
    ? undefined
    : typeof step === "string"
      ? { value: step }
      : {
          get(this: object) {
            return step(this as never);
          },
        };

/** How one of Matter's own failures says what happened: the same words and
 * unsent fields a quark's failure has. */
export type MatterFailureWords<Fields extends Schema.Struct.Fields> = CodedErrorWords<Fields>;

function codedErrorOf(raiser: Raiser) {
  return <const Code extends string, const Fields extends Schema.Struct.Fields>(
    code: Code,
    words: CodedErrorWords<Fields> & { readonly detail?: DetailOf<Fields> },
  ) => {
    if (!/^[A-Z][A-Z0-9_]*$/.test(code))
      throw new TypeError(`A failure's code is UPPER_SNAKE_CASE: ${JSON.stringify(code)} isn't`);
    const fields = words.fields ?? ({} as Fields);
    const reserved = Object.keys(fields).filter((key) => RESERVED_KEYS.has(key));
    if (reserved.length)
      throw new TypeError(
        `${code} names a field ${reserved.join(", ")}, which a failure keeps for its own words`,
      );
    // Self is the subclass the author declares, unknown here: Effect's own
    // builder takes it the same way.
    const Base = Schema.TaggedError<never>()(code, fields) as unknown as new (
      props: object,
      options?: unknown,
    ) => object;
    const { message, detail: fieldDetail } = words;
    const guidance = stepOf(words.guidance);
    const agentGuidance = stepOf(words.agentGuidance);
    const unsent: ReadonlySet<string> = new Set(words.unsent);
    class Coded extends Base {
      // A field left out and one given as undefined are the same to
      // TypeScript here and not to Effect, which refuses the second: a
      // failure is never one that fails to be made over that. Its `cause`
      // stays, undefined too: that is a value it may hold.
      constructor(props: object = {}, options?: unknown) {
        super(
          Object.fromEntries(
            Object.entries(props).filter(([key, value]) => value !== undefined || key === "cause"),
          ),
          options,
        );
      }
      // Error's constructor sets no message of its own (Effect passes none),
      // so this getter is the one every reader sees.
      get message(): string {
        return typeof message === "string" ? message : message(this as never);
      }
    }
    // What every boundary reads of a coded failure (`isCodedFailure`,
    // `failureOf`, `codedResult`, `problemOf`): its code, its words and its
    // detail. Its detail is its fields as they cross (`failureWire`): never
    // its cause, nor what its class keeps `unsent`, each in its JSON form;
    // or, in a family that says its own `detail`, what that says.
    Object.defineProperties(Coded.prototype, {
      code: { value: code },
      detail: {
        get(this: CodedFailure) {
          // Its class from its prototype: a field may be named `constructor`.
          const made = Object.getPrototypeOf(this).constructor as AnyCodedErrorClass;
          const { _tag, ...fields } = Schema.encodeSync(failureWire(made))(this) as Record<
            string,
            unknown
          >;
          const detail = unsent.size
            ? Object.fromEntries(Object.entries(fields).filter(([key]) => !unsent.has(key)))
            : fields;
          return Object.keys(detail).length ? detail : undefined;
        },
      },
      ...(fieldDetail
        ? {
            detail: {
              get(this: object) {
                return fieldDetail(this as never);
              },
            },
          }
        : {}),
      [RAISER]: { value: raiser },
      ...(guidance ? { guidance } : {}),
      ...(agentGuidance ? { agentGuidance } : {}),
    });
    return Coded;
  };
}

/** A failure's field codec before `detail` drops `unsent` fields: its tag
 * and all but its `cause`, which stays in the log. The build publishes this
 * shape, and `failureWire` encodes and decodes it. */
export function sentFields(error: AnyCodedErrorClass): Schema.Struct<Schema.Struct.Fields> {
  const { cause: _logged, ...sent } = (error as unknown as { fields: Schema.Struct.Fields }).fields;
  return Schema.Struct(sent);
}

const wires = new WeakMap<AnyCodedErrorClass, Schema.Codec<CodedFailure, unknown>>();

/**
 * A failure class's one field codec, without its cause: an instance encodes
 * to JSON (a transformed field in its encoded form), and those fields decode
 * to an instance again. `detail` drops `unsent` fields after encoding; a
 * caller rebuilds the class only when the remaining fields suffice.
 * Made once per class.
 */
export function failureWire(error: AnyCodedErrorClass): Schema.Codec<CodedFailure, unknown> {
  const known = wires.get(error);
  if (known) return known;
  const sent = sentFields(error);
  const keys = Object.keys(sent.fields);
  const logsCause = "cause" in (error as unknown as { fields: object }).fields;
  const Made = error as unknown as new (fields: object) => CodedFailure;
  const wire = Schema.toCodecJson(sent).pipe(
    Schema.decodeTo(
      Schema.declare((value): value is CodedFailure => value instanceof error),
      {
        // A class may refuse what its fields accept (a check of its own):
        // that is a refusal of what arrived, as any other, never a throw.
        decode: SchemaGetter.transformEffect((fields: object, options) =>
          Effect.try({
            try: () => new Made(logsCause ? { ...fields, cause: undefined } : fields),
            // Its own words, never the thrown value's: that can be anything.
            catch: () =>
              new SchemaIssue.InvalidValue(
                { message: "Its class refused these fields" },
                fields,
                options,
              ),
          }),
        ),
        // An optional field left out stays out: JSON has no undefined, and
        // a boundary refuses a detail that holds one.
        encode: SchemaGetter.transform((failure: CodedFailure) =>
          Object.fromEntries(
            keys.flatMap((key) => {
              const value = (failure as unknown as Record<string, unknown>)[key];
              return value === undefined ? [] : [[key, value]];
            }),
          ),
        ),
      },
    ),
  ) as unknown as Schema.Codec<CodedFailure, unknown>;
  wires.set(error, wire);
  return wire;
}

/**
 * An expected failure of a quark's, as a class: its code, its fields, and the
 * words it says, so a call site passes only data.
 *
 * ```ts
 * export class AlreadySent extends CodedError<AlreadySent>()("ALREADY_SENT", {
 *   fields: { to: Schema.String },
 *   message: ({ to }) => `This was sent to ${to}.`,
 *   agentGuidance: "Don't send it again.",
 * }) {}
 * // in a handler: return yield* new AlreadySent({ to })
 * ```
 */
export const CodedError =
  <Self = never>() =>
  <const Code extends string, const Fields extends Schema.Struct.Fields = Record<never, never>>(
    code: Code,
    words: CodedErrorWords<Fields>,
  ): [Self] extends [never]
    ? "Missing Self: class X extends CodedError<X>()(…)"
    : CodedErrorClass<Self, Code, Fields> =>
    codedErrorOf("quark")(code, words) as never;

/** A failure class of Matter's own services. */
export const matterFailure =
  <Self>() =>
  <const Code extends string, const Fields extends Schema.Struct.Fields = Record<never, never>>(
    code: Code,
    words: MatterFailureWords<Fields>,
  ): Schema.Class<
    Self,
    Schema.TaggedStruct<Code, Fields>,
    MatterFailure & { readonly _tag: Code; readonly code: Code }
  > =>
    codedErrorOf("matter")(code, words) as never;

/**
 * A failure class a code, for a family whose words are one table by code:
 * its maker picks the class by a code it reads (what git printed, what a
 * store answered, which step of a command failed), and every class takes
 * the same fields.
 *
 * ```ts
 * const secretFailures = matterFailures(codes, {}, (code) => SECRET_FAILURES[code]);
 * new secretFailures.SECRET_UNDECLARED({})
 * ```
 */
export const matterFailures = <
  const Code extends string,
  const Fields extends Schema.Struct.Fields,
>(
  codes: readonly Code[],
  fields: Fields & { readonly [K in ReservedKey]?: never },
  words: (
    code: Code,
  ) => Omit<MatterFailureWords<Fields>, "fields"> & { readonly detail?: DetailOf<Fields> },
): {
  readonly [C in Code]: new (
    fields: Schema.Struct.Type<Fields>,
  ) => MatterFailure & Coded<C> & Schema.Struct.Type<Fields>;
} =>
  Object.fromEntries(
    codes.map((code) => [code, codedErrorOf("matter")(code, { ...words(code), fields })]),
  ) as never;

/** Whether `value` is a coded failure, from any copy of the kit. */
export const isCodedFailure = (value: unknown): value is CodedFailure =>
  typeof value === "object" && value !== null && RAISER in value;

/** Whether `value` is one of Matter's own failures. */
export const isMatterFailure = (value: unknown): value is MatterFailure =>
  isCodedFailure(value) && value[RAISER] === "matter";

/** One of Matter's failures as it reached a quark, a window or a test from
 * another process: its code, words and fields as they came, each field its
 * own as on the class that raised it (`error.note`), and as `detail`. */
class Arrived extends Data.Error<{
  readonly _tag: string;
  readonly message: string;
  readonly guidance?: string;
  readonly agentGuidance?: string;
  readonly detail?: Readonly<Record<string, unknown>>;
}> {}
// Coded as the boundary reads a coded failure (`isCodedFailure`): its code
// is its tag.
Object.defineProperties(Arrived.prototype, {
  [RAISER]: { value: "matter" },
  code: {
    get(this: { _tag: string }) {
      return this._tag;
    },
  },
});

export const matterFailureOf = <const Code extends string = string>(failure: {
  readonly code?: Code;
  readonly message: string;
  readonly guidance?: string;
  readonly agentGuidance?: string;
  readonly detail?: unknown;
}): MatterFailure & Coded<Code> => {
  const detail =
    typeof failure.detail === "object" && failure.detail !== null && !Array.isArray(failure.detail)
      ? (failure.detail as Record<string, unknown>)
      : undefined;
  return new Arrived({
    // Its fields first, but the keys a failure keeps for itself: its own
    // words and code are never a field's to set, and a detail's `cause` is
    // a word of the detail (a code, a name), never the failure it wraps.
    ...(detail &&
      Object.fromEntries(
        Object.entries(detail).filter(([key]) => !RESERVED_KEYS.has(key) && key !== "cause"),
      )),
    _tag: failure.code ?? "UNEXPECTED",
    message: failure.message,
    ...(failure.guidance !== undefined ? { guidance: failure.guidance } : {}),
    ...(failure.agentGuidance !== undefined ? { agentGuidance: failure.agentGuidance } : {}),
    ...(detail ? { detail } : {}),
  }) as unknown as MatterFailure & Coded<Code>;
};

/** A coded failure by its code: any class whose code is one of `Code`. What
 * a step's failures are named by where its classes are another module's. */
export type Coded<Code extends string> = CodedFailure & {
  readonly _tag: Code;
  readonly code: Code;
};
