import { readFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Metafile } from "esbuild";
import type { QuarkDefinition } from "../backend/quark.ts";
import { matterFailure } from "../coded-error.ts";
import { portable } from "../files.ts";
import { contractOf as declaredContractOf } from "../public-interface.ts";
import { jsonText, parseJson } from "./build-json.ts";
import { CONTRACT_OWNER } from "./contract-identity.ts";
import { optional } from "./effects.ts";

/** A window that takes a value from another quark's contract (`quark`),
 * in the file `from`. */
class WindowImportsContract extends matterFailure<WindowImportsContract>()(
  "WINDOW_IMPORTS_CONTRACT",
  {
    fields: { quark: Schema.String, from: Schema.String },
    message: "The quark's window reads another quark's code directly.",
    agentGuidance: ({ quark, from }) =>
      `A window imports only its own quark's contract, and from another quark's only types (import type): a value, such as a schema, stays in the backend, which reaches ${quark} through quark.uses and gives the window what it shows through the quark's own service.\nThe window imports @matter/${quark}, ${quark}'s contract. ${from} takes a value from it.`,
    guidance: "Ask your agent to fix the quark, then try again.",
  },
) {}
class ContractNotImported extends matterFailure<ContractNotImported>()("CONTRACT_NOT_IMPORTED", {
  fields: { contract: Schema.String, provider: Schema.String },
  message: "The quark's connection comes from the wrong package.",
  agentGuidance: ({ contract, provider }) =>
    `Import it from @matter/${provider}, the provider's public/ carried in the quark's folder or lent by matter-quark link, never a version pasted into the quark's own source.\nThe ${contract} contract it uses doesn't come from ${provider}'s contract package.`,
  guidance: "Ask your agent to fix the quark, then try again.",
}) {}
class ContractOwnerMismatch extends matterFailure<ContractOwnerMismatch>()(
  "CONTRACT_OWNER_MISMATCH",
  {
    fields: { contract: Schema.String, provider: Schema.String, owner: Schema.String },
    message: "The quark's connection names a different owner.",
    agentGuidance: ({ contract, provider, owner }) =>
      `Set publicInterface's provider to ${owner} in that contract package, or import the contract from @matter/${provider}.\nThe ${contract} contract names ${provider} as provider, but its package belongs to ${owner}.`,
    guidance: "Ask your agent to fix the quark, then try again.",
  },
) {}

/** The quark whose contract package holds `file`, as the package's
 * `package.json` names it (`CONTRACT_OWNER`, which Matter writes into each
 * contract it builds or places); undefined for a file in no contract. The
 * nearest package.json is the package's boundary, so a package inside one is
 * its own. */
const contractOf = Effect.fn("contractOf")(function* (file: string) {
  for (let directory = dirname(file); ; directory = dirname(directory)) {
    const text = yield* optional(() => readFile(join(directory, "package.json"), "utf8"));
    if (text !== undefined) {
      const quark: unknown = parseJson(text)[CONTRACT_OWNER];
      return typeof quark === "string" ? quark : undefined;
    }
    if (dirname(directory) === directory) return undefined;
  }
});

/**
 * For a window's bundle, which `matter-quark check` makes too: a window uses
 * its own quark's services alone, so a value it bundles from another quark's
 * contract package is refused, where a token of that contract named like one
 * of its own would otherwise bind to its own service. Read from what the
 * bundle took in (its metafile, whose paths are relative to `cwd`), each
 * file by the package that holds it: however the import was written (the
 * package's name, an alias in package.json's `imports`, a path), it is
 * another quark's contract or it isn't. A type-only import is erased before
 * anything is bundled.
 */
export const windowContractRefusal = Effect.fn("windowContractRefusal")(function* (
  metafile: Metafile,
  cwd: string,
  directory: string,
  quarkId: string,
) {
  // Each folder's package is read once, however many of its files were bundled.
  const folders = new Map<string, string | undefined>();
  const ownerOf = Effect.fn("contractOwner")(function* (key: string) {
    // A module of another namespace (`<namespace>:<path>`) is no file.
    if (/^[\w-]+:/.test(key) && !isAbsolute(key)) return undefined;
    const file = resolve(cwd, key);
    const folder = dirname(file);
    if (folders.has(folder)) return folders.get(folder);
    const owner = yield* contractOf(file);
    folders.set(folder, owner);
    return owner;
  });
  const refused = (quark: string, from: string) =>
    new WindowImportsContract({
      quark,
      from: portable(relative(directory, resolve(cwd, from))),
    });
  for (const [importer, { imports }] of Object.entries(metafile.inputs))
    for (const { path, external } of imports) {
      // An import left out of the bundle is no file of it.
      if (external) continue;
      const quark = yield* ownerOf(path);
      // Named where the quark's own code reaches in, not inside the contract.
      if (quark === undefined || quark === quarkId || quark === (yield* ownerOf(importer)))
        continue;
      return refused(quark, importer);
    }
  return undefined;
});

/** The declaration bundle keeps the imported modules beside the definition,
 * so ownership is checked on the exact version objects in `uses`. */
export const contractEntry = Effect.fn("contractEntry")(function* (
  entry: string,
  inputs: readonly string[],
) {
  const contracts: { file: string; owner: string }[] = [];
  for (const file of inputs) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const owner = yield* contractOf(file);
    if (owner !== undefined) contracts.push({ file, owner });
  }
  if (!contracts.length) return undefined;
  return [
    `export { default } from ${jsonText(entry)};`,

    ...contracts.map(({ file }, i) => `import * as contract${i} from ${jsonText(file)};`),

    `export const contracts = [${contracts.map(({ owner }, i) => `{ owner: ${jsonText(owner)}, exports: contract${i} }`).join(",")}];`,
  ].join("\n");
});

/** Refuses a contract version the quark uses that doesn't come from its
 * provider's contract package (pasted into the quark's own source, or from
 * a package of another quark's), and a contract package that exports a
 * version naming a quark other than its owner: the import says whose a
 * contract is (AGENTS.md, Architecture). */
export function checkUsedContractOwners(
  definition: QuarkDefinition,
  contracts: readonly { owner: string; exports: Record<string, unknown> }[],
): void {
  const owners = new Map<unknown, string>();
  for (const { owner, exports } of contracts)
    for (const value of Object.values(exports).flatMap((value) =>
      typeof value === "object" && value !== null ? [value, ...Object.values(value)] : [value],
    )) {
      // A module's other exports may be anything: null, a number, a function.
      if ((typeof value !== "object" && typeof value !== "function") || value === null) continue;
      const contract = declaredContractOf(value as object);
      if (!contract) continue;
      if (contract.provider !== owner) throw mismatch(contract.name, contract.provider, owner);
      owners.set(value, owner);
    }
  for (const used of definition.uses) {
    const contract = declaredContractOf(used);
    if (!contract) continue;
    const owner = owners.get(used);
    if (owner === undefined)
      throw new ContractNotImported({ contract: contract.name, provider: contract.provider });
  }
}

const mismatch = (contract: string, provider: string, owner: string) =>
  new ContractOwnerMismatch({ contract, provider, owner });
