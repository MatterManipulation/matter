import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type AnyCodedErrorClass, failureWire } from "./coded-error.ts";
import type { PermissionKey } from "./keys.ts";
import { SHELL_HOOK } from "./shell-hook.ts";
import type { CardRef } from "./views.ts";

/** A schema that crosses the wire: it decodes and encodes with no services. */
export type Wire = Schema.ConstraintCodec<unknown, unknown, never, never>;
/** A method's input, as fields: `{ on: Schema.Boolean }`. */
export type WireFields = { readonly [key: string]: Wire };

/** How a method shows to agents: it is a tool too, served by the same handler. */
/** The most UTF-8 bytes a tool's description holds: what it is for and when
 * to use it, which every agent session lists for every tool visible to it. */
export const TOOL_DESCRIPTION_BYTES = 240;

/** A tool that only reads: Matter's own agents call it unasked in every
 * mode, read-only too. It asks nothing and destroys nothing. */
interface ReadTool {
  readonly read: true;
  readonly asks?: never;
  readonly destructive?: never;
}

/** A tool that writes, asked about as the mode says. */
interface WriteTool {
  readonly read?: never;
  /** Every call an agent makes waits for the person's own yes before it
   * changes anything (`Person.confirm`, or the quark's own ask in its
   * window), so the mode asks nothing more of it: the person meets the
   * quark's ask alone. True only of a tool that asks on every such call.
   * Matter takes the quark's word for it, as for `read`. */
  readonly asks?: true;
  /** It deletes or overwrites what can't be had back. */
  readonly destructive?: true;
}

/** A method that is an agent's tool too: `read`, or a write that may ask
 * (`asks`) and may destroy (`destructive`), never both kinds. */
export type ToolSpec = (ReadTool | WriteTool) & {
  readonly title: string;
  /** What it does, when to use it, and what its answer means. */
  readonly description: string;
  /** It reaches outside Matter (a message sent, a site changed). */
  readonly outside?: true;
  /** The card (a view of `ui/views.ts`) that draws its answer in a conversation. */
  readonly card?: CardRef;
  /** Each call can be said in one line before it runs ("Move Launch to
   * Done"): the quark's `describe` for this member answers it from the
   * call's input and what the quark holds (`implement`'s third argument),
   * and Matter shows it where the person approves the call. */
  readonly describes?: true;
  /** Only agents this quark opened (and their helpers) see and may call this
   * tool. Every other caller does not see it and gets `UNKNOWN_OPERATION`. */
  readonly ownAgents?: true;
  /** The pictures its calls attach (`Call.attach`) are for the agent, which
   * checks its own work by them (a `look` tool's): the model gets them, and
   * the person's conversation draws none of them under the call. */
  readonly picturesFor?: "agent";
};

/** A method: what it takes, answers and fails with, and who may run it. */
export interface MethodSpec {
  /** Its input's fields, decoded strictly: an unknown key fails. None by default. */
  readonly input?: WireFields;
  /** What it answers. Nothing by default. */
  readonly output?: Wire;
  /** The failures its caller can act on. None by default; Matter's own
   * (`MatterFailure`) need no listing. */
  readonly errors?: readonly AnyCodedErrorClass[];
  /** The allowed action (quark.json's `permissions`) it needs. */
  readonly permission?: PermissionKey;
  /** How long it may run, excluding time the person spends deciding. At most
   * an hour. */
  readonly timeout?: Duration.Input;
  /** It is an agent tool too. */
  readonly tool?: ToolSpec;
}

/** Live state per input, which exists only while a window reads that input:
 * its handler answers the state and the work that feeds it, and Matter runs
 * both from the first reader to the last. */
export interface FollowSpec {
  /** Its input's fields, decoded strictly, as a method's. */
  readonly input: WireFields;
  /** Its value, as a state member's schema. */
  readonly state: Wire;
  /** The failures its opening or its work can end with, drawn where its
   * value would be. */
  readonly errors?: readonly AnyCodedErrorClass[];
}

/** A member: a bare schema is live state, one with `state` is live state per
 * input, and anything else is a method. */
type MemberSpec = Wire | MethodSpec | FollowSpec;
export type Members = { readonly [member: string]: MemberSpec };

/** What a method without input takes, or one without output answers, as in
 * Effect RPC's own defaults: `run()`, and `() => Effect.void`. */
// biome-ignore lint/suspicious/noConfusingVoidType: void here is "none", which callers omit
type Nothing = void;

export type InputOf<M> = M extends { readonly input: infer F extends WireFields }
  ? Schema.Struct.Type<F>
  : Nothing;
export type OutputOf<M> = M extends { readonly output: infer S extends Wire } ? S["Type"] : Nothing;
export type ErrorsOf<M> = M extends {
  readonly errors: infer L extends readonly AnyCodedErrorClass[];
}
  ? MadeBy<L[number]>
  : never;
/** What a failure class makes. Not `InstanceType`, which answers `any` for a
 * list widened to `AnyCodedErrorClass` (a hook's), and `any` lets a plain
 * error pass as declared. */
type MadeBy<C> = C extends abstract new (...args: never) => infer E ? E : never;

/** Whose a ref's service is, where the ref itself must say: the provider
 * (a quark's id) of the contract version it is a member of. A quark's own
 * service has none: it is the quark's that declares it. */
interface Provided {
  readonly provider?: string;
}

/** Live state of a service: the backend owns it, windows draw it, tests read it. */
export interface StateRef<A, Service extends string = string, Member extends string = string>
  extends Provided {
  readonly kind: "state";
  readonly service: Service;
  readonly member: Member;
  readonly schema: Schema.ConstraintCodec<A, unknown, never, never>;
}

/** A method of a service: the backend implements it, a window, an agent or a
 * test calls it. */
export interface MethodRef<
  I,
  O,
  E,
  Service extends string = string,
  Member extends string = string,
  Tool extends boolean = boolean,
> extends Provided {
  readonly kind: "method";
  readonly service: Service;
  readonly member: Member;
  /** It is an agent tool too (`tool`). */
  readonly tool: Tool;
  readonly input: Schema.ConstraintCodec<I, unknown, never, never>;
  readonly output: Schema.ConstraintCodec<O, unknown, never, never>;
  readonly errors: Schema.ConstraintCodec<E, unknown, never, never>;
  readonly spec: MethodSpec;
}

/** Live state per input (`FollowSpec`): the backend's handler answers it for
 * each input a window reads, a window reads it with `useRead`, a test with
 * `follow`. */
export interface FollowRef<I, A, E, Service extends string = string, Member extends string = string>
  extends Provided {
  readonly kind: "follow";
  readonly service: Service;
  readonly member: Member;
  readonly input: Schema.ConstraintCodec<I, unknown, never, never>;
  /** Its value's schema, as a state member's. */
  readonly schema: Schema.ConstraintCodec<A, unknown, never, never>;
  readonly errors: Schema.ConstraintCodec<E, unknown, never, never>;
  readonly spec: FollowSpec;
}

// biome-ignore lint/suspicious/noExplicitAny: a ref of any shape, as a list of them holds; never read through
export type AnyStateRef = StateRef<any>;
// biome-ignore lint/suspicious/noExplicitAny: a ref of any shape, as a list of them holds; never read through
export type AnyFollowRef = FollowRef<any, any, any>;
/** A member whose value is live state, which `State` makes a handle for. */
export type AnyLiveRef = AnyStateRef | AnyFollowRef;
// biome-ignore lint/suspicious/noExplicitAny: a ref of any shape, as a list of them holds; never read through
export type AnyMethodRef = MethodRef<any, any, any>;

type RefOf<Service extends string, Member extends string, M> = M extends Wire
  ? StateRef<M["Type"], Service, Member>
  : M extends { readonly state: infer S extends Wire }
    ? FollowRef<InputOf<M>, S["Type"], ErrorsOf<M>, Service, Member>
    : MethodRef<
        InputOf<M>,
        OutputOf<M>,
        ErrorsOf<M>,
        Service,
        Member,
        M extends { readonly tool: ToolSpec } ? true : false
      >;

/** What marks a declared service, and holds its name and members. */
export const SERVICE: unique symbol = Symbol.for("matter.service") as never;

export interface ServiceDeclaration<Name extends string = string, M extends Members = Members> {
  readonly [SERVICE]: { readonly name: Name; readonly members: M };
}

/** A service: its declaration, and a ref for each member by its name. */
export type Service<Name extends string, M extends Members> = ServiceDeclaration<Name, M> & {
  readonly [K in keyof M & string]: RefOf<Name, K, M[K]>;
};

// biome-ignore lint/suspicious/noExplicitAny: a service of any members, as a list of them holds
export type AnyService = ServiceDeclaration<string, any>;

const SERVICE_NAME = /^[a-z][a-z0-9-]{0,63}$/;
const MEMBER_NAME = /^[a-z][A-Za-z0-9]{0,63}$/;

/**
 * Each member's ref, checked: what `defineService` and `publicInterface`
 * both hold. A member's name is camelCase, and no name the object its ref
 * goes on has already (`holder`): every object's own (`constructor`,
 * `toString`…) for a service, since a member keys plain records from here to
 * the manifest, and for a contract version those of the key it also is.
 */
export function refsOf(
  name: string,
  members: Members,
  /** For a contract version: its provider, the service its refs name,
   * `<name>@<version>` as Matter routes it (`routeOf`), and the key they go
   * on. */
  contract?: { readonly provider: string; readonly service: string; readonly key: object },
): Record<string, AnyStateRef | AnyMethodRef | AnyFollowRef> {
  if (!SERVICE_NAME.test(name))
    throw new TypeError(
      `A service's name is lowercase words joined by "-": ${JSON.stringify(name)} isn't`,
    );
  const entries = Object.entries(members);
  if (!entries.length) throw new TypeError(`${name} declares no members`);
  const holder = contract?.key ?? Object.prototype;
  return Object.fromEntries(
    entries.map(([member, spec]) => {
      if (!MEMBER_NAME.test(member))
        throw new TypeError(`${name}.${member}: a member's name is camelCase`);
      if (member in holder)
        throw new TypeError(
          `${name}.${member}: ${contract ? "a contract's key" : "every object"} has a ${member} already; name the member another way`,
        );
      // Not in a contract until a consumer quark needs one.
      if (contract && isFollow(spec))
        throw new TypeError(
          `${name}.${member}: a state with an input can't be in a public interface yet`,
        );
      // A tool an agent can't tell from the others is one it never chooses.
      // A state with an input has no tool, which refOf says in its own words.
      const tool =
        !Schema.isSchema(spec) && !isFollow(spec) && "tool" in spec ? spec.tool : undefined;
      if (tool && (!tool.title.trim() || !tool.description.trim()))
        throw new TypeError(
          `${name}.${member}: a tool's title and description each say something: an agent chooses it by them`,
        );
      // Every session lists every tool visible to it: its description is what it is for.
      const bytes = tool ? new TextEncoder().encode(tool.description).length : 0;
      if (bytes > TOOL_DESCRIPTION_BYTES)
        throw new TypeError(
          `${name}.${member}: a tool's description says what it is for and when to use it, in two sentences and at most ${TOOL_DESCRIPTION_BYTES} bytes (this one is ${bytes}); the rest belongs in its input's descriptions, a failure's guidance or the quark's skill`,
        );
      const ref = refOf(contract?.service ?? name, member, spec);
      return [member, Object.freeze(contract ? { ...ref, provider: contract.provider } : ref)];
    }),
  );
}

/** What a method without input decodes from an agent: an empty object, and
 * nothing else. */
const NO_INPUT = Schema.Record(Schema.String, Schema.Never);

const isFollow = (spec: MemberSpec): spec is FollowSpec =>
  !Schema.isSchema(spec) && "state" in spec;
/** What a method has and a state with an input doesn't: it is no call. */
const CALL_ONLY = ["output", "permission", "timeout", "tool"] as const;

function refOf(
  service: string,
  member: string,
  spec: MemberSpec,
): AnyStateRef | AnyMethodRef | AnyFollowRef {
  if (Schema.isSchema(spec)) return { kind: "state", service, member, schema: spec as Wire };
  if (isFollow(spec)) {
    const called = CALL_ONLY.filter((key) => key in spec);
    if (called.length)
      throw new TypeError(
        `${service}.${member}: a state with an input is no call, so it has no ${called.join(", ")}`,
      );
    return {
      kind: "follow",
      service,
      member,
      input: inputSchema(spec.input),
      schema: spec.state,
      errors: errorsSchema(spec.errors),
      spec,
    } as AnyFollowRef;
  }
  const method = spec as MethodSpec;
  return {
    kind: "method",
    service,
    member,
    tool: method.tool !== undefined,
    input: inputSchema(method.input),
    output: method.output ?? Schema.Void,
    errors: errorsSchema(method.errors),
    spec: method,
  } as AnyMethodRef;
}

/** An input's fields as one schema. An empty object takes no field:
 * Effect's Struct({}) would take any value. */
const inputSchema = (fields: WireFields | undefined) =>
  fields && Object.keys(fields).length ? Schema.Struct(fields) : NO_INPUT;
/** Failures as they cross (`failureWire`), which is how a caller reads one. */
const errorsSchema = (errors: readonly AnyCodedErrorClass[] | undefined) =>
  errors?.length ? Schema.Union(errors.map(failureWire)) : Schema.Never;

/**
 * A service a quark offers: its live state (a bare schema) and its methods,
 * each a ref by its name.
 *
 * ```ts
 * export const Switch = defineService("switch", {
 *   state: Schema.Struct({ on: Schema.Boolean }),
 *   set: { input: { on: Schema.Boolean }, tool: { title: "Set the switch", description: "…" } },
 * })
 * ```
 */
export function defineService<const Name extends string, const M extends Members>(
  name: Name,
  members: M,
): Service<Name, M> {
  if (isMatters(name))
    throw new TypeError(
      `"${name}" is the name of one of Matter's hooks (Copies, Forks, Gluons.of, Shell): name your service another way`,
    );
  return matterService(name, members);
}

/** Names Matter's hooks into a quark take, which no service of the quark's may. */
const isMatters = (name: string) =>
  name === "copies" ||
  name === "forks" ||
  name === SHELL_HOOK ||
  name === "settings" ||
  name.startsWith("gluons-");

/** A service of Matter's own hooks, which the quark implements. */
export function matterService<const Name extends string, const M extends Members>(
  name: Name,
  members: M,
): Service<Name, M> {
  return Object.freeze({
    ...refsOf(name, members),
    [SERVICE]: Object.freeze({ name, members }),
  }) as unknown as Service<Name, M>;
}

/** How one side of a member crosses as JSON: `decode` from what arrived,
 * strictly (a missing, mistyped or unknown key fails), and `encode` for
 * sending. An input's encode leaves its checks to main, which refuses a bad
 * one with why; an answer's checks hold as it is encoded, since nothing
 * checks it after. */
export interface WireForm<T> {
  readonly decode: (json: unknown) => Effect.Effect<T, Schema.SchemaError>;
  readonly encode: (value: T) => Effect.Effect<unknown, Schema.SchemaError>;
}

const formOf = <T>(schema: Schema.Codec<T, unknown>, checked = true): WireForm<T> => ({
  decode: Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" }),
  encode: Schema.encodeUnknownEffect(schema, {
    disableChecks: !checked,
  }) as WireForm<T>["encode"],
});

const forms = new WeakMap<object, unknown>();

/**
 * A member's wire form, its one owner: what the quark's process, a window
 * and `runQuark` each decode and encode it with. A method's input and
 * answer cross in their JSON form (`Schema.toCodecJson`), so a
 * transformation (`FiniteFromString`) or a value JSON has no form of (`Date`,
 * as an answer) means the same on every side. A state member crosses as its
 * value, which the build holds to a schema with no encoding
 * (`wire-json-schema.ts`). Made once per member, as it is first used.
 */
export function wireOf<I, O, E>(
  ref: MethodRef<I, O, E>,
): { readonly input: WireForm<I>; readonly output: WireForm<O> };
export function wireOf<A>(ref: StateRef<A>): WireForm<A>;
export function wireOf<I, A, E>(
  ref: FollowRef<I, A, E>,
): { readonly input: WireForm<I>; readonly state: WireForm<A> };
export function wireOf(ref: AnyMethodRef | AnyStateRef | AnyFollowRef): unknown {
  const known = forms.get(ref);
  if (known) return known;
  const made =
    ref.kind === "state"
      ? formOf(ref.schema as Schema.Codec<unknown, unknown>)
      : ref.kind === "follow"
        ? {
            input: formOf(Schema.toCodecJson(ref.input as Schema.Codec<unknown>), false),
            state: formOf(ref.schema as Schema.Codec<unknown, unknown>),
          }
        : {
            input: inputForm(ref),
            output: formOf(Schema.toCodecJson(ref.output as Schema.Codec<unknown>)),
          };
  forms.set(ref, made);
  return made;
}

/** How a live member's value crosses: a state member's, or a follow's state. */
export const stateForm = (ref: AnyLiveRef): WireForm<unknown> =>
  ref.kind === "follow" ? wireOf(ref).state : wireOf(ref);

function inputForm(ref: AnyMethodRef): WireForm<unknown> {
  const form = formOf(Schema.toCodecJson(ref.input as Schema.Codec<unknown>), false);
  if (ref.spec.input) return form;
  // A method without input takes nothing from a window and `{}` from an
  // agent's tool call, and answers its handler `undefined` for both.
  return {
    decode: (input) =>
      input === undefined ? Effect.succeed(undefined) : Effect.as(form.decode(input), undefined),
    encode: () => Effect.succeed(undefined),
  };
}

/** Decode a method's input strictly, as Matter does before its handler runs:
 * a missing, mistyped or unknown key fails. */
export const decodeInput =
  <I>(ref: MethodRef<I, unknown, unknown>) =>
  (input: unknown) =>
    wireOf(ref).input.decode(input);
