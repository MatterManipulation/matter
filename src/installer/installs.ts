import { randomUUID } from "node:crypto";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import type * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { Permissions } from "../home/permissions.ts";
import {
  type InstalledQuark,
  type InstalledQuarks,
  type InstallTarget,
  QuarkChangedError,
  type QuarkSource,
  stillHeld,
} from "../home/registry.ts";
import { ProcessLedger } from "../owned-process.ts";
import type { SourceManifest } from "../sdk/build/source-manifest.ts";
import { isCodedFailure } from "../sdk/coded-error.ts";
import type { QuarkBuilding } from "../sdk/desktop.ts";
import { withoutKey } from "../without-key.ts";
import { contractsOf } from "./build.ts";
import type { makeBuildQueue } from "./build-queue.ts";
import { type InstallFailure, providerMissing, QuarkInstallCancelledError } from "./failures.ts";
import type { InstallerHost, StoredPackage } from "./host.ts";
import type { Repositories } from "./repositories.ts";
import { type Accounts, shownBuilding } from "./status.ts";

/** What every step of the installer reads: its services, its queue and its
 * accounts. Made once, with the installer's layer. */
export interface Installing extends Accounts {
  readonly home: string;
  readonly host: InstallerHost["Service"];
  readonly quarks: InstalledQuarks["Service"];
  readonly permissions: Permissions["Service"];
  readonly repositories: Repositories["Service"];
  /** Where every process a build starts is recorded. */
  readonly ledger: ProcessLedger["Service"];
  readonly queue: Effect.Success<ReturnType<typeof makeBuildQueue>>;
  /** The builds running, by their own ID, which `cancel` interrupts. */
  readonly builds: FiberMap.FiberMap<string, StoredPackage, InstallFailure>;
  /** Told once a store has run, or failed to: a check reading meanwhile
   * reads again, since what it read may be stale. */
  readonly stored: Effect.Effect<void>;
  /** The folders under review now (`underReview`). */
  readonly copies: Ref.Ref<ReadonlySet<string>>;
}

/** Drops the update offered for `quarkId`: an install took it. */
export const dropOffer = (ctx: Installing, quarkId: string) =>
  SubscriptionRef.update(ctx.status, (now) => {
    if (!now.offers.has(quarkId)) return now;
    return { ...now, offers: withoutKey(now.offers, quarkId) };
  });

/** The quark installed under `id` now, as the host would load it. */
export const installedAs = (ctx: Installing, id: string) =>
  Effect.map(ctx.host.installed, (quarks) => quarks.find((quark) => quark.manifest.id === id));

/** Refuses, before anything builds, an install whose quark's ID is no
 * longer held by what it was asked over. The registry's change refuses the
 * same (`InstalledQuarks.install`), whatever happened while it built: this
 * one only saves a doomed build its minutes. */
export const stillOver = (ctx: Installing, target: InstallTarget, title: string) =>
  Effect.flatMap(installedAs(ctx, target.id), (current) =>
    stillHeld(current, target.over) ? Effect.void : Effect.fail(new QuarkChangedError({ title })),
  );

/** A PROVIDER_MISSING's detail: the providers' IDs, beside what else it says. */
const providersOf = Schema.decodeUnknownOption(
  Schema.Struct({ providers: Schema.NonEmptyArray(Schema.String) }),
);

/** A build that refused a missing provider, named as the person knows it. */
const namedProviders = <E>(error: E, installed: readonly InstalledQuark[], again: boolean) => {
  if (!isCodedFailure(error) || error.code !== "PROVIDER_MISSING") return error;
  const ids = providersOf(error.detail);
  return Option.isNone(ids) ? error : providerMissing(ids.value.providers, installed, again);
};

/** One build and its store, as an install was asked. */
export interface Build {
  readonly folder: string;
  readonly source: QuarkSource;
  /** What the install was asked over: only a package of that quark, over
   * what held its ID then, is stored. */
  readonly target: InstallTarget;
  /** The source quark.json the ID was read (and a review shown) from. */
  readonly read: { text: string; manifest: SourceManifest };
  /** It replaces what `target` is over, a quark from another source. */
  readonly replacing: boolean;
  /** Of what the person's own version declares, the allowed actions its
   * card named as staying on (`Replaced.keeps`): no other stays on. */
  readonly keeps?: readonly string[];
  /** Matter builds again only what is installed. */
  readonly by: QuarkBuilding["by"];
}

/**
 * Builds `folder` and stores the package as the install was asked, shown
 * running under an ID of its own until it ends. `cancel` with that ID, or
 * the caller's interruption, ends the build where it is; once storing has
 * begun, it finishes, and a package stored is answered as stored. A build
 * cancelled by ID before that fails QUARK_INSTALL_CANCELLED.
 */
export const buildAndStore = (ctx: Installing, asked: Build) => {
  const { source, target, read, replacing, keeps, by } = asked;
  const kind = by === "matter" ? "rebuild" : target.over === null ? "install" : "update";
  const what = { quark: read.manifest.id, title: read.manifest.title, kind } as const;
  // The build runs in a fiber of its own, kept by its ID before it shows
  // (a fiber starts as it forks): anything shown running can be cancelled.
  return Effect.gen(function* () {
    const id = randomUUID();
    const kept = yield* Deferred.make<void>();
    // What its store answered, once it has: a package stored is answered as
    // stored, whatever ended its fiber after.
    const stored = yield* Deferred.make<StoredPackage>();
    const work = shownBuilding(ctx.status, id, { ...what, by }, (moved) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const directory = yield* restore(built(ctx, asked, moved));
          yield* moved("installing");
          // From here on it can't be cancelled: the store runs whole, and the
          // offers read before it are stale once it has run or failed.
          return yield* ctx.host
            .commit(
              ctx.quarks.install(directory, {
                source,
                target,
                ...(replacing
                  ? {
                      replace: (installation: string, declared: readonly string[]) =>
                        ctx.permissions.replacing(
                          installation,
                          declared.filter((id) => keeps?.includes(id) === true),
                        ),
                    }
                  : {}),
              }),
            )
            .pipe(
              Effect.tap((result) => Deferred.succeed(stored, result)),
              Effect.ensuring(by === "matter" ? Effect.void : ctx.stored),
            );
        }),
      ).pipe(Effect.scoped),
    );
    // Kept and let go as one: an interrupt between would leave it waiting, kept, for good.
    const fiber = yield* Effect.uninterruptible(
      Effect.tap(FiberMap.run(ctx.builds, id, Effect.andThen(Deferred.await(kept), work)), () =>
        Deferred.succeed(kept, undefined),
      ),
    );
    const exit = yield* Fiber.await(fiber).pipe(
      Effect.onInterrupt(() => FiberMap.remove(ctx.builds, id)),
    );
    if (Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)) {
      if (yield* Deferred.isDone(stored)) return yield* Deferred.await(stored);
      return yield* Effect.fail(new QuarkInstallCancelledError());
    }
    return yield* exit;
  });

  /** The built package, in the build's scope. */
  function built(
    ctx: Installing,
    { folder, source, read, by }: Build,
    moved: (step: QuarkBuilding["step"]) => Effect.Effect<void>,
  ) {
    return Effect.gen(function* () {
      const packages = yield* ctx.host.packages;
      // A copy of Matter's own, a fetched commit or a folder copied for the
      // person, builds from the quark.json text that was read.
      const copied = source.kind !== "folder" || source.path !== folder;
      return yield* ctx.host
        .build(
          {
            packages,
            node: ctx.host.node,
            // A quark built against Matter's packages sees the contracts its
            // installed providers ship, copied while no removal can collect them.
            contracts: (use) =>
              ctx.quarks.holdingPackages(
                Effect.flatMap(ctx.host.installed, (quarks) => use(contractsOf(quarks))),
              ),
          },
          folder,
          {
            ...(copied ? { reviewed: read.text } : {}),
            moved,
            origin:
              source.kind !== "git"
                ? { kind: "folder" }
                : by === "matter"
                  ? { kind: "installed" }
                  : { kind: "offered", commit: source.commit },
          },
        )
        .pipe(
          Effect.provideService(ProcessLedger, ctx.ledger),
          Effect.catch((error) =>
            Effect.flatMap(ctx.host.installed, (installed) =>
              Effect.fail(namedProviders(error, installed, by === "matter")),
            ),
          ),
        );
    });
  }
};

/** Cancels the build `id` names while it builds; one that ended, or is
 * already storing the built package, which then completes, stays as it is. */
export const cancel = (ctx: Installing, id: string) =>
  Effect.gen(function* () {
    const { building } = yield* SubscriptionRef.get(ctx.status);
    const shown = building.get(id);
    if (shown && shown.step !== "installing") yield* FiberMap.remove(ctx.builds, id);
  });
