import { randomUUID } from "node:crypto";
import {
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as Effect from "effect/Effect";
import { missingFile, removeTree, replace } from "../files.ts";
import { jsonText, parseJson } from "./build-json.ts";
/** A real package directory lets npm manage peers without saving kit paths.
 * Exports traverse this junction, so Node and TypeScript still resolve the
 * original files and module identity. No kit code is copied. */
import { optional, probe, reading, writing } from "./effects.ts";

const PACKAGE_SOURCE = ".kit";
const MARKER = ".matter-kit";

export const packageLinkSource = Effect.fn("packageLinkSource")(function* (directory: string) {
  return yield* optional(() => readFile(join(directory, MARKER), "utf8"), ["ENOENT", "ENOTDIR"]);
});

const path = (value: string) => `./${PACKAGE_SOURCE}/${value.replace(/^\.\//, "")}`;
function forward(value: unknown, relative = false, keys = false): unknown {
  if (typeof value === "string") return relative || value.startsWith("./") ? path(value) : value;
  if (Array.isArray(value)) return value.map((entry) => forward(entry, relative, keys));
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        keys && key.startsWith("./") ? path(key) : key,
        forward(entry, relative, keys),
      ]),
    );
  return value;
}

export const linkPackage = Effect.fn("linkPackage")(function* (
  modules: string,
  name: string,
  source: string,
  options?: { copy: true },
) {
  const target = join(modules, name);
  // Builds already hold a canonical contract at its final package path.
  if (
    (yield* probe(() => realpath(target), undefined)) === source &&
    !(yield* Effect.promise(() => lstat(target))).isSymbolicLink()
  )
    return;

  const manifest: Record<string, unknown> = parseJson(
    yield* Effect.promise(() => readFile(join(source, "package.json"), "utf8")),
  );
  if (!options?.copy) {
    for (const key of ["main", "module", "types", "typings", "bin"])
      if (manifest[key] !== undefined) manifest[key] = forward(manifest[key], true);
    if (manifest.typesVersions && typeof manifest.typesVersions === "object")
      manifest.typesVersions = Object.fromEntries(
        Object.entries(manifest.typesVersions).map(([range, mappings]) => [
          range,
          mappings && typeof mappings === "object"
            ? Object.fromEntries(
                Object.entries(mappings).flatMap(([key, value]) => [
                  [key, forward(value, true)],
                  [path(key).slice(2), forward(value, true)],
                ]),
              )
            : mappings,
        ]),
      );
    for (const key of ["exports", "imports"])
      if (manifest[key] !== undefined) manifest[key] = forward(manifest[key]);
    if (manifest.browser !== undefined)
      manifest.browser = forward(manifest.browser, typeof manifest.browser === "string", true);
  }
  const text = jsonText(manifest);
  const matches = () =>
    Effect.gen(function* () {
      return (
        (yield* packageLinkSource(target)) === source &&
        (options?.copy
          ? !(yield* probe(() => lstat(join(target, PACKAGE_SOURCE)), undefined))
          : (yield* probe(() => realpath(join(target, PACKAGE_SOURCE)), "")) === source) &&
        (yield* probe(() => readFile(join(target, "package.json"), "utf8"), "")) === text
      );
    });
  if (yield* matches()) return;
  const made = join(modules, `.matter-link-${randomUUID()}`);
  const aside = `${made}-old`;
  return yield* Effect.gen(function* () {
    if (options?.copy) {
      // Contracts resolve their own imports beside this folder's kit. A
      // junction back into an installed package has no kit above it.
      yield* writing(() =>
        cp(source, made, {
          recursive: true,
          filter: (path) => basename(path) !== "node_modules",
        }),
      );
    } else {
      yield* writing(() => mkdir(made, { recursive: true }));
      yield* writing(() =>
        symlink(
          source,
          join(made, PACKAGE_SOURCE),
          process.platform === "win32" ? "junction" : "dir",
        ),
      );
      // Existing filesystem paths used by tools (Biome's lint directory, for
      // example) keep working. Files and imports use the canonical junction.
      for (const entry of yield* Effect.promise(() => readdir(source, { withFileTypes: true })))
        if (entry.isDirectory() && entry.name !== "node_modules")
          yield* writing(() =>
            symlink(
              join(source, entry.name),
              join(made, entry.name),
              process.platform === "win32" ? "junction" : "dir",
            ),
          );
    }
    yield* writing(() => writeFile(join(made, "package.json"), text));
    yield* writing(() => writeFile(join(made, MARKER), source));
    yield* writing(() => mkdir(dirname(target), { recursive: true }));
    // Windows reports an occupied directory as EPERM, too. Handle that
    // conflict here instead of retrying it as a transient file lock.
    yield* reading(() => rename(made, target)).pipe(
      Effect.catch(({ cause }) => {
        if (
          !["EEXIST", "ENOTEMPTY", "ENOTDIR", "EPERM"].includes(
            (cause as NodeJS.ErrnoException).code ?? "",
          )
        )
          return Effect.die(cause);
        return Effect.gen(function* () {
          if (yield* matches()) return;
          yield* replace(target, aside).pipe(
            Effect.catchIf(
              ({ cause }) => missingFile(cause),
              () => Effect.void,
            ),
            Effect.catch(({ cause }) => Effect.die(cause)),
          );
          yield* replace(made, target)
            .pipe(Effect.catch(({ cause }) => Effect.die(cause)))
            .pipe(
              Effect.catchCause((failed) =>
                Effect.gen(function* () {
                  if (!(yield* matches())) {
                    yield* replace(aside, target).pipe(
                      Effect.catch(({ cause }) => Effect.die(cause)),
                    );
                    return yield* Effect.failCause(failed);
                  }
                }),
              ),
            );
        });
      }),
    );
  }).pipe(
    Effect.ensuring(
      Effect.gen(function* () {
        yield* removeTree(made).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
        yield* removeTree(aside).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
      }),
    ),
  );
}, Effect.uninterruptible);
