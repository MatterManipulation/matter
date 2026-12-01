import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { Platform } from "../src/platforms.ts";
import { mainPoller } from "../src/quark-host/poller.ts";
import { LOADER_VERSION } from "../src/updates/eligible.ts";
import { trusting } from "../src/updates/installer.ts";
import { archiveCheck, type ReleaseKeys, verifyManifest } from "../src/updates/manifest.ts";
import { SiteUnreached } from "../src/updates/site.ts";
import { Updates } from "../src/updates/updates.ts";

/** The restart gate, as a paired computer's press meets it: whether Matter
 * running `running` on `home` restarts into `version`, a version already on
 * disk, once it has started well and read what is there. Its site is out of
 * reach. */
export const restartsInto = (options: {
  home: string;
  running: string;
  version: string;
  keys: ReleaseKeys;
  platform: Platform;
  electron: number;
}) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      Updates.layer({
        home: options.home,
        loader: {
          version: options.running,
          electron: options.electron,
          loaderVersion: LOADER_VERSION,
        },
        verify: (text) => trusting(() => verifyManifest(text, options.keys)),
        archiveCheck,
        platform: options.platform,
        site: {
          address: "http://127.0.0.1:9",
          fetch: () => Effect.fail(new SiteUnreached({ cause: new Error("offline") })),
        },
      }).pipe(Layer.provide(mainPoller)),
    );
    const updates = Context.get(context, Updates);
    yield* updates.startedWell;
    // Ends once the versions on disk were read, then one check.
    yield* updates.checkNow;
    return yield* Effect.match(updates.restartsInto(options.version), {
      onSuccess: () => true,
      onFailure: () => false,
    });
  }).pipe(Effect.scoped, Effect.runPromise);
