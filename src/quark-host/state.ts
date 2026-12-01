import { join } from "node:path";
import type { InstalledQuark } from "../home/registry.ts";
import { QUARK_PACKAGE } from "../sdk/build/package-manifest.ts";
import type { MatterState, Permissions } from "../sdk/contracts.ts";

/** The URL a file of an installed package is served at, named from the
 * package's root: the one place these URLs are made. It is relative to the
 * page's origin, so one state serves a page wherever it is served. The
 * revision query is a cache key: the renderer imports a changed package under
 * a new URL, since a loaded module can't be replaced under its old one. */
function packageUrl(quark: InstalledQuark, file: string): string {
  return `/quarks/${quark.manifest.id}/${file}?revision=${quark.revision}`;
}

/** What a package URL on Matter's page's origin names: the quark, the
 * revision it was served at (none for a source map, which names no revision),
 * and the file from the package's root; undefined for any other URL. The one
 * place these URLs are read. */
export function packageFileOf(
  url: URL,
): { id: string; revision: string | null; file: string } | undefined {
  const [, root, id, ...parts] = decodeURIComponent(url.pathname).split("/");
  if (root !== "quarks" || !id) return undefined;
  return { id, revision: url.searchParams.get("revision"), file: parts.join("/") };
}

export function initialState(
  quarks: InstalledQuark[],
  permissions: Permissions = { installations: {}, seeWindows: true },
): MatterState {
  return {
    quarks: quarks.map((quark) => ({
      manifest: quark.manifest,
      installation: quark.installation,
      revision: quark.revision,
      enabled: quark.enabled,
      // A package Matter can't use can't run until it is installed again;
      // `failed` is for one that ran and stopped.
      status: quark.error ? "unavailable" : quark.enabled ? "starting" : "disabled",
      error: quark.error,
      ...(quark.rebuild ? { rebuild: quark.rebuild } : {}),
      source: quark.source,
      ...(quark.manifest.contract && !quark.error
        ? { contractFolder: join(quark.directory, QUARK_PACKAGE.contract) }
        : {}),
      ...(quark.manifest.skills && !quark.error
        ? { skillsFolder: join(quark.directory, QUARK_PACKAGE.skills) }
        : {}),
      ...(quark.manifest.renderer
        ? {
            rendererUrl: packageUrl(quark, quark.manifest.renderer),
            styleUrls: (quark.manifest.styles ?? []).map((file) => packageUrl(quark, file)),
          }
        : {}),
      // A loadable package serves its files, on or off, and one that waits to
      // be built again for this Matter, or failed to be, its icon alone, so
      // the shell still shows it (main's `served`); for any other the shell
      // draws a generic glyph.
      ...(quark.manifest.icon && (!quark.error || quark.rebuild)
        ? { iconUrl: packageUrl(quark, quark.manifest.icon) }
        : {}),
    })),
    permissions,
    hostStatus: "starting",
  };
}
