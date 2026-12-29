import { existsSync, realpathSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isHostPackage } from "../sdk/host-packages.ts";
import { hostEffectFile, sharedEffect } from "./host-effect.ts";

/**
 * Where a quark's process loads what its bundle leaves out, which the bundle
 * requires. A host package is always the process's own copy
 * (`HOST_PACKAGES`). A module Node has built in is Node's. A package the quark's
 * package carries is the quark's own, resolved from that copy alone with
 * the caller's import or require conditions: Node would go on up the folders for what the copy lacks, to a stray
 * one such as in the person's home. Any other resolves from `alsoFrom` when
 * Matter names one, then Matter's own installation: a checkout's has the kit's
 * packages, an app's only the few Matter itself runs on.
 * Paths, URLs and package imports stay relative to the calling module.
 */
export function externals(packageDirectory: string, alsoFrom: string | undefined) {
  const own = createRequire(join(packageDirectory, "package.json"));
  const also = alsoFrom ? createRequire(join(alsoFrom, "package.json")) : undefined;
  return (
    specifier: string,
    importing?: (specifier: string, directory: string) => string,
  ): string | undefined => {
    if (isHostPackage(specifier)) {
      // Built beside this process (`host-effect.ts`); run from source, as
      // Matter's own tests run the host in theirs, its packages' copy.
      const module = sharedEffect(specifier);
      const beside = module && new URL(`./${hostEffectFile(module)}`, import.meta.url);
      if (beside && existsSync(beside)) return fileURLToPath(beside);
      if (
        specifier.startsWith("effect/") &&
        !module &&
        existsSync(new URL("./effect", import.meta.url))
      )
        throw new Error(`${specifier} isn't one of the Effect modules a quark shares with Matter`);
      return fileURLToPath(import.meta.resolve(specifier));
    }
    // `events` or `buffer` may be installed too, for `events/` to name.
    if (
      isBuiltin(specifier) ||
      specifier.startsWith(".") ||
      specifier.startsWith("#") ||
      isAbsolute(specifier) ||
      URL.canParse(specifier)
    )
      return undefined;
    const name = specifier
      .split("/")
      .slice(0, specifier.startsWith("@") ? 2 : 1)
      .join("/");
    const carried = join(packageDirectory, "node_modules", name);
    if (existsSync(carried)) {
      const found = importing ? importing(specifier, packageDirectory) : own.resolve(specifier);
      const inside = relative(realpathSync(carried), found);
      if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
        throw new Error(`The quark's own ${name} has no ${specifier}`);
      return found;
    }
    if (also && alsoFrom) {
      try {
        return importing ? importing(specifier, alsoFrom) : also.resolve(specifier);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          code !== "MODULE_NOT_FOUND" &&
          code !== "ERR_MODULE_NOT_FOUND" &&
          code !== "ERR_PACKAGE_PATH_NOT_EXPORTED"
        )
          throw error;
      }
    }
    // Matter's ESM packages include import-only subpaths.
    return fileURLToPath(import.meta.resolve(specifier));
  };
}
