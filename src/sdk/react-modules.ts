import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// One owner drives the import map, vendor build, and quark externals.
export const sharedModules = [
  "react",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
  "react-dom",
  "react-dom/client",
  "@matter/ui",
  // Matter's page's parts: the same one copy as `@matter/ui` (`vendorName`).
  "@matter/ui/host",
  "@effect/atom-react",
];
export const sharedPrefixes = ["effect/", "@effect/atom-react/"];
const require = createRequire(import.meta.url);
/** Public files only: package exports remain the authority, including aliases
 * and private paths. Never evaluate modules just to discover their exports. */
/** Effect's modules that only a server serves: kept out of the page's shared ones. */
const SERVED_DOCS = new Set(["http-api/HttpApiScalar", "http-api/HttpApiSwagger"]);

export const vendorEntries = [
  ...sharedModules,
  ...sharedPrefixes.flatMap((prefix) => {
    const root = dirname(require.resolve(`${prefix}package.json`));
    const exports = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).exports;
    const dist: string = exports["./*"].replace("*.js", "");
    return readdirSync(join(root, dist), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".js"))
      .map((file) => file.replaceAll("\\", "/").slice(0, -3))
      .filter(
        (path) =>
          !path.split("/").some((part) => part === "internal" || part === "index") &&
          !(prefix === "effect/" && path.startsWith("testing/")) &&
          // The HTTP API's docs pages, 5 MB, which a server serves and a
          // page never runs: a quark that imports one bundles its own.
          !(prefix === "effect/" && SERVED_DOCS.has(path)),
      )
      .filter((path) => {
        try {
          return require.resolve(`${prefix}${path}`) === join(root, dist, `${path}.js`);
        } catch {
          return false;
        }
      })
      .map((path) => `${prefix}${path}`);
  }),
];
const shared = new Set(vendorEntries);
export const isShared = (name: string) => shared.has(name);
const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
export const sharedFilter = new RegExp(
  `^(?:${sharedModules
    .map((name) => `${escaped(name)}$`)
    .concat(sharedPrefixes.map(escaped))
    .join("|")})`,
);
export const vendorName = (name: string): string =>
  name === "@matter/ui/host"
    ? vendorName("@matter/ui")
    : sharedPrefixes.some((prefix) => name.startsWith(prefix))
      ? name
      : name.replaceAll("/", "-").replaceAll("@", "");

/** The module the import map serves for `name`, as Node loaded it as
 * `imported`: its default, and each named export from the module's own
 * namespace, or from its default where the namespace lacks it, as a CommonJS
 * module's (React's) has its names only on its default. */
export function vendorSource(name: string, imported: object): string {
  const names = Object.keys(imported).filter(
    (key) => key !== "default" && /^[A-Za-z_$][\w$]*$/.test(key),
  );
  const from = JSON.stringify(name);
  return "default" in imported
    ? `import * as namespace from ${from}; export default namespace.default; export const {${names.join(",")}} = { ...namespace.default, ...namespace };`
    : `import * as namespace from ${from}; export default namespace; export const {${names.join(",")}} = namespace;`;
}
