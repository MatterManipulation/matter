import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import type { MatterFailure } from "./coded-error.ts";
import type { DependencyUnavailable } from "./failures.ts";
import { quarkIdSchema } from "./quark-id.ts";
import {
  type ErrorsOf,
  type InputOf,
  type Members,
  type OutputOf,
  refsOf,
  SERVICE,
  type Service,
  type ServiceDeclaration,
  type Wire,
} from "./service.ts";

/** What a consumer's code needs when it uses one contract version: the
 * requirement `yield* Counter.v1` adds, by provider, name and version, so two
 * providers' same-named contracts never stand in for each other. */
export interface Uses<Id extends string> {
  readonly "~matter/uses": Id;
}

/** The type error a contract used but missing from `defineQuark`'s `uses`
 * reads as: add the version it names. */
export interface NotInUses<Id extends string> {
  readonly "~matter/add-to-uses": Id;
}

/** Whether a used contract's provider is connected now, starting, or not
 * there (absent, off, failed, or offering another shape). */
export type Availability = "connected" | "connecting" | "unavailable";

/** A contract version's client, as a consumer yields it: each method a call,
 * each state member its changes, and `availability`. Every call can fail
 * `DEPENDENCY_UNAVAILABLE` while the provider isn't connected, and a state
 * member's stream fails so as its provider goes: one that must follow it
 * again once it is back reads `availability`. */
export type ClientOf<M extends Members> = {
  readonly availability: Stream.Stream<Availability>;
} & {
  readonly [K in keyof M]: M[K] extends Wire
    ? Stream.Stream<M[K]["Type"], DependencyUnavailable>
    : (
        ...input: InputOf<M[K]> extends void ? [] : [input: InputOf<M[K]>]
      ) => Effect.Effect<OutputOf<M[K]>, ErrorsOf<M[K]> | DependencyUnavailable | MatterFailure>;
};

/** The names a contract's member can't take, where a service's can: its
 * version is also the key a consumer yields, which has them (`use`, `key`,
 * `of`…), and its client has `availability`. Those every object has
 * (`toString`…) no type can refuse, a literal having them: making the
 * contract does (`refsOf`), as it refuses what only the key itself shows. */
type KeyMember =
  | Exclude<Extract<keyof Context.Service<never, never>, string>, keyof typeof Object.prototype>
  | keyof ClientOf<Record<never, never>>;
type NoKeyMembers = { readonly [K in KeyMember]?: never };

const CONTRACT: unique symbol = Symbol.for("matter.contract") as never;

/** One version of a provider's contract: a service the provider implements,
 * whose members are refs, and the key a consumer yields for its client. */
export type ContractVersion<
  Provider extends string,
  Name extends string,
  Version extends string,
  M extends Members,
> = Service<Name, M> &
  Context.Service<Uses<`${Provider}/${Name}@${Version}`>, ClientOf<M>> & {
    readonly [CONTRACT]: {
      readonly provider: Provider;
      readonly name: Name;
      readonly version: number;
    };
  };

// biome-ignore lint/suspicious/noExplicitAny: a key's identifier and client are invariant; ContractIdOf reads the precise one
type AnyKey = Context.Service<any, any>;

/** Any contract version, as `uses` lists them. */
export type AnyContractVersion = ServiceDeclaration &
  AnyKey & {
    readonly [CONTRACT]: {
      readonly provider: string;
      readonly name: string;
      readonly version: number;
    };
  };

/** The id a version's requirement carries: `provider/name@v1`. */
export type ContractIdOf<C> = C extends Context.Service<Uses<infer Id>, unknown> ? Id : never;

type Versions = { readonly [version: `v${number}`]: Members };

const VERSION = /^v[1-9][0-9]{0,5}$/;

/**
 * A contract other quarks may use, named by its provider (this quark's id)
 * and its own name, with each version it serves.
 *
 * ```ts
 * export const Counter = publicInterface({ provider: "example-provider", name: "counter" }, {
 *   v1: { read: { output: Schema.Int }, add: { input: { by: Schema.Int }, output: Schema.Int } },
 * })
 * ```
 *
 * The build checks `provider` is the quark whose contract package this is.
 * Changing a version's members is a new version beside it.
 */
export function publicInterface<
  const Provider extends string,
  const Name extends string,
  const V extends Versions,
>(
  { provider, name }: { readonly provider: Provider; readonly name: Name },
  versions: V & { readonly [K in keyof V]: V[K] & NoKeyMembers },
): {
  readonly [K in keyof V & string]: V[K] extends Members
    ? ContractVersion<Provider, Name, K, V[K]>
    : never;
} {
  if (
    !Result.isSuccess(
      Schema.decodeUnknownResult(quarkIdSchema, { onExcessProperty: "error" })(provider),
    )
  )
    throw new TypeError(
      `${JSON.stringify(provider)} is no quark id; a contract names its provider`,
    );
  const entries = Object.entries(versions as Versions);
  if (!entries.length) throw new TypeError(`${name} declares no version: { v1: { … } }`);
  return Object.freeze(
    Object.fromEntries(
      entries.map(([version, members]) => {
        if (!VERSION.test(version))
          throw new TypeError(
            `${name}'s versions are v1, v2 and on, up to six digits: ${JSON.stringify(version)} isn't one`,
          );
        const key = Context.Service<never>(`@matter/${provider}/${name}@${version}`);
        if ("availability" in members)
          throw new TypeError(
            `${name}.availability: a contract's client has an availability already; name the member another way`,
          );
        const service = `${name}@${Number(version.slice(1))}`;
        const declared = Object.assign(key, refsOf(name, members, { provider, service, key }), {
          [SERVICE]: Object.freeze({ name, members }),
          [CONTRACT]: Object.freeze({ provider, name, version: Number(version.slice(1)) }),
        });
        return [version, Object.freeze(declared)];
      }),
    ),
  ) as never;
}

/** Whether a declared service is a contract version, and whose. */
export const contractOf = (
  service: object,
): { readonly provider: string; readonly name: string; readonly version: number } | undefined =>
  (service as { [CONTRACT]?: { provider: string; name: string; version: number } })[CONTRACT];

/** Where Matter routes a quark's service: `<quark>.<name>`, and for a
 * contract's version `<quark>.<name>@<version>`, as its manifest lists it. */
export const routeOf = (quark: string, service: ServiceDeclaration): string => {
  const contract = contractOf(service);
  const route = `${quark}.${service[SERVICE].name}`;
  return contract ? `${route}@${contract.version}` : route;
};
