// `@matter/ui/host` (and any direct path into `@matter/ui`'s private files) is
// Matter's page's own: the type check refuses it in a quark's tests and the
// files they reach, barrels outside `test/` included (`TS90009`), naming the
// `@matter/testing` helper that replaces each name; a window's build refuses
// it in the window's own files (`QUARK_WINDOW_HOST_IMPORT`).
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import {
  isExportDeclaration,
  isIdentifier,
  isImportDeclaration,
  isImportTypeNode,
  isNamedExports,
  isNamedImports,
  type StringLiteral,
} from "typescript/unstable/ast";

const HOST_SPECIFIER = "@matter/ui/host";

/** Whether a raw module specifier names Matter's host entry (`@matter/ui/host`). */
export const isHostUiImport = (specifier: string) =>
  specifier === HOST_SPECIFIER || specifier.startsWith(`${HOST_SPECIFIER}/`);

/** Installed `@matter/ui` package roots (the `node_modules/@matter/ui` folder
 * and, when kit-linked, its `.kit` target) plus its single public entry file. */
export interface UiPackageLayout {
  readonly roots: readonly string[];
  readonly publicEntry: string | undefined;
}

const safeRealpath = (path: string) => {
  try {
    // The name as the disk spells it: where a file system ignores case,
    // TypeScript may hand over another spelling of the same file.
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
};

/** Locates `@matter/ui` as resolved from `directory` and returns its package
 * roots (including `.kit` symlink target) plus its public `"."` entry path. */
export function resolveUiPackage(directory: string): UiPackageLayout | undefined {
  for (let folder = resolve(directory); ; folder = dirname(folder)) {
    const manifestPath = join(folder, "node_modules", "@matter", "ui", "package.json");
    if (existsSync(manifestPath)) {
      const pkgRoot = dirname(safeRealpath(manifestPath));
      const kitLink = join(pkgRoot, ".kit");
      const roots = existsSync(kitLink)
        ? [...new Set([pkgRoot, safeRealpath(kitLink)])]
        : [pkgRoot];
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
          exports?: Record<string, string | { types?: string; default?: string }>;
          main?: string;
        };
        const dot = manifest.exports?.["."];
        const entry =
          typeof dot === "string"
            ? dot
            : typeof dot === "object" && dot !== null
              ? (dot.types ?? dot.default)
              : manifest.main;
        return {
          roots,
          publicEntry: entry ? safeRealpath(resolve(pkgRoot, entry)) : undefined,
        };
      } catch {
        return { roots, publicEntry: undefined };
      }
    }
    if (dirname(folder) === folder) return undefined;
  }
}

/** Whether `resolvedPath` points to a private file inside `@matter/ui` (its
 * host entry or any internal module it re-exports, rather than the public
 * `@matter/ui` entry). */
export function isResolvedHostUiFile(
  resolvedPath: string,
  layout: UiPackageLayout | undefined,
): boolean {
  if (!layout) return false;
  const real = safeRealpath(resolvedPath);
  if (layout.publicEntry !== undefined && real === layout.publicEntry) return false;
  for (const root of layout.roots) {
    const inside = relative(root, real);
    if (inside && !inside.startsWith("..") && !isAbsolute(inside) && inside !== "package.json")
      return true;
  }
  return false;
}

/** The `@matter/testing` helper replacing each host export a quark test reached for. */
const REPLACEMENT: Readonly<Record<string, string>> = {
  QuarkWindowContext: "testWindowPort().window(…)",
  WindowRouteContext: "testWindowPort().window(…, { at }) or testPeers().window(…, { at })",
  WindowRoute: "testWindowPort().window(…, { at }) or testPeers().window(…, { at })",
  PlacesContext: "testWindowPort().window(…) or testPeers().window(…)",
  Places: "testWindowPort().window(…) or testPeers().window(…)",
  QuarkScopeContext: "testWindowPort().window(…, { quark }) or testPeers().window(…, { quark })",
  QuarkPeersContext: "testPeers",
  QuarkPeers: "testPeers",
  QuarkPeer: "testPeers",
  QuarkOwner: "testPeers",
  QuarkRunsContext: "testPeers",
  QuarkRuns: "testPeers",
  RunNow: "testPeers",
  WindowFrameContext: "testFrame",
  WindowFrame: "testFrame",
  WindowActs: "testFrame().actions()",
  LeadRow: "testFrame().actions()",
  ShownAsk: "testFrame",
  DockSide: "testFrame({ compact: true })",
  dismissTop: "testFrame().back()",
  Dismissed: "Dismissed from @matter/testing",
  GluonHostContext: "testGluons",
  GluonHost: "testGluons",
  GluonFound: "testGluons",
  GluonQuark: "testGluons",
  WebPagesContext: "testWebPages",
  WebPagesHost: "testWebPages",
  WebPlace: "testWebPages",
  WebPlaceOptions: "testWebPages",
  WebPlaceState: "testWebPages",
  LoopbackContext: "testLoopback",
  LoopbackHost: "testLoopback",
  QuarkWindowPort: "testWindowPort",
  WindowFailure: "TestProblem / testFailure from @matter/testing",
};

/** Original exported names referenced by an import/export/import-type literal. */
function importedNames(literal: StringLiteral): string[] {
  const parent = literal.parent;
  if (isImportDeclaration(parent)) {
    const bindings = parent.importClause?.namedBindings;
    if (bindings && isNamedImports(bindings))
      return bindings.elements.map((element) => (element.propertyName ?? element.name).text);
    return [];
  }
  if (isExportDeclaration(parent)) {
    const clause = parent.exportClause;
    if (clause && isNamedExports(clause))
      return clause.elements.map((element) => (element.propertyName ?? element.name).text);
    return [];
  }
  const grand = parent.parent;
  if (grand && isImportTypeNode(grand) && grand.qualifier && isIdentifier(grand.qualifier))
    return [grand.qualifier.text];
  return [];
}

/** Guidance naming the `@matter/testing` helper for each symbol imported from
 * `@matter/ui/host` (or a private `@matter/ui` file) at `literal`; for a file
 * that isn't a test (a window's, which its tests import), the way a window
 * reaches what it needs too. */
export function hostTestImportMessage(literal: StringLiteral, notTest = false): string {
  const names = importedNames(literal);
  const window = notTest
    ? " A window reads what it needs through @matter/ui (useSidebar, useAgentConversation)."
    : "";
  if (!names.length)
    return `${HOST_SPECIFIER} is private to Matter. In a test, use @matter/testing's helpers instead (testWindowPort, testFrame, testPeers, testClient, testGluons, testWebPages, testLoopback).${window}`;
  const hints = names.map((name) => `${name} → ${REPLACEMENT[name] ?? "@matter/testing"}`);
  return `${HOST_SPECIFIER} is private to Matter. Replace from @matter/testing: ${hints.join("; ")}.${window}`;
}
