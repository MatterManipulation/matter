/** Where Matter routes a service: its provider's ID and its local name, and
 * for a version of a public interface, that version (`versionRoute`). */
export const serviceAddress = (
  quark: string,
  token: { readonly name: string; readonly version?: number },
) =>
  token.version === undefined
    ? `${quark}.${token.name}`
    : versionRoute(`${quark}.${token.name}`, token.version);

/** Where one version of the interface at `address` is served, as
 * `<id>.<name>@<version>`: made here alone, and never read apart. */
export const versionRoute = (address: string, version: number) => `${address}@${version}`;
