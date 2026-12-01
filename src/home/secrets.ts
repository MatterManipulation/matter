import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import { SECRET_VALUE_MAX_BYTES, secretFailure } from "../contract/secrets.ts";
import { SECRET_KEY } from "../sdk/build/manifest.ts";
import type { Coded } from "../sdk/coded-error.ts";
import { FileError, missingFile, removeTree, replace, syncFolder } from "../sdk/files.ts";
import { Home } from "./home.ts";
import { makeLanes } from "./home-files.ts";

const isInstallation = (value: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value);

type Failed<Code extends Parameters<typeof secretFailure>[0]> = Coded<Code>;

type Refused = Failed<"SECRET_INVALID_REQUEST" | "SECRET_INSTALLATION_REMOVED">;
type StoreFailed = Failed<"SECRET_STORE_FAILED">;

const invalid = Effect.fail(secretFailure("SECRET_INVALID_REQUEST"));
const storeFailed = () => secretFailure("SECRET_STORE_FAILED");
const fits = (value: string) =>
  typeof value === "string" &&
  value.length > 0 &&
  Buffer.byteLength(value) <= SECRET_VALUE_MAX_BYTES;
/** A value's own bytes, which are always UTF-8 as written: anything else in
 * the file, as one an earlier Matter sealed, can't be read. */
const asText = new TextDecoder("utf-8", { fatal: true });

/**
 * Each quark's secrets at `<home>/secrets/<installation>/`, each value's own
 * bytes in a file only the person's account can read (0600, in a 0700
 * directory), as T3 Code keeps its own: nothing encrypts them, so anything
 * running as the person can read them. They
 * sit beside the quark's data directory and not in it: a quark clearing its
 * own data never touches them, and removing the quark deletes them alone.
 * Main owns them across a quark's processes: what is asked of one secret runs
 * one at a time in the order asked, and a request given up before its file is
 * renamed writes nothing, so a write a process that has gone asked never wins
 * later.
 */
export class QuarkSecrets extends Context.Service<
  QuarkSecrets,
  {
    readonly get: (
      installation: string,
      key: string,
    ) => Effect.Effect<string | null, Refused | StoreFailed>;
    readonly set: (
      installation: string,
      key: string,
      value: string,
    ) => Effect.Effect<void, Refused | StoreFailed>;
    readonly delete: (
      installation: string,
      key: string,
    ) => Effect.Effect<void, Refused | StoreFailed>;
    /** Deletes the secrets of installations that are gone, after their
     * processes exit: none of them is given a secret again. */
    readonly collect: (
      installed: (installation: string) => boolean,
    ) => Effect.Effect<void, StoreFailed>;
  }
>()("@matter/QuarkSecrets") {
  static readonly layer: Layer.Layer<QuarkSecrets, never, Home> = Layer.effect(
    QuarkSecrets,
    Effect.gen(function* () {
      const root = join((yield* Home).path, "secrets");
      const { inLane, settled } = yield* makeLanes;
      const retired = yield* Ref.make<ReadonlySet<string>>(new Set());

      /** Where a secret is kept: its key's hash, so no file name tells a key. */
      const pathOf = Effect.fnUntraced(function* (installation: string, key: string) {
        if (!isInstallation(installation) || !SECRET_KEY.test(key)) return yield* invalid;
        if ((yield* Ref.get(retired)).has(installation))
          return yield* Effect.fail(secretFailure("SECRET_INSTALLATION_REMOVED"));
        const name = createHash("sha256").update(key, "utf8").digest("hex");
        return join(root, installation, `${name}.secret`);
      });
      const read = (path: string) =>
        Effect.tryPromise({
          try: async () => asText.decode(await readFile(path)),
          catch: (cause) => new FileError({ cause }),
        }).pipe(
          Effect.catchIf(
            (error) => missingFile(error.cause),
            () => Effect.succeed(null),
          ),
          Effect.mapError(storeFailed),
        );
      /** A new file flushed and renamed over the old, with its folder
       * flushed after: the secret is the earlier value or this one, whole,
       * and a write given up before the rename leaves the earlier one. Each
       * is made with its mode, never changed after. */
      const write = Effect.fnUntraced(function* (path: string, value: string) {
        const folder = dirname(path);
        const temporary = `${path}.${randomUUID()}.tmp`;
        // Each step finishes once begun, so giving up between them leaves no
        // copy being written behind the one removed here.
        const staged = Effect.gen(function* () {
          yield* Effect.tryPromise({
            try: () => mkdir(folder, { recursive: true, mode: 0o700 }),
            catch: storeFailed,
          });
          yield* Effect.tryPromise({
            try: async () => {
              const handle = await open(temporary, "wx", 0o600);
              try {
                await handle.writeFile(value);
                if (process.platform !== "win32") await handle.chmod(0o600);
                await handle.sync();
              } finally {
                await handle.close();
              }
            },
            catch: storeFailed,
          });
        }).pipe(Effect.uninterruptible);
        const renamed = replace(temporary, path)
          .pipe(Effect.andThen(syncFolder(folder)), Effect.mapError(storeFailed))
          .pipe(Effect.uninterruptible);
        yield* staged.pipe(
          Effect.andThen(renamed),
          Effect.onExit(() => Effect.promise(() => rm(temporary, { force: true }))),
        );
      });
      const remove = (installation: string) =>
        Ref.update(retired, (gone) => new Set([...gone, installation])).pipe(
          // What was already asked of it finishes first, so none brings a secret back.
          Effect.andThen(settled),
          Effect.andThen(removeTree(join(root, installation)).pipe(Effect.mapError(storeFailed))),
        );
      return {
        get: Effect.fn("QuarkSecrets.get")(function* (installation, key) {
          const path = yield* pathOf(installation, key);
          return yield* inLane(path, read(path));
        }),
        set: Effect.fn("QuarkSecrets.set")(function* (installation, key, value) {
          const path = yield* pathOf(installation, key);
          if (!fits(value)) return yield* invalid;
          yield* inLane(path, write(path, value));
        }),
        delete: Effect.fn("QuarkSecrets.delete")(function* (installation, key) {
          const path = yield* pathOf(installation, key);
          yield* inLane(
            path,
            Effect.tryPromise({ try: () => rm(path, { force: true }), catch: storeFailed }).pipe(
              Effect.andThen(
                syncFolder(dirname(path)).pipe(
                  Effect.catchIf(
                    (error) => missingFile(error.cause),
                    () => Effect.void,
                  ),
                  Effect.mapError(storeFailed),
                ),
              ),
            ),
          );
        }),
        collect: Effect.fn("QuarkSecrets.collect")(function* (installed) {
          yield* settled;
          const held = yield* Effect.tryPromise({
            try: () => readdir(root),
            catch: (cause) => new FileError({ cause }),
          }).pipe(
            Effect.catchIf(
              (error) => missingFile(error.cause),
              () => Effect.succeed<string[]>([]),
            ),
            Effect.mapError(storeFailed),
          );
          for (const installation of held)
            if (isInstallation(installation) && !installed(installation))
              yield* remove(installation);
        }),
      };
    }),
  );
}
