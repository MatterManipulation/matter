/** The only SDK imports a quark's source may name. Tooling has explicit private exports of its own. */
const QUARK_SDK_ENTRIES = new Set(["@matter/sdk", "@matter/sdk/backend", "@matter/sdk/window"]);
export function privateSdkImport(specifier: string): boolean {
  return (
    (specifier === "@matter/sdk" || specifier.startsWith("@matter/sdk/")) &&
    !QUARK_SDK_ENTRIES.has(specifier)
  );
}
