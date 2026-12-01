import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { ServerStart } from "../contract/server.ts";
import type { DeskGone } from "../door/desk.ts";
import { Home } from "../home/home.ts";
import { InstalledQuarks } from "../home/registry.ts";
import { buildQuark } from "../installer/build.ts";
import { collectUpstream } from "../installer/changed-quarks.ts";
import { InstallerHost } from "../installer/host.ts";
import { Installer } from "../installer/installer.ts";
import { Marketplaces } from "../installer/marketplaces.ts";
import { Repositories } from "../installer/repositories.ts";
import type { Site } from "../installer/site-transport.ts";
import { platformOf } from "../platforms.ts";
import { QuarkStates } from "../quark-host/quark-states.ts";
import { failureAccount } from "../sdk/errors.ts";
import { UpdateUntrusted, type Verify } from "../updates/installer.ts";
import { archiveCheck } from "../updates/manifest.ts";
import { MATTER_SITE, SiteUnreached } from "../updates/site.ts";
import { Updates } from "../updates/updates.ts";
import { UpdateDesk } from "./desks.ts";
import { Kit } from "./kit.ts";
import { QuarkChanges } from "./quark-changes.ts";
import { QuarkSet } from "./quarks.ts";
import { type Pass, Rebuilds, tookOver } from "./rebuilds.ts";
import { Looks } from "./themes.ts";

/** Matter's site, for its updates and its own marketplace, asked with no
 * credential. Its answer is taken as it comes: a redirect, which would send
 * the request off the site, is never followed, and fails as any answer but
 * the site's own does. A test build fetches its own server. */
export class MatterSite extends Context.Service<MatterSite, Site>()("@matter/MatterSite") {
  static readonly layer = Layer.succeed(
    MatterSite,
    MatterSite.of({
      address: __MATTER_TEST_SITE__ || MATTER_SITE,
      fetch: (url, init) =>
        Effect.tryPromise({
          try: (signal) =>
            fetch(url, {
              ...(init.headers ? { headers: init.headers } : {}),
              signal,
              ...(__MATTER_TEST_SITE__ ? {} : { redirect: "manual" as const }),
            }),
          catch: (cause) => new SiteUnreached({ cause }),
        }),
    }),
  );
}

/**
 * The installer and the marketplaces, over what main holds: the quarks as
 * the host would load them, each store as one change of the running set
 * (`QuarkChanges`), and the kit. What the last run kept for quarks removed
 * since, and changed quarks' originals written for an agent more than a day
 * ago, go as it starts.
 */
export const installerLayer = (node: string) =>
  Layer.mergeAll(Marketplaces.layer, Installer.layer).pipe(
    Layer.provide(
      Layer.effect(
        InstallerHost,
        Effect.gen(function* () {
          const set = yield* QuarkSet;
          const changes = yield* QuarkChanges;
          const kit = yield* Kit;
          return InstallerHost.of({
            installed: Effect.map(set.load, ({ quarks }) => quarks),
            // What fails past the store is the change's, which the install's answer says.
            commit: (store) =>
              changes
                .commit(Effect.exit(store), (exit) =>
                  Exit.isSuccess(exit) ? exit.value : undefined,
                )
                .pipe(
                  Effect.orDie,
                  Effect.flatMap(({ value, startFailure }) =>
                    Effect.map(value, (manifest) =>
                      startFailure ? { manifest, startFailure } : { manifest },
                    ),
                  ),
                ),
            packages: kit.packages,
            node,
            build: buildQuark,
          });
        }),
      ),
    ),
    Layer.tap(() =>
      Effect.gen(function* () {
        const repositories = yield* Repositories;
        const { path: home } = yield* Home;
        yield* repositories.collect.pipe(
          Effect.catch((error) =>
            Effect.logError(`Collecting kept quark files failed: ${failureAccount(error)}`),
          ),
          Effect.forkScoped,
        );
        yield* collectUpstream(home).pipe(
          Effect.catchDefect((error) =>
            Effect.logError(`Collecting quarks' originals failed: ${failureAccount(error)}`),
          ),
          Effect.forkScoped,
        );
      }),
    ),
  );

/** The loader's check of `latest.json`, asked of the desk: its refusal is
 * the one the loader gave, and with no desk it fails `DeskGone`. */
export const deskVerify =
  (desk: UpdateDesk["Service"]): Verify<DeskGone> =>
  (text) =>
    desk
      .verify(text)
      .pipe(
        Effect.catchTag("UPDATE_UNTRUSTED", ({ message, report }) =>
          Effect.fail(new UpdateUntrusted({ words: message, report })),
        ),
      );

/** Matter's own update, checked on Matter's pace, when this Matter can take
 * one: a downloaded version that its loader can verify, on a platform it
 * ships for. The loader, which alone holds the release keys, verifies a
 * manifest when the desk is asked (`deskVerify`). */
export const updatesLayer = (loader: ServerStart["loader"]) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const platform = platformOf(process.platform, process.arch);
      if (!loader.updates) return Updates.layerOff(loader.version, loader.released);
      if (!platform) return Updates.layerOff(loader.version, true);
      const { path: home } = yield* Home;
      const site = yield* MatterSite;
      return Updates.layer({
        home,
        loader,
        verify: deskVerify(yield* UpdateDesk),
        archiveCheck,
        platform,
        site,
      });
    }),
  );

/** How Matter builds a quark again: as one install, through the change lane;
 * the set shown again, so its failures show where the quarks do; what is on
 * screen, with the person's background, building first. */
export const rebuildPass = Effect.gen(function* () {
  const installer = yield* Installer;
  const changes = yield* QuarkChanges;
  const states = yield* QuarkStates;
  const looks = yield* Looks;
  return {
    rebuild: (quark) => changes.install(installer.rebuild(quark), tookOver),
    reload: changes.change(Effect.void),
    seen: Effect.gen(function* () {
      const backdrop = (yield* looks.painted).appearance.backdrop;
      const onScreen = [...(yield* SubscriptionRef.get(states.seen))];
      return backdrop ? [...onScreen, backdrop.quark] : onScreen;
    }),
  } satisfies Pass;
});

/**
 * Building again, beside the changes: after each change Matter runs, what
 * waited for a provider it brought; and, once the host starts, what an older
 * Matter's kit built.
 */
export const rebuildsLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const rebuilds = yield* Rebuilds;
    const changes = yield* QuarkChanges;
    const pass = yield* rebuildPass;
    const run = yield* FiberSet.makeRuntime<never>();
    yield* changes.ran.heard((quarks) => run(rebuilds.provided(quarks, pass)));
    // After a Matter update, what its kit didn't build is built again, one
    // install at a time; a failed one is shown again with why.
    yield* Effect.flatMap(InstalledQuarks, (installed) => installed.loadForMatter).pipe(
      Effect.flatMap(({ quarks }) => rebuilds.run(quarks, pass)),
      Effect.forkScoped,
    );
  }),
);
