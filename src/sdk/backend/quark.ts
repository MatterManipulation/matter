// biome-ignore-all lint/suspicious/noExplicitAny: lists of services, refs and implementations of any shape; each check below reads their precise types
import type * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import type { AgentKey } from "../agents.ts";
import type { CodedFailure, MatterFailure } from "../coded-error.ts";
import {
  type AnyContractVersion,
  type ContractIdOf,
  contractOf,
  type NotInUses,
  type Uses,
} from "../public-interface.ts";
import type { CommandRef } from "../quark-commands.ts";
import {
  type AnyService,
  type ErrorsOf,
  type FollowRef,
  type InputOf,
  type Members,
  type OutputOf,
  SERVICE,
  type StateRef,
  type Wire,
} from "../service.ts";
import type { SecretRef, SettingRef } from "../settings.ts";
import type {
  Agents,
  Call,
  Generate,
  GluonChanges,
  GluonRefs,
  Loopback,
  OnlyInACall,
  Palette,
  Person,
  Poller,
  Processes,
  Quark,
  QuarkState,
  Secrets,
  Settings,
  Setup,
  State,
  Web,
  Windows,
} from "./services.ts";

/** What Matter provides a quark's run: `start` and every handler may need them. */
export type RunServices =
  | State
  | Poller
  | Palette
  | Setup
  | Person
  | Processes
  | Quark
  | Secrets
  | Settings
  | Agents
  | Generate
  | GluonChanges
  | GluonRefs
  | Loopback
  | Web
  | Windows
  | Scope.Scope;

type MembersOf<S> = S extends { readonly [SERVICE]: { readonly members: infer M extends Members } }
  ? M
  : never;
type NameOf<S> = S extends { readonly [SERVICE]: { readonly name: infer N extends string } }
  ? N
  : never;

/** A state with an input's member spec. */
type FollowSpecOf<M> = M extends { readonly state: infer A extends Wire } ? A : never;
type FollowRefOf<S, K extends string> = FollowRef<
  InputOf<MembersOf<S>[K]>,
  FollowSpecOf<MembersOf<S>[K]>["Type"],
  ErrorsOf<MembersOf<S>[K]>,
  NameOf<S>,
  K
>;

/** What a state with an input's handler answers for one input: the state a
 * window reads (`State.memory` or `State.stored`, made in the handler's
 * scope), and the work that feeds it, which runs while it is read. A
 * failure of the work ends the read with it; work that ends leaves the
 * value shown. */
export interface Followed<Ref extends FollowRef<any, any, any>, E = never, R = never> {
  readonly state: QuarkState<Ref, any>;
  readonly work?: Effect.Effect<unknown, E, R>;
}

/** What implements each member: a state member the `QuarkState` made for it,
 * a method a handler answering its output, and a state with an input a
 * handler answering what it reads (`Followed`), in a scope that ends as its
 * last reader leaves; each fails only with its declared errors or Matter's
 * own. `R` is what the handlers need (`Call`, a service of the quark's
 * own): a map typed with it says so, and `defineQuark` checks it is
 * provided. */
export type Handlers<S extends AnyService, R = never> = {
  readonly [K in keyof MembersOf<S> & string]: MembersOf<S>[K] extends Wire
    ? QuarkState<StateRef<MembersOf<S>[K]["Type"], NameOf<S>, K>, any>
    : MembersOf<S>[K] extends { readonly state: Wire }
      ? (
          input: InputOf<MembersOf<S>[K]>,
        ) => Effect.Effect<
          Followed<FollowRefOf<S, K>, ErrorsOf<MembersOf<S>[K]> | MatterFailure, R>,
          ErrorsOf<MembersOf<S>[K]> | MatterFailure,
          R | Scope.Scope
        >
      : (
          input: InputOf<MembersOf<S>[K]>,
        ) => Effect.Effect<OutputOf<MembersOf<S>[K]>, ErrorsOf<MembersOf<S>[K]> | MatterFailure, R>;
};

/** What a handler must be before its failures are checked: an Effect of the
 * method's output, failing with anything, so an undeclared failure reads as
 * `NotInErrors` on its member rather than as a mismatch of Effect's types.
 * Its requirement is `any`, which only this has: an implementation that
 * failed these checks is inferred as this, and `Refused` reads that. */
type Shapes<S extends AnyService> = {
  readonly [K in keyof MembersOf<S> & string]: MembersOf<S>[K] extends Wire
    ? Handlers<S>[K]
    : MembersOf<S>[K] extends { readonly state: Wire }
      ? (input: InputOf<MembersOf<S>[K]>) => Effect.Effect<
          {
            readonly state: QuarkState<FollowRefOf<S, K>, any>;
            readonly work?: Effect.Effect<unknown, unknown, any>;
          },
          unknown,
          any
        >
      : (input: InputOf<MembersOf<S>[K]>) => Effect.Effect<OutputOf<MembersOf<S>[K]>, unknown, any>;
};

/** The type error for a failure a handler can fail with that its method's
 * `errors` doesn't list: add the code to `errors`, or catch it. */
interface NotInErrors<Code extends string> {
  readonly "~matter/add-to-errors": Code;
}
/** What a failure that isn't a `CodedError` reads as in `NotInErrors`. */
type PlainError = "a plain error: fail with a CodedError";
type CodesOf<E> = E extends CodedFailure ? E["_tag"] : PlainError;

/** What a state with an input's `work` fails with and needs. */
type WorkOf<A> = A extends { readonly work?: Effect.Effect<any, infer E, infer R> }
  ? { readonly error: E; readonly needs: R }
  : { readonly error: never; readonly needs: never };
/** What a handler fails with and needs: a state with an input's, its work's
 * too. */
type HandlerOf<F, Follows extends boolean> = F extends (
  ...input: any[]
) => Effect.Effect<infer A, infer E, infer R>
  ? Follows extends true
    ? { readonly error: E | WorkOf<A>["error"]; readonly needs: R | WorkOf<A>["needs"] }
    : { readonly error: E; readonly needs: R }
  : { readonly error: never; readonly needs: never };
type IsFollow<M> = M extends { readonly state: Wire } ? true : false;
type HandlerAt<S extends AnyService, H, K extends keyof H & keyof MembersOf<S>> = HandlerOf<
  H[K],
  IsFollow<MembersOf<S>[K]>
>;
type Undeclared<S extends AnyService, H, K extends keyof H & keyof MembersOf<S>> = Exclude<
  HandlerAt<S, H, K>["error"],
  ErrorsOf<MembersOf<S>[K]> | MatterFailure
>;

/** Each member's failures beyond its `errors` and Matter's own, named; and
 * for a state with an input, which is no call, a need of `Call`. */
type ErrorsChecked<S extends AnyService, H> = {
  readonly [K in keyof H & keyof MembersOf<S>]: [Undeclared<S, H, K>] extends [never]
    ? IsFollow<MembersOf<S>[K]> extends true
      ? [Extract<HandlerAt<S, H, K>["needs"], Call>] extends [never]
        ? unknown
        : OnlyInACall<K & string>
      : unknown
    : NotInErrors<CodesOf<Undeclared<S, H, K>>>;
};

type RequirementsOf<S extends AnyService, H> = {
  [K in keyof H & keyof MembersOf<S>]: HandlerAt<S, H, K>["needs"];
}[keyof H & keyof MembersOf<S>];

/** The tools of a service whose calls are said in one line (`tool.describes`). */
type Describing<S extends AnyService> = {
  [K in keyof MembersOf<S> & string]: MembersOf<S>[K] extends {
    readonly tool: { readonly describes: true };
  }
    ? K
    : never;
}[keyof MembersOf<S> & string];

/** What says each describing tool's call in one line before it runs: a
 * function of the call's input and what the quark holds, which changes
 * nothing and never waits on an upstream. Its second argument names only
 * the asking agent of this installation's own, as `Call.ownAgent` would.
 * It answers nothing where it has nothing better than the tool's title,
 * and has no `Call`: none has begun. */
export type Describers<S extends AnyService, R = never> = {
  readonly [K in Describing<S>]: (
    input: InputOf<MembersOf<S>[K]>,
    context: { readonly ownAgent: AgentKey | undefined },
  ) => Effect.Effect<string | undefined, CodedFailure, R>;
};
/** What a describer must be before its needs are checked, as `Shapes`. */
type DescribeShapes<S extends AnyService> = Describers<S, any>;
type DescribeNeeds<D> = {
  [K in keyof D]: D[K] extends (...input: any[]) => Effect.Effect<any, any, infer R> ? R : never;
}[keyof D];
/** A describer that needs `Call`, which no call has begun to give. */
type DescribeChecked<D> = {
  readonly [K in keyof D]: [Extract<DescribeNeeds<Pick<D, K>>, Call>] extends [never]
    ? unknown
    : OnlyInACall<K & string>;
};
/** The type error for a describer of a member that is no tool describing its calls. */
interface NotDescribing<Member extends string> {
  readonly "~matter/describes-no-call": Member;
}
/** The type error for `describe` on a service none of whose tools
 * `describes` its calls. */
interface NoToolDescribes {
  readonly "~matter/no-tool-describes": true;
}
type Describes<S extends AnyService> = [Describing<S>] extends [never] ? NoToolDescribes : unknown;
/** The first form takes no describer: one with a describing tool is owed
 * one, which only the second form takes, checked. */
type DescribersOwed<S extends AnyService> = [Describing<S>] extends [never] ? [] : [said: never];

/** A service's implementation, as `start` returns it, carrying what its
 * handlers need so `defineQuark` checks it. */
export interface Implementation<S extends AnyService, R> {
  readonly service: S;
  readonly handlers: Handlers<S, R>;
  /** Each describing tool's line for a call (`Describers`). */
  readonly describe?: Describers<S, R>;
  /** What its handlers need: types only. */
  readonly "~matter/requires"?: R;
}

/**
 * Implements a service: each state member by the state `State.stored` or
 * `State.memory` made for it, each method by a handler. A handler's failures
 * are its declared `errors` and Matter's own; anything else fails to compile.
 * A service with a tool that `describes` its calls takes a third argument,
 * `{ describe }`, with each such tool's describer (`Describers`).
 */
export function implement<
  S extends AnyService,
  const H extends Shapes<S> & ErrorsChecked<S, H>,
  const D extends DescribeShapes<S> &
    DescribeChecked<D> &
    Describes<S> & { readonly [K in Exclude<keyof D, Describing<S>>]: NotDescribing<K & string> },
>(
  service: S,
  handlers: H & { readonly [K in Exclude<keyof H, keyof Handlers<S>>]: never },
  said: { readonly describe: D },
): Implementation<S, RequirementsOf<S, H> | DescribeNeeds<D>>;
export function implement<S extends AnyService, const H extends Shapes<S> & ErrorsChecked<S, H>>(
  service: S,
  handlers: H & { readonly [K in Exclude<keyof H, keyof Handlers<S>>]: never },
  ...owed: DescribersOwed<S>
): Implementation<S, RequirementsOf<S, H>>;
export function implement(
  service: AnyService,
  handlers: object,
  said?: { readonly describe?: object },
): Implementation<AnyService, unknown> {
  const { name, members } = service[SERVICE];
  const missing = Object.keys(members).filter((member) => !Object.hasOwn(handlers, member));
  const extra = Object.keys(handlers).filter((member) => !Object.hasOwn(members, member));
  if (missing.length || extra.length)
    throw new TypeError(
      `${name}: ${[missing.length ? `${missing.join(", ")} not implemented` : "", extra.length ? `${extra.join(", ")} not declared` : ""].filter(Boolean).join("; ")}`,
    );
  const describe = said?.describe ?? {};
  const describing = Object.keys(members).filter(
    (member) => (members[member] as { tool?: { describes?: true } }).tool?.describes === true,
  );
  const undescribed = describing.filter((member) => !Object.hasOwn(describe, member));
  const unasked = Object.keys(describe).filter((member) => !describing.includes(member));
  if (undescribed.length || unasked.length)
    throw new TypeError(
      `${name}: ${[undescribed.length ? `${undescribed.join(", ")} describes its calls, and describe has none for it` : "", unasked.length ? `describe has ${unasked.join(", ")}, which is no tool that describes its calls` : ""].filter(Boolean).join("; ")}`,
    );
  // The checks above made each handler's failures its method's own.
  return Object.freeze({
    service,
    handlers: Object.freeze({ ...handlers }) as Handlers<AnyService, unknown>,
    ...(describing.length
      ? { describe: Object.freeze({ ...describe }) as Describers<AnyService, unknown> }
      : {}),
  });
}

/** The type error for a requirement nothing provides: `provide` a layer for it. */
interface Unprovided<R> {
  readonly "~matter/provide-a-layer-for": R;
}
/** The type error for a listed service `start` doesn't implement. */
interface NotImplemented<Name extends string> {
  readonly "~matter/implement": Name;
}
/** The type error for an implemented service `services` doesn't list. */
interface NotInServices<Name extends string> {
  readonly "~matter/add-to-services": Name;
}

/** What `start`, its handlers and `provide` need beyond what the run has, as
 * the one named error that says what to change. */
type Refused<Missing, Where extends string> = [Missing] extends [never]
  ? unknown
  : // An implementation that failed its own checks needs `any` (`Shapes`):
    // its error is the one to read, so none is added here. A requirement
    // widened to `unknown` is refused as one nothing provides.
    0 extends 1 & Missing
    ? unknown
    : [Extract<Missing, Uses<string>>] extends [never]
      ? [Extract<Missing, Call>] extends [never]
        ? Unprovided<Missing>
        : OnlyInACall<Where>
      : NotInUses<IdOf<Extract<Missing, Uses<string>>>>;
type IdOf<U> = U extends Uses<infer Id> ? Id : never;

type ImplementedCheck<Listed, Implemented> = [Exclude<Listed, Implemented>] extends [never]
  ? [Exclude<Implemented, Listed>] extends [never]
    ? unknown
    : NotInServices<NameOf<Exclude<Implemented, Listed>>>
  : NotImplemented<NameOf<Exclude<Listed, Implemented>>>;

type UsedIds<U extends readonly AnyContractVersion[]> = U[number] extends infer C
  ? C extends AnyContractVersion
    ? Uses<ContractIdOf<C>>
    : never
  : never;

/** What `defineQuark` takes, before its checks. */
export interface QuarkSpec {
  readonly services: readonly AnyService[];
  readonly uses?: readonly AnyContractVersion[];
  /** The quark's own services' layer; it fails only with coded failures. */
  readonly provide?: Layer.Layer<never, CodedFailure, any>;
  readonly start: Effect.Effect<readonly Implementation<any, any>[], CodedFailure, any>;
  /** Its settings (`defineSettings`), its rows in Matter's settings, declared
   * in a file the window imports too, never in `src/index.ts`. */
  readonly settings?: { readonly [key: string]: SettingRef<any> | SecretRef };
  /** Its commands (`defineCommands`), in the palette and Shortcuts, declared
   * beside its settings. */
  readonly commands?: { readonly [key: string]: CommandRef };
}

type CommandsIn<D> = D extends { readonly commands: infer C } ? C[keyof C] : never;
type CommandServices<D> =
  CommandsIn<D> extends infer C
    ? C extends CommandRef<string, boolean, infer S>
      ? S
      : never
    : never;

type Named<Missing extends string, Refusal> = [Missing] extends [never] ? unknown : Refusal;

type StartOf<D> = D extends { readonly start: Effect.Effect<readonly (infer I)[], any, infer R> }
  ? { readonly impl: I; readonly needs: R }
  : never;
type UsedOf<D> = D extends { readonly uses: infer U extends readonly AnyContractVersion[] }
  ? UsedIds<U>
  : never;
type LayerOf<D> = D extends { readonly provide: infer L extends Layer.Any }
  ? L
  : Layer.Layer<never>;
type ListedOf<D> = D extends { readonly services: readonly (infer S)[] } ? S : never;
type HandlerNeeds<I> = I extends Implementation<any, infer R> ? R : never;
type ImplementedOf<I> = I extends Implementation<infer S, any> ? S : never;

/** What `start` needs as it runs, `provide`'s layer included, which is built
 * for the run, outside any call. */
type StartNeeds<D> = StartOf<D>["needs"] | Layer.Services<LayerOf<D>>;
type HandlersNeed<D> = HandlerNeeds<StartOf<D>["impl"]>;
/** What supplies the rest: the run and the quark's own layer. A layer never
 * supplies a contract version or a call, which `uses` and Matter alone do. */
type Supplied<D> = RunServices | Layer.Success<LayerOf<D>> | Uses<string> | Call;

/** Every check `defineQuark` makes, each on the property it is about, as
 * the one named error that says what to change there. */
type Checked<D> = {
  readonly start: Refused<
    | Exclude<Extract<StartNeeds<D> | HandlersNeed<D>, Uses<string>>, UsedOf<D>>
    | Extract<StartNeeds<D>, Call>
    | Exclude<StartNeeds<D> | HandlersNeed<D>, Supplied<D>>,
    "start"
  >;
  readonly services: ImplementedCheck<ListedOf<D>, ImplementedOf<StartOf<D>["impl"]>>;
  readonly commands?: Named<
    Exclude<CommandServices<D>, NameOf<ListedOf<D>>>,
    NotInServices<Exclude<CommandServices<D>, NameOf<ListedOf<D>>>>
  >;
};

/** What marks a quark's definition, the same symbol in every copy of the kit. */
export const QUARK: unique symbol = Symbol.for("matter.quark") as never;

/** A quark's backend, as its `src/index.ts` exports it by default. */
export interface QuarkDefinition<D extends QuarkSpec = QuarkSpec> {
  readonly [QUARK]: true;
  readonly services: D["services"];
  readonly uses: readonly AnyContractVersion[];
  readonly provide: Layer.Layer<never, CodedFailure, any> | undefined;
  readonly start: QuarkSpec["start"];
  readonly settings: NonNullable<QuarkSpec["settings"]>;
  readonly commands: NonNullable<QuarkSpec["commands"]>;
}

/**
 * A quark's backend: the services it offers, the contract versions it uses,
 * the layer of its own services (an upstream client, say), and `start`, which
 * acquires what the quark owns for the run and implements each service.
 *
 * Its `settings` and `commands` are listed here too: this one definition is
 * what Matter, the build and its tests read them from. Its views stay in
 * `ui/views.ts`, which the build reads on its own.
 *
 * It compiles only when everything `start`, its handlers and `provide` need
 * is the run's, a used version (`NotInUses<"provider/name@v1">` names one
 * missing from `uses`) or `provide`'s, when `Call` is needed only in
 * handlers, when each listed service is implemented, and when each command
 * runs a method of a listed service (`NotInServices`).
 */
// The checks sit in D's constraint, read once D is inferred: in the
// parameter's type they would steer inference, and an inline
// `Layer.succeed(…)` would lose its type.
export function defineQuark<const D extends QuarkSpec & Checked<D>>(
  definition: D,
): QuarkDefinition<D> {
  const names = new Set<string>();
  for (const service of definition.services) {
    const declared = service?.[SERVICE];
    if (!declared)
      throw new TypeError(
        "services lists something that isn't a service: defineService or a contract's version",
      );
    const id = contractOf(service);
    const name = id ? `${declared.name}@v${id.version}` : declared.name;
    if (names.has(name)) throw new TypeError(`services lists ${name} twice`);
    names.add(name);
  }
  for (const used of definition.uses ?? [])
    if (!contractOf(used))
      throw new TypeError(
        "uses lists something that isn't a contract's version, such as Counter.v1",
      );
  return Object.freeze({
    [QUARK]: true as const,
    services: definition.services,
    uses: definition.uses ?? [],
    provide: definition.provide,
    start: definition.start,
    settings: definition.settings ?? {},
    commands: definition.commands ?? {},
  });
}
