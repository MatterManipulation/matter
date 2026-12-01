import { existsSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { isCodedFailure, matterFailure, matterFailureOf } from "../coded-error.ts";
import { problemText } from "../errors.ts";
import { removeTree } from "../files.ts";
import { isKitLinked } from "../host-packages.ts";
import { parseJson } from "./build-json.ts";
import { CONTRACT_OWNER } from "./contract-identity.ts";
import { errorOf, optional, probe, reading, recover } from "./effects.ts";
import { isGenerated } from "./generated.ts";
import { KIT_PACKAGES, ownsKitPackage } from "./kit-packages.ts";
import { linkPackage, packageLinkSource } from "./package-link.ts";
import { snapshotOf } from "./snapshot-path.ts";
import { QUARK_FILE } from "./source-manifest.ts";

class KitDependency extends matterFailure<KitDependency>()("KIT_DEPENDENCY", {
  fields: { forbidden: Schema.Array(Schema.String) },
  message: "The quark lists packages Matter supplies itself.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ forbidden }) =>
    `Remove Matter's own packages and Effect from package.json and reinstall npm packages; matter-quark links them from the installed kit.\npackage.json declares ${forbidden.join(", ")}`,
}) {}
class LockfileRequired extends matterFailure<LockfileRequired>()("LOCKFILE_REQUIRED", {
  message: "The quark hasn't saved which package versions it uses.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: `Install npm dependencies before running matter-quark. If editor links already exist, remove generated node_modules first.\npackage.json has dependencies but no package-lock.json`,
}) {}
class LockfileExternalLink extends matterFailure<LockfileExternalLink>()("LOCKFILE_EXTERNAL_LINK", {
  fields: { dependency: Schema.String },
  message: "The quark's package list links to Matter's own files.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ dependency }) =>
    `Remove generated node_modules and regenerate package-lock.json with npm, then retry. Ordinary local dependencies may live beside the quark.\npackage-lock.json links ${dependency} into a Matter snapshot`,
}) {}
/** The kit's packages can't be read where this command's kit is. */
class KitUnreadable extends matterFailure<KitUnreadable>()("KIT_UNAVAILABLE", {
  fields: { reason: Schema.String },
  unsent: ["reason"],
  message: "Matter's tools for building quarks aren't available.",
  guidance: "Ask your agent to link the quark again, then try again.",
  agentGuidance: ({ reason }) =>
    `Start Matter on a home whose kit is prepared (one Matter has started on), link the repository to it with "<home>/bin/matter-quark" link, and retry using that "<home>/bin/matter-quark".\nMatter's kit is unavailable: ${reason}`,
}) {}
class KitLinkFailed extends matterFailure<KitLinkFailed>()("KIT_LINK_FAILED", {
  fields: { folder: Schema.String, reason: Schema.String },
  unsent: ["reason"],
  message: "Matter couldn't connect the quark to its building tools.",
  guidance: "Ask your agent to fix the quark, then try again.",
  agentGuidance: ({ folder, reason }) =>
    `Fix the reported file or its permissions, then retry matter-quark link in that folder.\nMatter could not refresh its kit links in ${folder}: ${reason}`,
}) {}
/** The command was run from somewhere that has no kit beside it. */
class CommandHasNoKit extends matterFailure<CommandHasNoKit>()("KIT_UNAVAILABLE", {
  message: "This command needs an installed Matter.",
  guidance: "Ask your agent to check which Matter it is using.",
  agentGuidance: `Start Matter on a home whose kit is prepared (one Matter has started on), link the repository to it with "<home>/bin/matter-quark" link, and use that "<home>/bin/matter-quark".\nThis command has no Matter kit`,
}) {}

/** A provider's contract that Matter didn't link here, which says whose it is:
 * one npm installed from what package.json names (a package file it unpacked,
 * or a folder it links, which its lockfile records as a link: `npmLinked`), or
 * one Matter's installer placed. Linking leaves it as it is. */
const placedContract = Effect.fn("placedContract")(function* (target: string, npmLinked: boolean) {
  if (yield* packageLinkSource(target)) return false;
  const entry = yield* probe(() => lstat(target), undefined);
  if (!entry || !(entry.isSymbolicLink() ? npmLinked : entry.isDirectory())) return false;
  const manifest = yield* probe(
    () => readFile(join(target, "package.json"), "utf8"),
    undefined,
  ).pipe(
    Effect.map((text) =>
      text === undefined ? undefined : (parseJson(text) as Record<string, unknown>),
    ),
  );
  return typeof manifest?.[CONTRACT_OWNER] === "string";
});

/** Ignored editor links also give Node, TypeScript and bundlers one kit.
 * Ordinary dependencies retain their versions; Matter packages are kit-owned.
 * A provider's contract comes from package.json when it names one, else from
 * the running Matter's `contracts`. */
export const linkKit = Effect.fn("linkKit")(function* (
  folder: string,
  packages: string,
  contracts: readonly { name: string; directory: string }[] = [],
) {
  return yield* Effect.gen(function* () {
    const manifest = parseJson(
      (yield* optional(() => readFile(join(folder, "package.json"), "utf8"))) ?? "{}",
    );
    const declared = Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    });
    const forbidden = declared.filter(
      (name) => (name.startsWith("@matter/") && ownsKitPackage(name)) || isKitLinked(name),
    );
    if (forbidden.length) return yield* new KitDependency({ forbidden });
    const lockText = yield* optional(() => readFile(join(folder, "package-lock.json"), "utf8"));

    const lock = lockText === undefined ? undefined : parseJson(lockText);
    if (declared.length && !lock) return yield* new LockfileRequired();
    for (const [name, entry] of Object.entries(lock?.packages ?? {})) {
      if (
        !entry ||
        typeof entry !== "object" ||
        !("link" in entry) ||
        entry.link !== true ||
        !("resolved" in entry) ||
        typeof entry.resolved !== "string"
      )
        continue;
      if (yield* snapshotOf(resolve(folder, entry.resolved)))
        return yield* new LockfileExternalLink({ dependency: name });
    }
    const providers = yield* reading(() => readdir(join(packages, "@matter"))).pipe(
      Effect.map((names) => names.map((name) => `@matter/${name}`)),
      Effect.mapError(({ cause }) => new KitUnreadable({ reason: problemText(cause) })),
    );
    for (const contract of contracts)
      if (!ownsKitPackage(contract.name)) providers.push(contract.name);
    const local = join(folder, "node_modules/@matter");
    for (const name of (yield* optional(() => readdir(local))) ?? []) {
      if (
        !providers.includes(`@matter/${name}`) &&
        !(yield* placedContract(
          join(local, name),
          lock?.packages?.[`node_modules/@matter/${name}`]?.link === true,
        ))
      )
        yield* removeTree(join(local, name)).pipe(Effect.catch(({ cause }) => Effect.die(cause)));
    }
    for (const name of new Set([...KIT_PACKAGES.map((entry) => entry.name), ...providers])) {
      const target = join(folder, "node_modules", name);
      const current = yield* optional(() => lstat(target));
      const linked = yield* packageLinkSource(target);
      const destination = current?.isSymbolicLink()
        ? yield* optional(() => realpath(target))
        : undefined;
      const record = lock?.packages?.[`node_modules/${name}`];
      const generated =
        current?.isSymbolicLink() &&
        record?.link !== true &&
        (destination === undefined || (yield* snapshotOf(destination)) || !record);
      if (
        current &&
        !linked &&
        !generated &&
        !ownsKitPackage(name) &&
        (!providers.includes(name) || (yield* placedContract(target, record?.link === true)))
      )
        continue;
      const contract = contracts.find(
        (contract) => contract.name === name && !ownsKitPackage(name),
      );
      const source = yield* Effect.promise(() =>
        realpath(contract?.directory ?? join(packages, name)),
      );
      yield* linkPackage(
        join(folder, "node_modules"),
        name,
        source,
        contract ? { copy: true } : undefined,
      );
    }
  }).pipe(
    recover((cause) => {
      const error = errorOf(cause);
      return Effect.fail(
        isCodedFailure(error) ? error : new KitLinkFailed({ folder, reason: problemText(error) }),
      );
    }),
  );
});

/** How deep under a folder a quark is looked for: a repository's quarks, and
 * a quark's own test fixtures under them (`code/test/fixtures/probe`). */
const QUARKS_WITHIN = 6;

/** Links `folder` and every quark under it, each folder with a quark.json:
 * a repository's quarks, and the fixture quarks a quark's tests run. A
 * quark's own links win over its repository's, so each is linked again, or
 * its tests would import their contracts from the kit it was last linked
 * to. Folders tools make are passed over (`isGenerated`). */
export const linkRepository = Effect.fn("linkRepository")(function* (
  folder: string,
  packages: string,
  contracts: readonly { name: string; directory: string }[] = [],
) {
  yield* linkKit(folder, packages, contracts);
  const nested = Effect.fn("nested")(function* (
    directory: string,
    depth: number,
  ): Effect.fn.Return<void, import("../coded-error.ts").CodedFailure> {
    if (depth > QUARKS_WITHIN) return;
    for (const entry of yield* Effect.promise(() => readdir(directory, { withFileTypes: true }))) {
      if (!entry.isDirectory() || isGenerated(entry.name)) continue;
      const child = join(directory, entry.name);
      if (existsSync(join(child, QUARK_FILE)))
        yield* linkKit(child, packages, contracts).pipe(
          Effect.catch((error) => {
            const name = relative(folder, child);
            // A nested quark's own failure, raised again under its folder's name.
            return Effect.fail(
              matterFailureOf({
                code: error.code,
                message: `${name}: ${error.message}`,
                ...(error.guidance === undefined ? {} : { guidance: error.guidance }),
                ...(error.agentGuidance === undefined
                  ? {}
                  : { agentGuidance: error.agentGuidance }),
                detail: { ...error.detail, folder: name },
              }),
            );
          }),
        );
      yield* nested(child, depth + 1);
    }
  });
  yield* nested(folder, 1);
});

/** The command's own kit, independent of cwd or PATH. */
export function commandPackages(entry: string) {
  const paths = createRequire(entry).resolve.paths("@matter/sdk") ?? [];
  const packages = paths.find((path) => existsSync(join(path, "@matter/sdk/package.json")));
  if (!packages) throw new CommandHasNoKit();
  return packages;
}
