import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { Platform } from "../platforms.ts";
import { pollerOf } from "../quark-host/poller.ts";
import { matterFailure } from "../sdk/coded-error.ts";
import { answered, boundedText } from "../updates/download.ts";
import {
  brewCasks,
  brewFormulae,
  compareVersions,
  ENGINE_IDS,
  type EngineId,
  engineSpec,
  npmPackages,
  type UpdateManager,
} from "./engines.ts";
import type { EngineRelease, ProgramView } from "./view.ts";

class CheckFailed extends matterFailure<CheckFailed>()("ENGINE_RELEASE_UNAVAILABLE", {
  fields: { title: Schema.String, cause: Schema.Defect() },
  unsent: ["title"],
  message: ({ title }) => `Couldn't check for ${title} updates`,
}) {}

const version = Schema.String.check(Schema.isPattern(/^\d{1,8}\.\d{1,8}\.\d{1,8}$/));
const caskVersion = Schema.String.check(Schema.isPattern(/^\d{1,8}\.\d{1,8}\.\d{1,8}(?:,\d+)?$/));

/** These are reads of public metadata only. The command comes from the
 * installed program's verified owner. No address or command in a response
 * is used, including the download links in Google's installer manifest. */
function source(engine: EngineId, manager: UpdateManager | undefined, platform: Platform) {
  if (manager === "brew") {
    const cask = brewCasks[engine];
    if (cask)
      return {
        url: `https://formulae.brew.sh/api/cask/${cask}.json`,
        schema: Schema.Struct({ token: Schema.Literal(cask), version: caskVersion }),
      };
    const formula = brewFormulae[engine];
    return formula
      ? {
          url: `https://formulae.brew.sh/api/formula/${formula}.json`,
          schema: Schema.Struct({
            name: Schema.Literal(formula),
            versions: Schema.Struct({ stable: version }),
          }),
        }
      : undefined;
  }
  if (engine === "antigravity") {
    const target = platform.replace("win32", "windows").replace("-", "_").replace("x64", "amd64");
    return {
      url: `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${target}.json`,
      schema: Schema.Struct({ version }),
    };
  }
  const name = npmPackages[engine];
  return name
    ? {
        url: `https://registry.npmjs.org/${name}/latest`,
        schema: Schema.Struct({ name: Schema.Literal(name), version }),
      }
    : undefined;
}

const latest = Effect.fn("EngineReleases.latest")(function* (
  engine: EngineId,
  manager: UpdateManager | undefined,
  platform: Platform,
  get: typeof fetch,
) {
  const failed = (cause?: unknown) => new CheckFailed({ title: engineSpec(engine).title, cause });
  const from = source(engine, manager, platform);
  if (!from) return yield* failed();
  return yield* Effect.gen(function* () {
    const { response, reader } = yield* answered(
      Effect.tryPromise({
        try: (signal) => get(from.url, { signal, redirect: "error", credentials: "omit" }),
        catch: failed,
      }),
    );
    if (!response.ok) return yield* failed(response.status);
    // Bound a bad registry answer before decoding its version field.
    const body = yield* boundedText({ reader, limit: 256 * 1024, onError: failed });
    const data = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(from.schema))(body).pipe(
      Effect.mapError(failed),
    );
    // Some casks carry a separate build number after a comma.
    return "versions" in data ? data.versions.stable : data.version.replace(/,\d+$/, "");
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.fail(failed()) }),
  );
});

type Read = { manager: UpdateManager | undefined } & ({ version: string } | { problem: string });

/** One check per computer. A manual check joins an ongoing read. Results
 * belong to a package source, so changing managers hides the old offer and
 * installing an update consumes it without another network request. */
export const makeReleases = Effect.fn("EngineReleases.make")(function* (deps: {
  platform: Platform;
  program(engine: EngineId): ProgramView;
  get: typeof fetch;
  changed(): void;
}) {
  const results = new Map<EngineId, Read>();
  const show = (engine: EngineId, read: Read) =>
    Effect.sync(() => {
      if (Equal.equals(results.get(engine), read)) return;
      results.set(engine, read);
      deps.changed();
    });
  const check = Effect.fn("EngineReleases.check")(function* (engine: EngineId) {
    const program = deps.program(engine);
    if (program.by !== "person") return;
    const manager = program.manager;
    const version = yield* latest(engine, manager, deps.platform, deps.get).pipe(
      Effect.tapError((error) => show(engine, { manager, problem: error.message })),
    );
    yield* show(engine, { manager, version });
  });
  // No query until the initial scan of programs has finished.
  const ready = yield* SubscriptionRef.make(false);
  const poller = pollerOf(ready);
  const checkNow = yield* poller.every(
    "1 hour",
    Effect.forEach(ENGINE_IDS, (engine) => Effect.result(check(engine)), { concurrency: 2 }).pipe(
      Effect.flatMap((reads) => {
        const failed = reads.find((read) => read._tag === "Failure");
        return failed ? Effect.fail(failed.failure) : Effect.void;
      }),
    ),
    undefined,
  );
  return {
    start: SubscriptionRef.set(ready, true),
    // Each failure is already on its row; failing the shared check logs
    // background failures while the poller retries hourly (its backoff cap is 1 hour).
    check: checkNow.pipe(Effect.catch(() => Effect.void)),
    view(engine: EngineId): EngineRelease | undefined {
      const program = deps.program(engine);
      const read = results.get(engine);
      if (program.by !== "person" || !read || read.manager !== program.manager) return undefined;
      if ("problem" in read) return { problem: read.problem };
      if (compareVersions(program.version, read.version) >= 0) return undefined;
      return { latest: read.version, ...(read.manager ? { by: read.manager } : {}) };
    },
  };
});
