import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import * as Schema from "effect/Schema";
// TypeScript 7.0's unstable API, pinned exactly in package.json: 7.1 replaces it, so this is rewritten then.
import {
  isCallExpression,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportTypeNode,
  isJsxOpeningElement,
  isJsxSelfClosingElement,
  isLiteralTypeNode,
  isNamedImports,
  isStringLiteral,
  type Node,
  type SourceFile,
  type StringLiteral,
  SyntaxKind,
} from "typescript/unstable/ast";
import { computeLineStarts } from "typescript/unstable/ast/scanner";
import { API, type Diagnostic, DiagnosticCategory } from "typescript/unstable/sync";
import effectDiagnostics from "../../../effect-diagnostics.json" with { type: "json" };
import { matterFailure } from "../coded-error.ts";
import { portable } from "../files.ts";
import { backendFindings, isBackendSource, isTestSource } from "./backend-rules.ts";
import { BUILD_FAILED, KIT_GUIDANCE } from "./build-failure.ts";
import {
  hostTestImportMessage,
  isHostUiImport,
  isResolvedHostUiFile,
  resolveUiPackage,
} from "./host-import-rule.ts";
import { ownsKitPackage } from "./kit-packages.ts";
import { privateSdkImport } from "./public-imports.ts";
import { QUARK_KEYS_FILE, quarkKeys } from "./quark-keys.ts";

/** Providers whose contracts the quark's code imports and this Matter doesn't have. */
class ProvidersNotHere extends matterFailure<ProvidersNotHere>()("PROVIDER_MISSING", {
  fields: { providers: Schema.Array(Schema.String) },
  message: ({ providers }) =>
    `It uses ${providers.join(" and ")}, which ${providers.length > 1 ? "aren't installed here or aren't working" : "isn't installed here or isn't working"}`,
  guidance: "Install or update it in Matter first, then try again.",
}) {}
/** The quark's code doesn't type-check: its report is the compiler's. */
class TypeCheckFailed extends matterFailure<TypeCheckFailed>()(BUILD_FAILED[0], {
  fields: { report: Schema.String },
  message: BUILD_FAILED[1],
  agentGuidance: KIT_GUIDANCE,
}) {}

/** A build's refusal lists this many errors; the rest are counted. */
const SHOWN = 20;

/** The provider whose contract package `specifier` names, `@matter/<id>`
 * (the name a provider's build requires), or none for anything else. */
const providerOf = (specifier: string) => {
  const name = /^@matter\/[^/]+/.exec(specifier)?.[0];
  return name && !ownsKitPackage(name) ? name.slice("@matter/".length) : undefined;
};

/** Whether provider `id`'s contract package is anywhere an import from `file`
 * looks: a path missing inside one that is there is the quark's own type error. */
function contractThere(id: string, file: string): boolean {
  for (let folder = dirname(file); ; folder = dirname(folder)) {
    if (existsSync(join(folder, "node_modules", "@matter", id, "package.json"))) return true;
    if (dirname(folder) === folder) return false;
  }
}

/** The compiler a quark is checked with: TypeScript's own, of the version
 * the kit carries, with Effect's diagnostics (@effect/tsgo), from the
 * package for this machine beside the kit's @effect/tsgo. */
function effectCompiler(): string {
  const tsgo = createRequire(import.meta.url).resolve("@effect/tsgo/package.json");
  const platform = createRequire(tsgo).resolve(
    `@effect/tsgo-${process.platform}-${process.arch}/package.json`,
  );
  return join(dirname(platform), "lib", process.platform === "win32" ? "tsc.exe" : "tsc");
}

/** Effect's diagnostics a quark's check refuses, the kit's own set, which a
 * quark's tsconfig.json can't change: what makes an effect silently not run,
 * fail untyped or escape its runtime, and a second copy of Effect, with the
 * untyped-failure rules off in its tests. Matter's own code is checked with
 * the same file (its tsconfig.json extends it). Matter's own rules on top are
 * below (`matterError`). */
const [EFFECT_PLUGIN] = effectDiagnostics.compilerOptions.plugins;

/** What a quark is checked with when its folder says nothing else: the
 * starter's own options, with every visible @types package, and a side-effect
 * import such as a window's stylesheet left unchecked. */
const DEFAULTS = {
  target: "ES2023",
  lib: ["ES2023", "DOM", "DOM.Iterable"],
  module: "ESNext",
  moduleResolution: "Bundler",
  strict: true,
  noUncheckedIndexedAccess: true,
  noUncheckedSideEffectImports: false,
  jsx: "react-jsx",
  esModuleInterop: true,
  skipLibCheck: true,
  allowImportingTsExtensions: true,
  types: ["*"],
};

/** Type-checks a quark's code from its entry files and the declaration files
 * its project includes, always: with Matter's options, which a tsconfig.json
 * in its folder adjusts. The bundlers only strip types, so without this a
 * wrong prop or a missing field builds, and fails later in the person's window
 * or an agent's call. The keys its quark.json declares (allowed actions and
 * secrets) are TypeScript's too (`quarkKeys`), so an undeclared one named as
 * a literal fails; one it computes, Matter refuses as it runs. Throws with the errors, each at its file and line in the
 * folder; first, PROVIDER_MISSING when a provider's contract it imports isn't
 * here, which only installing or updating that provider fixes. */
export function typeCheck(
  directory: string,
  /** The files to check and what they import: the build's entries, or, for
   * `matter-quark check`, every file the project includes, its tests too. */
  entries: readonly string[] | "project",
  /** Its quark.json's keys; none given, any key passes, as for code that has no quark.json. */
  keys?: Parameters<typeof quarkKeys>[0],
): void {
  // A package of themes alone has no code.
  if (!entries.length) return;
  // The configs TypeScript reads beside the quark's own, given through its
  // file system and never written: what they include resolves in the
  // quark's folder, as its tsconfig.json's does.
  const defaults = join(directory, ".matter-defaults.json");
  const project = join(directory, ".matter-project.json");
  const check = join(directory, ".matter-check.json");
  const own = join(directory, "tsconfig.json");
  const configs = new Map<string, string>([
    [defaults, JSON.stringify({ compilerOptions: DEFAULTS })],
    [
      project,
      JSON.stringify(
        existsSync(own)
          ? { extends: [defaults, own] }
          : { extends: defaults, include: ["src", "ui", "test"] },
      ),
    ],
  ]);
  // TypeScript names a file with `/` on Windows too; `resolve` writes it as
  // `join` did.
  const api = new API({
    tsserverPath: effectCompiler(),
    cwd: directory,
    fs: {
      readFile: (file) => configs.get(resolve(file)),
      fileExists: (file) => (configs.has(resolve(file)) ? true : undefined),
    },
  });
  try {
    // The entries, and the declaration files the project includes, which no
    // import names: a module's types declared beside the code, say.
    const included = api.parseConfigFile(project).fileNames;
    const declarations = included.filter((file) => file.endsWith(".d.ts"));
    // The keys as `matter-quark link` writes them, read from here whether
    // or not the file is there.
    const keyFile = join(directory, QUARK_KEYS_FILE);
    if (keys) configs.set(keyFile, quarkKeys(keys));
    const files = [
      ...new Set([
        ...(entries === "project" ? included : [...entries, ...declarations]),
        ...(keys ? [keyFile] : []),
      ]),
    ];
    if (!files.length) return;
    configs.set(
      check,
      JSON.stringify({
        extends: project,
        compilerOptions: { noEmit: true, plugins: [EFFECT_PLUGIN] },
        files,
        include: [],
      }),
    );
    const snapshot = api.updateSnapshot({ openProjects: [check] });
    const opened = snapshot.getProject(check);
    if (!opened) throw new Error("TypeScript opened no project for the quark");
    const { program, checker } = opened;
    // A tsconfig.json that can't be read refuses the build: checking with the
    // options it was meant to change would pass what it was meant to catch.
    const unread = program.getConfigFileParsingDiagnostics();
    if (unread.length) refuse(directory, unread, configs);
    // Effect's rules outside the kit's set are warnings and suggestions,
    // which an editor shows and a check doesn't refuse.
    const diagnostics: Diagnostic[] = [
      ...program.getProgramDiagnostics(),
      ...program.getSyntacticDiagnostics(),
      ...program.getGlobalDiagnostics(),
      ...program.getSemanticDiagnostics(),
    ].filter((diagnostic) => diagnostic.category === DiagnosticCategory.Error);
    const quarkFiles = program
      .getSourceFileNames()
      .filter((name) => {
        const path = relative(directory, name);
        return (
          !path.startsWith("..") &&
          !isAbsolute(path) &&
          !path.split(/[\\/]/).includes("node_modules")
        );
      })
      .flatMap((name) => program.getSourceFile(name) ?? []);
    /** Each module a file names, in the quark's own files, and whether the
     * bundle takes it (`runtime`) or only its types name it. */
    const literals: { file: SourceFile; literal: StringLiteral; runtime: boolean }[] = [];
    for (const file of quarkFiles) {
      const inspect = (node: Node): undefined => {
        // Like the CSS rule for Matter's classes, guard the ordinary mistake in
        // the quark's own source. Tests may supply raw controls as fixtures.
        if (
          !isTestSource(portable(relative(directory, file.fileName))) &&
          (isJsxOpeningElement(node) || isJsxSelfClosingElement(node)) &&
          isIdentifier(node.tagName) &&
          node.tagName.text === "select"
        )
          diagnostics.push(
            matterError(
              90008,
              file,
              node.tagName,
              "Use MenuField from @matter/ui to choose one of several; a native <select> opens outside Matter's look and window.",
            ),
          );
        const literal =
          isImportDeclaration(node) || isExportDeclaration(node)
            ? node.moduleSpecifier
            : isImportEqualsDeclaration(node) && isExternalModuleReference(node.moduleReference)
              ? node.moduleReference.expression
              : isCallExpression(node) &&
                  (node.expression.kind === SyntaxKind.ImportKeyword ||
                    (isIdentifier(node.expression) && node.expression.text === "require"))
                ? node.arguments[0]
                : isImportTypeNode(node) && isLiteralTypeNode(node.argument)
                  ? node.argument.literal
                  : undefined;
        if (literal && isStringLiteral(literal))
          literals.push({ file, literal, runtime: !namesTypesOnly(node) });
        node.forEachChild(inspect);
      };
      inspect(file);
    }
    const resolvedLiterals = literals.length
      ? checker.getSymbolAtLocation(literals.map(({ literal }) => literal))
      : [];
    // A backend's own time and runtime: Matter's, never its own (`backend-rules.ts`),
    // in `src/` and every file of the quark's own it imports, its tests apart.
    for (const file of backendFiles(directory, quarkFiles, literals, resolvedLiterals))
      for (const { node, code, text } of backendFindings(file))
        diagnostics.push(matterError(code, file, node, text));
    // Every file of the quark's own reached from its tests (including barrels
    // outside `test/`), following both runtime and type-only edges. A window's
    // own files are its build's to refuse (`QUARK_WINDOW_HOST_IMPORT`), which
    // names the way in.
    const testReachable = testReachableFiles(directory, quarkFiles, literals, resolvedLiterals);
    const uiLayout = resolveUiPackage(directory);
    /** Providers whose contract an import names, which no package here holds. */
    const missing = new Set<string>();
    literals.forEach(({ file, literal }, index) => {
      const symbol = resolvedLiterals[index];
      const provider = providerOf(literal.text);
      if (provider && !symbol && !contractThere(provider, file.fileName)) missing.add(provider);
      if (literal.text === "effect")
        diagnostics.push(matterError(90003, file, literal, barrelRefusal(firstImported(literal))));
      if (privateSdkImport(literal.text))
        diagnostics.push(
          matterError(
            90001,
            file,
            literal,
            `${literal.text} is Matter's private API. Import @matter/sdk, @matter/sdk/backend or @matter/sdk/window.`,
          ),
        );
      // Matter's page's own parts, by what the import resolves to.
      if (testReachable.has(pathKey(file.fileName))) {
        const target = symbol?.declarations[0]?.path;
        if ((target && isResolvedHostUiFile(target, uiLayout)) || isHostUiImport(literal.text))
          diagnostics.push(
            matterError(
              90009,
              file,
              literal,
              hostTestImportMessage(
                literal,
                !isTestSource(portable(relative(directory, file.fileName))),
              ),
            ),
          );
      }
    });
    if (missing.size) {
      const providers = [...missing];
      throw new ProvidersNotHere({ providers });
    }
    if (diagnostics.length) refuse(directory, diagnostics, configs);
  } finally {
    api.close();
  }
}

/** Effect's barrel, `"effect"`, holds every module: a window importing it
 * bundles a second copy of Effect beside the one Matter shares with windows
 * by module. One rule for every file keeps the window's from being missed;
 * its fix names the module to import. */
const barrelRefusal = (name: string | undefined) => {
  const module = name && /^[A-Z]/.test(name) ? name : "Effect";
  // Not a fix the next rule refuses (`backend-rules.ts`).
  if (module === "Schedule")
    return `Import Effect by module, never from "effect"; a backend doesn't schedule its own work: pace a check with Poller.every.`;
  return `Import Effect by module, never from "effect": import * as ${module} from "effect/${module}".`;
};

/** The first name an import statement takes from `literal`, if it names any. */
function firstImported(literal: StringLiteral): string | undefined {
  const statement = literal.parent;
  if (!isImportDeclaration(statement)) return undefined;
  const bindings = statement.importClause?.namedBindings;
  const [first] = bindings && isNamedImports(bindings) ? bindings.elements : [];
  return first ? (first.propertyName ?? first.name).text : undefined;
}

/** Matter's own error, at `node` in `file`. */
const matterError = (code: number, file: SourceFile, node: Node, text: string): Diagnostic => {
  const pos = node.getStart(file);
  return {
    fileName: file.fileName,
    pos,
    end: pos + node.getWidth(file),
    code,
    category: DiagnosticCategory.Error,
    text,
  };
};

/** One diagnostic formatted as TypeScript's command line writes it. */
function formatDiagnostic(
  directory: string,
  diagnostic: Diagnostic,
  configs: ReadonlyMap<string, string>,
): string {
  const place =
    diagnostic.fileName === undefined || configs.has(resolve(diagnostic.fileName))
      ? ""
      : (() => {
          const starts = computeLineStarts(readFileSync(diagnostic.fileName, "utf8"));
          const line = starts.findLastIndex((start) => start <= diagnostic.pos);
          return `${portable(relative(directory, diagnostic.fileName))}(${line + 1},${diagnostic.pos - (starts[line] ?? 0) + 1}): `;
        })();
  const flatten = (entry: Diagnostic, indent: number): string =>
    [
      entry.text,
      ...(entry.messageChain ?? []).map(
        (next) => `\n${"  ".repeat(indent + 1)}${flatten(next, indent + 1)}`,
      ),
    ].join("");
  return `${place}${DiagnosticCategory[diagnostic.category]?.toLowerCase()} TS${diagnostic.code}: ${flatten(diagnostic, 0)}`;
}

/** The errors as TypeScript's command line writes them, each at its path in
 * `directory` with `/` between folders, its line and column. An error in one
 * of the check's own `configs`, an option the quark's tsconfig.json sets that
 * this TypeScript refuses, has no place: no file the person has holds it. */
function refuse(
  directory: string,
  diagnostics: readonly Diagnostic[],
  configs: ReadonlyMap<string, string>,
): never {
  const text = diagnostics
    .slice(0, SHOWN)
    .map((diagnostic) => `${formatDiagnostic(directory, diagnostic, configs)}\n`)
    .join("");
  const more = diagnostics.length - SHOWN;
  // The compiler inherits stderr and may print while API.close ends it.
  // Carry diagnostics through --failure, apart from that shutdown output.
  throw new TypeCheckFailed({
    report: `The quark's code doesn't type-check:\n${text}${more > 0 ? `…and ${more} more\n` : ""}`,
  });
}

/** A file's name as TypeScript compares paths, where the file system ignores case. */
const pathKey = (name: string) => {
  const portableName = portable(resolve(name));
  return process.platform === "linux" ? portableName : portableName.toLowerCase();
};

/** The quark's backend files: `src/`, outside its tests, and every file of
 * the quark's own those import, however far, but its tests. */
/** An import or export that names types alone, which the build erases:
 * `import type`, `export type`, every specifier `type`, or `import("…").T`. */
function namesTypesOnly(node: Node): boolean {
  if (isImportTypeNode(node)) return true;
  const allTypes = (elements: readonly { readonly isTypeOnly: boolean }[] | undefined) =>
    elements !== undefined && elements.length > 0 && elements.every((each) => each.isTypeOnly);
  if (isExportDeclaration(node))
    return (
      node.isTypeOnly ||
      allTypes(
        (node.exportClause as { elements?: readonly { isTypeOnly: boolean }[] } | undefined)
          ?.elements,
      )
    );
  if (!isImportDeclaration(node) || !node.importClause) return false;
  const clause = node.importClause;
  if (clause.phaseModifier === SyntaxKind.TypeKeyword) return true;
  return (
    !clause.name &&
    clause.namedBindings !== undefined &&
    isNamedImports(clause.namedBindings) &&
    allTypes(clause.namedBindings.elements)
  );
}

type ResolvedSymbol = { declarations: readonly { path: string }[] } | undefined;

function reachableFiles(
  directory: string,
  quarkFiles: readonly SourceFile[],
  literals: readonly { file: SourceFile; literal: StringLiteral; runtime: boolean }[],
  resolvedLiterals: readonly ResolvedSymbol[],
  options: {
    readonly runtimeOnly: boolean;
    readonly seed: (relativePath: string) => boolean;
  },
): { readonly byKey: ReadonlyMap<string, SourceFile>; readonly reached: ReadonlySet<string> } {
  const byKey = new Map(quarkFiles.map((file) => [pathKey(file.fileName), file]));
  const imports = new Map<string, string[]>();
  literals.forEach(({ file, runtime }, index) => {
    if (options.runtimeOnly && !runtime) return;
    const target = resolvedLiterals[index]?.declarations[0]?.path;
    if (!target) return;
    const from = pathKey(file.fileName);
    imports.set(from, [...(imports.get(from) ?? []), pathKey(target)]);
  });
  const reached = new Set<string>();
  const visit = (key: string) => {
    if (reached.has(key) || !byKey.has(key)) return;
    reached.add(key);
    for (const next of imports.get(key) ?? []) visit(next);
  };
  for (const file of quarkFiles)
    if (options.seed(portable(relative(directory, file.fileName)))) visit(pathKey(file.fileName));
  return { byKey, reached };
}

function backendFiles(
  directory: string,
  quarkFiles: readonly SourceFile[],
  literals: readonly { file: SourceFile; literal: StringLiteral; runtime: boolean }[],
  resolvedLiterals: readonly ResolvedSymbol[],
): SourceFile[] {
  // What the bundle takes: an import its types alone name is erased.
  const { byKey, reached } = reachableFiles(directory, quarkFiles, literals, resolvedLiterals, {
    runtimeOnly: true,
    seed: isBackendSource,
  });
  return [...reached].flatMap((key) => {
    const file = byKey.get(key);
    return file && !isTestSource(portable(relative(directory, file.fileName))) ? [file] : [];
  });
}

/** Every file in `quarkFiles` that is a test file or imported (runtime or
 * type-only, directly or transitively) by a test file, such as a shared test
 * barrel placed outside `test/`. */
function testReachableFiles(
  directory: string,
  quarkFiles: readonly SourceFile[],
  literals: readonly { file: SourceFile; literal: StringLiteral; runtime: boolean }[],
  resolvedLiterals: readonly ResolvedSymbol[],
): ReadonlySet<string> {
  return reachableFiles(directory, quarkFiles, literals, resolvedLiterals, {
    runtimeOnly: false,
    seed: isTestSource,
  }).reached;
}
