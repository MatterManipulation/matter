import { constants } from "node:fs";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, sep } from "node:path";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { brewCasks, brewFormulae, ENGINES, type EngineId, npmPackages } from "./engines.ts";

const npmManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      bin: Schema.Record(Schema.String, Schema.String),
    }),
  ),
);
const brewReceipt = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      source: Schema.Struct({ tap: Schema.String }),
    }),
  ),
);

/** Missing, unreadable or oversized metadata leaves an installation manual.
 * These records hold just one package, never a lockfile or an archive. */
const metadata = Effect.fn("EngineProgram.metadata")(function* (path: string) {
  const file = yield* Effect.promise(() => stat(path).catch(() => undefined));
  if (!file?.isFile() || file.size > 1024 * 1024) return undefined;
  return yield* Effect.promise(() => readFile(path, "utf8").catch(() => undefined));
});

/** Only an executable in the prefix's own bin, with an installed package
 * that owns its real target. A shim, a link from another prefix or an
 * unrecognised package name won't change a different installation. */
export const managedUpdate = Effect.fn("EngineProgram.managedUpdate")(function* (
  engine: EngineId,
  found: string,
  file: string,
  find: (command: string) => string | undefined,
) {
  if (basename(found) !== ENGINES[engine].program.command) return undefined;
  const bin = yield* Effect.promise(() => realpath(dirname(found)).catch(() => undefined));
  if (!bin || basename(bin) !== "bin") return undefined;
  const prefix = dirname(bin);
  const npm = npmPackages[engine];
  const folder = npm && join(prefix, "lib", "node_modules", npm);
  if (npm && folder && file.startsWith(folder + sep)) {
    const path = find("npm");
    if (!path) return undefined;
    const manifest = npmManifest(yield* metadata(join(folder, "package.json")));
    if (Option.isNone(manifest) || manifest.value.name !== npm) return undefined;
    const target = manifest.value.bin[ENGINES[engine].program.command];
    if (!target || join(folder, target) !== file) return undefined;
    const writable = yield* Effect.promise(() =>
      access(dirname(folder), constants.W_OK).then(
        () => true,
        () => false,
      ),
    );
    if (!writable) return undefined;
    // The npm on PATH can belong to a different Node installation. Pin both the
    // default and scoped registry so .npmrc/@scope:registry cannot substitute another artifact.
    const scope = npm.startsWith("@") ? npm.slice(0, npm.indexOf("/")) : undefined;
    return {
      by: "npm" as const,
      path,
      args: [
        "install",
        "--global",
        "--prefix",
        prefix,
        "--registry=https://registry.npmjs.org/",
        ...(scope ? [`--${scope}:registry=https://registry.npmjs.org/`] : []),
        npm,
      ],
    };
  }

  const cask = brewCasks[engine];
  const name = cask ?? brewFormulae[engine];
  if (!name) return undefined;
  const root = join(prefix, cask ? "Caskroom" : "Cellar", name);
  if (!file.startsWith(root + sep)) return undefined;
  const version = file.slice(root.length + 1).split(sep)[0];
  if (!version || !/^\d/.test(version)) return undefined;
  const path = find("brew");
  if (!path) return undefined;
  const brew = yield* Effect.promise(() => realpath(path).catch(() => undefined));
  if (brew !== join(bin, "brew") && brew !== join(prefix, "Homebrew/bin/brew")) return undefined;
  const receipt = brewReceipt(
    yield* metadata(join(root, cask ? ".metadata" : version, "INSTALL_RECEIPT.json")),
  );
  if (
    Option.isNone(receipt) ||
    receipt.value.source.tap !== (cask ? "homebrew/cask" : "homebrew/core")
  )
    return undefined;
  return { by: "brew" as const, path, args: ["upgrade", cask ? "--cask" : "--formula", name] };
});
