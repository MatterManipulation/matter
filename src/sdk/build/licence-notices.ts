// Collects the third-party npm packages whose code reached a build's output
// files (from esbuild metafiles and Vite chunk modules), checks their declared
// licences against Matter's allow list, and formats a deterministic plain-text
// notices file carrying every licence and notice file each package ships.
import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { jsonText, parseJson } from "./build-json.ts";
import { optional } from "./effects.ts";

/** Permissive SPDX licence identifiers Matter allows in bundled packages, in
 * preference order when an SPDX `OR` expression offers more than one. */
export const ALLOWED_LICENCES = [
  "MIT",
  "ISC",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "Apache-2.0",
  "0BSD",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "Unlicense",
  "Python-2.0",
] as const;

const ALLOWED_ORDER = new Map<string, number>(
  ALLOWED_LICENCES.map((licence, index) => [licence, index]),
);
/** SPDX identifiers match without regard to letter case (SPDX specification,
 * Annex D), so `mit` is MIT. `UNLICENSED` (npm's word for "no licence
 * granted") stays apart from `Unlicense`: they differ by more than case. */
const ALLOWED_BY_CASE = new Map<string, string>(
  ALLOWED_LICENCES.map((licence) => [licence.toUpperCase(), licence]),
);

/** One pinned exception for Matter's own build, matched by exact name and
 * version: a version bump fails the build again, and an unused entry fails too. */
export interface LicenceException {
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  readonly source?: string;
  readonly reason: string;
}

export type LicenceResolution =
  | { readonly kind: "allowed"; readonly chosen: string }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly raw: unknown }
  | { readonly kind: "disallowed"; readonly declared: string };

/** One licence or notice file a package ships, or a text supplied for one that ships none. */
interface LicenceText {
  readonly file: string;
  readonly text: string;
  /** Taken from Matter's folder of supplied texts, the package shipping no licence of its own. */
  readonly supplied?: true;
}

interface NoticePackage {
  readonly name: string;
  readonly version: string;
  /** The licence Matter takes the package under; absent when none in the allow list applies. */
  readonly licence: string | undefined;
  readonly declaredLicence: string | undefined;
  readonly source: string | undefined;
  readonly texts: readonly LicenceText[];
}

export interface LicenceNoticesResult {
  readonly packages: readonly NoticePackage[];
  readonly problems: readonly string[];
  readonly text: string | undefined;
}

/** One file a build wrote, with the source files whose code is in it. */
export interface ShippedFile {
  readonly file: string;
  readonly inputs: readonly string[];
}

const compareCodeUnits = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Virtual bundler module keys (esbuild namespaces, `<stdin>`, Rollup/Vite `\0`)
 * that are not files on disk. Preserves Windows drive letters (`C:\...`). */
const isVirtualInput = (input: string) =>
  !input ||
  input.startsWith("\0") ||
  input.startsWith("<") ||
  /^[A-Za-z][A-Za-z0-9+.-]+:/.test(input);

/** Every real file an esbuild build read, resolved from `directory`: what a
 * watch follows, whether or not any of it reached an output. */
export function metafileInputs(
  metafile: { readonly inputs: Readonly<Record<string, unknown>> } | undefined,
  directory = process.cwd(),
): string[] {
  if (!metafile) return [];
  return Object.keys(metafile.inputs)
    .filter((input) => !isVirtualInput(input))
    .map((input) => resolve(directory, input));
}

type EsbuildMetafile = {
  readonly inputs: Readonly<
    Record<
      string,
      {
        readonly imports: readonly {
          readonly path: string;
          readonly kind: string;
          readonly external?: boolean;
        }[];
      }
    >
  >;
  readonly outputs: Readonly<
    Record<
      string,
      { readonly inputs: Readonly<Record<string, { readonly bytesInOutput: number }>> }
    >
  >;
};

/** Each output file of an esbuild build with the real files that put bytes in
 * it, resolved from `directory`: an import tree-shaking dropped reaches none. A
 * stylesheet's `@import`s are inputs of the output themselves; what its
 * `url(...)`s name (its `url-token` imports) is taken in too, as a file of its
 * own (an output already listing it) or inlined into the stylesheet, which
 * esbuild then counts as the stylesheet's bytes. */
export function esbuildShipped(
  metafile: EsbuildMetafile | undefined,
  directory = process.cwd(),
): ShippedFile[] {
  if (!metafile) return [];
  return Object.entries(metafile.outputs).map(([file, output]) => {
    const reached = Object.entries(output.inputs)
      .filter(([input, { bytesInOutput }]) => bytesInOutput > 0 && !isVirtualInput(input))
      .map(([input]) => input);
    const named = reached.flatMap((input) =>
      (metafile.inputs[input]?.imports ?? [])
        .filter(
          ({ kind, external, path }) => kind === "url-token" && !external && !isVirtualInput(path),
        )
        .map(({ path }) => path),
    );
    return {
      file: resolve(directory, file),
      inputs: [...new Set([...reached, ...named])].map((input) => resolve(directory, input)),
    };
  });
}

const STYLE_MODULE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/;

type ViteOutput = {
  readonly type: string;
  readonly fileName: string;
  readonly isEntry?: boolean;
  readonly modules?: Readonly<Record<string, { readonly renderedLength: number }>>;
  readonly viteMetadata?: { readonly importedCss: ReadonlySet<string> };
  readonly originalFileNames?: readonly string[];
};

/** What a Vite build took in beyond its chunks' modules, from Vite's own
 * hooks, as its chunks' module records hold neither: each stylesheet's
 * `@import`s, inlined by Vite's CSS pipeline, by the PostCSS `dependency`
 * messages of each stylesheet it processes (`postcssPlugin`, for `css.postcss.plugins`),
 * and each asset a stylesheet or module names that Vite inlined as a data URL
 * rather than emitting, by the file Vite asks `build.assetsInlineLimit` about
 * (which keeps Vite's own limit). `shipped` then gives each file Vite wrote
 * into `outDir` with the files whose content is in it:
 * - a chunk, its modules with a rendered length above zero;
 * - a stylesheet a chunk imports, the chunk's style modules (whose rendered
 *   length is zero, as their text goes there) and what they `@import`;
 * - another file Vite emitted, the files it came from, named from `root`;
 * - the build's entry chunks, too, every inlined asset: Vite doesn't say
 *   which file it inlined one into, and the entries load them all. */
export function viteRecord() {
  const imported = new Map<string, readonly string[]>();
  const inlined = new Set<string>();
  const real = (id: string) => {
    const clean = id.split(/[?#]/, 1)[0] ?? "";
    return isVirtualInput(clean) ? undefined : clean;
  };
  return {
    postcssPlugin: {
      postcssPlugin: "licence-notices-imports",
      OnceExit(
        _root: unknown,
        {
          result,
        }: {
          readonly result: {
            readonly opts: { readonly from?: string };
            readonly messages: readonly { readonly type: string; readonly file?: unknown }[];
          };
        },
      ) {
        const from = real(result.opts.from ?? "");
        if (!from) return;
        imported.set(
          from,
          result.messages.flatMap((message) =>
            message.type === "dependency" && typeof message.file === "string" ? [message.file] : [],
          ),
        );
      },
    },
    assetsInlineLimit: (file: string): boolean | undefined => {
      inlined.add(file);
      return undefined;
    },
    shipped(outputs: readonly ViteOutput[], outDir: string, root: string): ShippedFile[] {
      return outputs.flatMap((output) => {
        const file = join(outDir, output.fileName);
        if (output.type !== "chunk")
          return [
            {
              file,
              inputs: (output.originalFileNames ?? []).flatMap((name) => {
                const source = real(name);
                return source ? [resolve(root, source)] : [];
              }),
            },
          ];
        const modules = Object.entries(output.modules ?? {});
        const styles = modules.flatMap(([id]) => {
          const source = real(id);
          return source && STYLE_MODULE.test(source)
            ? [source, ...(imported.get(source) ?? [])]
            : [];
        });
        return [
          {
            file,
            inputs: [
              ...modules.flatMap(([id, { renderedLength }]) => {
                const source = renderedLength > 0 ? real(id) : undefined;
                return source ? [source] : [];
              }),
              ...(output.isEntry ? inlined : []),
            ],
          },
          ...[...(output.viteMetadata?.importedCss ?? [])].map((name) => ({
            file: join(outDir, name),
            inputs: styles,
          })),
        ];
      });
    },
  };
}

/** The input files of `shipped`, every output's together. */
export const shippedInputs = (shipped: readonly ShippedFile[]) =>
  shipped.flatMap((file) => file.inputs);

type SpdxNode =
  | { readonly kind: "id"; readonly value: string }
  | { readonly kind: "or"; readonly left: SpdxNode; readonly right: SpdxNode }
  | { readonly kind: "and"; readonly left: SpdxNode; readonly right: SpdxNode };

/** An SPDX identifier's shape: letters, digits, `.` and `-`, starting and
 * ending with a letter or digit, and an optional trailing `+`. */
const SPDX_ID = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\+?$/;
const SPDX_KEYWORDS = new Set(["OR", "AND", "WITH"]);

/** Parses an SPDX expression made of licence identifiers, `OR`, `AND`, and
 * parentheses (`AND` binds tighter than `OR`; operators are upper case, as
 * the specification says). Returns `undefined` for anything outside that
 * grammar (such as `WITH`, an operand not shaped like an identifier, or
 * unbalanced parens), so one such operand makes the whole expression unreadable. */
function parseSpdx(expression: string): SpdxNode | undefined {
  const tokens = expression.match(/\(|\)|[^\s()]+/g);
  if (!tokens?.length) return undefined;
  let position = 0;

  const parseOr = (): SpdxNode | undefined => {
    let node = parseAnd();
    if (!node) return undefined;
    while (tokens[position] === "OR") {
      position++;
      const right = parseAnd();
      if (!right) return undefined;
      node = { kind: "or", left: node, right };
    }
    return node;
  };

  const parseAnd = (): SpdxNode | undefined => {
    let node = parsePrimary();
    if (!node) return undefined;
    while (tokens[position] === "AND") {
      position++;
      const right = parsePrimary();
      if (!right) return undefined;
      node = { kind: "and", left: node, right };
    }
    return node;
  };

  const parsePrimary = (): SpdxNode | undefined => {
    const token = tokens[position];
    if (!token) return undefined;
    if (token === "(") {
      position++;
      const inner = parseOr();
      if (!inner || tokens[position] !== ")") return undefined;
      position++;
      return inner;
    }
    if (token === ")" || SPDX_KEYWORDS.has(token) || !SPDX_ID.test(token)) return undefined;
    position++;
    return { kind: "id", value: token };
  };

  const parsed = parseOr();
  return parsed && position === tokens.length ? parsed : undefined;
}

const rank = (licence: string) => ALLOWED_ORDER.get(licence) ?? Number.MAX_SAFE_INTEGER;

/** Prefers the choice whose licences sit earliest in `ALLOWED_LICENCES`. */
function compareChoices(a: readonly string[], b: readonly string[]): number {
  const limit = Math.min(a.length, b.length);
  for (let i = 0; i < limit; i++) {
    const difference = rank(a[i] ?? "") - rank(b[i] ?? "");
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}

/** Evaluates a parsed SPDX AST against `ALLOWED_LICENCES`. Returns the chosen
 * allowed licence identifiers in allow-list order, or `undefined` when disallowed.
 * An `OR` passes on one allowed branch even when the other is an unknown but
 * well-formed identifier or one Matter refuses (`MIT OR Typo-1.0`, `MIT OR
 * UNLICENSED`): the taker of an `OR` may choose any branch it can read, and
 * the notices file says which was taken. */
function evaluateSpdx(node: SpdxNode): readonly string[] | undefined {
  if (node.kind === "id") {
    const allowed = ALLOWED_BY_CASE.get(node.value.toUpperCase());
    return allowed ? [allowed] : undefined;
  }
  const left = evaluateSpdx(node.left);
  const right = evaluateSpdx(node.right);
  if (node.kind === "and") {
    if (!left || !right) return undefined;
    return [...new Set([...left, ...right])].sort((a, b) => rank(a) - rank(b));
  }
  if (!left) return right;
  if (!right) return left;
  return compareChoices(left, right) <= 0 ? left : right;
}

/** Resolves a package's declared `license` value against `ALLOWED_LICENCES`. */
export function resolveLicence(declared: unknown): LicenceResolution {
  if (declared === undefined) return { kind: "missing" };
  if (typeof declared !== "string") return { kind: "unreadable", raw: declared };
  const trimmed = declared.trim();
  if (!trimmed) return { kind: "missing" };
  const ast = parseSpdx(trimmed);
  if (!ast) return { kind: "unreadable", raw: declared };
  const chosen = evaluateSpdx(ast);
  if (!chosen) return { kind: "disallowed", declared: trimmed };
  return { kind: "allowed", chosen: chosen.join(" AND ") };
}

/** A licence or notice file at a package's root, in any case and with any
 * extension but a program's (cytoscape ships a `license-update.mjs`). */
const LICENCE_FILE = /^(?:licen[cs]e|copying|notice|unlicense)/i;
const NOTICE_FILE = /^notice/i;
const PROGRAM_FILE = /\.(?:[cm]?[jt]sx?|json|map)$/i;

const normalizeText = (text: string) => text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").trim();

/** The name a supplied licence text has in Matter's folder of them: the
 * package's exact name (a scope's `/` as `+`) and version. */
export const suppliedFile = (name: string, version: string) =>
  `${name.replace("/", "+")}@${version}.txt`;

interface Manifest {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly license?: unknown;
}

type Owner =
  | { readonly kind: "built" }
  | { readonly kind: "none" }
  | {
      readonly kind: "package";
      readonly name: string;
      readonly version: string;
      /** Its folder, and an enclosing one whose manifest says the same name and version. */
      readonly directories: readonly string[];
      /** Its manifest's `license`, or the enclosing same package's when it has none. */
      readonly declared: unknown;
    };

/** The package a bundled file belongs to: its nearest ancestor folder whose
 * `package.json` has both a `name` and a `version`, as a published package's
 * does (one without either, such as a `dist/package.json` that only sets
 * `type` or names a sub-entry, is passed over). Where the files sit
 * (`node_modules`, pnpm's store, a `file:` link, a workspace) doesn't matter.
 * The package being built (`built`, its root folders) and anything named
 * `@matter/*` are not third parties. A named package inside the quark's own
 * folder (a workspace package, a vendored `file:` dependency) is listed: the
 * build can't tell first-party from vendored code by where it sits, and a
 * notice too many is harmless where one too few is not. Each folder is looked up once. */
const packageOwners = (built: ReadonlySet<string>) => {
  const owners = new Map<string, Owner>();
  const real = new Map<string, string>();
  const ownerOf = Effect.fn("packageOwner")(function* (directory: string): Effect.fn.Return<Owner> {
    const known = owners.get(directory);
    if (known) return known;
    let owner: Owner;
    if (built.has(directory)) owner = { kind: "built" };
    else {
      const raw = yield* optional(
        () => readFile(join(directory, "package.json"), "utf8"),
        ["ENOENT", "ENOTDIR"],
      );
      const manifest = raw === undefined ? undefined : (parseJson(raw) as Manifest);
      const parent = dirname(directory);
      const above = () =>
        parent === directory ? Effect.succeed<Owner>({ kind: "none" }) : ownerOf(parent);
      const name = typeof manifest?.name === "string" ? manifest.name : "";
      const version = typeof manifest?.version === "string" ? manifest.version : "";
      if (name.startsWith("@matter/")) owner = { kind: "built" };
      else if (manifest && name && version) {
        const enclosing = yield* above();
        const same =
          enclosing.kind === "package" && enclosing.name === name && enclosing.version === version;
        owner = {
          kind: "package",
          name,
          version,
          directories: same ? [directory, ...enclosing.directories] : [directory],
          declared: manifest.license ?? (same ? enclosing.declared : undefined),
        };
      } else owner = yield* above();
    }
    owners.set(directory, owner);
    return owner;
  });
  /** A folder's real path, as the built roots are. A folder a build has
   * since removed (a scratch entry's) is its nearest existing ancestor's real
   * path with the rest of its path, so a link above it still resolves. */
  const realFolder = Effect.fn("realFolder")(function* (folder: string): Effect.fn.Return<string> {
    const known = real.get(folder);
    if (known !== undefined) return known;
    const found = yield* optional(() => realpath(folder));
    const parent = dirname(folder);
    const at =
      found ?? (parent === folder ? folder : join(yield* realFolder(parent), basename(folder)));
    real.set(folder, at);
    return at;
  });
  return Effect.fn("fileOwner")(function* (file: string) {
    return yield* ownerOf(yield* realFolder(dirname(file)));
  });
};

/** Every licence and notice file at a package's root, sorted by name. */
const shippedTexts = Effect.fn("shippedLicenceTexts")(function* (directory: string) {
  const entries = yield* optional(() => readdir(directory, { withFileTypes: true }));
  const names = (entries ?? [])
    .filter(
      (entry) => entry.isFile() && LICENCE_FILE.test(entry.name) && !PROGRAM_FILE.test(entry.name),
    )
    .map((entry) => entry.name)
    .sort(compareCodeUnits);
  const texts: LicenceText[] = [];
  for (const file of names) {
    const text = normalizeText(
      yield* Effect.promise(() => readFile(join(directory, file), "utf8")),
    );
    if (text) texts.push({ file, text });
  }
  return texts;
});

const suppliedText = Effect.fn("suppliedLicenceText")(function* (
  folder: string | undefined,
  name: string,
  version: string,
) {
  if (!folder) return undefined;
  const file = suppliedFile(name, version);
  const text = yield* optional(() => readFile(join(folder, file), "utf8"));
  const normalized = text === undefined ? "" : normalizeText(text);
  return normalized ? { file, text: normalized, supplied: true as const } : undefined;
});

const SEPARATOR = "=".repeat(80);
const RULE = "-".repeat(80);
const NO_LICENCE_TEXT = "No licence text was found in the package or supplied for it.";

/** Formats a deterministic plain-text notices document from resolved packages. */
function formatLicenceNotices(packages: readonly NoticePackage[]): string | undefined {
  if (packages.length === 0) return undefined;
  const sorted = [...packages].sort(
    (a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.version, b.version),
  );
  const blocks: string[] = ["Third-party notices for bundled packages"];
  for (const pkg of sorted) {
    const header = [
      SEPARATOR,
      `${pkg.name} ${pkg.version}`,
      `Declared licence: ${pkg.declaredLicence ?? "none"}`,
      `Taken under: ${pkg.licence ?? "no licence in the allow list"}`,
      ...(pkg.source ? [`Source: ${pkg.source}`] : []),
      RULE,
    ];
    const body =
      pkg.texts.length === 0
        ? NO_LICENCE_TEXT
        : pkg.texts
            .map(({ file, text, supplied }) =>
              supplied
                ? `--- Supplied licence text (the package ships none): ${file} ---\n${text}`
                : `--- ${file} ---\n${text}`,
            )
            .join("\n\n");
    blocks.push(`${header.join("\n")}\n${body}`);
  }
  return `${blocks.join("\n\n")}\n`;
}

/**
 * Collects the third-party npm packages that `inputPaths` (the files whose
 * code reached a build's outputs) belong to, validates their licences against
 * `ALLOWED_LICENCES` and any pinned `exceptions`, and builds the deterministic
 * notices text. `built` names the root folders of what is being built, which
 * are no third party. A package that ships no licence text takes the one in
 * `supplied` (a folder of `suppliedFile` names), if there is one there.
 */
export const collectLicenceNotices = Effect.fn("collectLicenceNotices")(function* (
  inputPaths: readonly string[],
  options: {
    readonly built: readonly string[];
    readonly exceptions?: readonly LicenceException[];
    readonly supplied?: string;
  },
): Effect.fn.Return<LicenceNoticesResult> {
  const built = new Set<string>();
  for (const root of options.built) built.add(yield* Effect.promise(() => realpath(root)));
  const ownerOf = packageOwners(built);

  // Two folders saying one name and version are one package, with the files of both.
  const byPackage = new Map<
    string,
    { name: string; version: string; declared: unknown; directories: Set<string> }
  >();
  for (const input of [...new Set(inputPaths)].sort(compareCodeUnits)) {
    const owner = yield* ownerOf(input);
    if (owner.kind !== "package") continue;
    const { name, version } = owner;
    const key = `${name}\0${version}`;
    const known = byPackage.get(key);
    if (!known)
      byPackage.set(key, {
        name,
        version,
        declared: owner.declared,
        directories: new Set(owner.directories),
      });
    else {
      for (const directory of owner.directories) known.directories.add(directory);
      known.declared ??= owner.declared;
    }
  }

  const exceptions = options.exceptions ?? [];
  const exceptionMap = new Map<string, LicenceException>();
  for (const entry of exceptions) exceptionMap.set(`${entry.name}\0${entry.version}`, entry);
  const usedExceptions = new Set<string>();

  const problems: string[] = [];
  const packages: NoticePackage[] = [];
  const sortedEntries = [...byPackage.values()].sort(
    (a, b) => compareCodeUnits(a.name, b.name) || compareCodeUnits(a.version, b.version),
  );

  for (const entry of sortedEntries) {
    const key = `${entry.name}\0${entry.version}`;
    const id = `${entry.name}@${entry.version}`;
    const exception = exceptionMap.get(key);
    const declaredString =
      typeof entry.declared === "string" && entry.declared.trim().length > 0
        ? entry.declared.trim()
        : undefined;

    let licence: string | undefined;
    let source: string | undefined;
    if (exception) {
      usedExceptions.add(key);
      licence = exception.licence;
      source = exception.source;
    } else {
      const resolved = resolveLicence(entry.declared);
      if (resolved.kind === "allowed") licence = resolved.chosen;
      else if (resolved.kind === "missing") problems.push(`${id} declares no licence`);
      else if (resolved.kind === "unreadable")
        problems.push(`${id} has an unreadable licence expression: ${jsonText(resolved.raw)}`);
      else
        problems.push(
          `${id} declares licence ${resolved.declared}, which is not in the allow list`,
        );
    }

    const own: LicenceText[] = [];
    for (const directory of [...entry.directories].sort(compareCodeUnits))
      for (const text of yield* shippedTexts(directory))
        if (!own.some((seen) => seen.file === text.file && seen.text === text.text)) own.push(text);
    own.sort((a, b) => compareCodeUnits(a.file, b.file) || compareCodeUnits(a.text, b.text));
    // A notice alone is no licence: such a package takes a supplied licence text too.
    const licensed = own.some(({ file }) => !NOTICE_FILE.test(file));
    const supplied = licensed
      ? undefined
      : yield* suppliedText(options.supplied, entry.name, entry.version);
    if (!licensed && !supplied)
      problems.push(`${id} ships no licence text, and none is supplied for it`);

    packages.push({
      name: entry.name,
      version: entry.version,
      licence,
      declaredLicence: declaredString,
      source,
      texts: supplied ? [supplied, ...own] : own,
    });
  }

  for (const entry of exceptions) {
    const key = `${entry.name}\0${entry.version}`;
    if (!usedExceptions.has(key))
      problems.push(
        `Unused licence exception: ${entry.name}@${entry.version} is not in this build; remove it`,
      );
  }

  return { packages, problems, text: formatLicenceNotices(packages) };
});
