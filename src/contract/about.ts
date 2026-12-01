import { OFFICIAL_MARKETPLACE } from "../sdk/marketplace.ts";
import { downloadPage, MATTER_SITE } from "../updates/site.ts";

/** Public links shown on Settings → About, derived from the same owners as the
 * site and updater so no address is kept in two places. */
export const MATTER_REPO_URL = `https://github.com/${OFFICIAL_MARKETPLACE.owner}/matter`;
export const MATTER_BUG_URL = `${MATTER_REPO_URL}/issues/new`;
export const MATTER_SECURITY_URL = `${MATTER_REPO_URL}/security/advisories/new`;
export const MATTER_PHONE_APPS_URL = downloadPage(MATTER_SITE);
export const MATTER_PRIVACY_DOC_URL = `${MATTER_SITE}/docs/use/data#what-leaves-your-computer`;

/** The commands Matter places in `<home>/bin` (`HOME_COMMANDS`, `src/installer/launchers.ts`). */
export type HomeCommandName = "matter" | "matter-quark";

/** Where one of Matter's terminal commands stands on this computer's PATH. */
export type CommandStanding =
  | {
      readonly name: HomeCommandName;
      readonly status: "onPath";
      /** The path found first on PATH. */
      readonly path: string;
      /** Where the launcher lives on disk when `path` links to it from elsewhere. */
      readonly target?: string;
    }
  | {
      readonly name: HomeCommandName;
      readonly status: "shadowed";
      /** Another executable found earlier on PATH. */
      readonly path: string;
      /** Matter's own launcher in `<home>/bin`. */
      readonly launcher: string;
    }
  | {
      readonly name: HomeCommandName;
      readonly status: "notOnPath";
      /** Matter's own launcher in `<home>/bin`. */
      readonly launcher: string;
    }
  | {
      readonly name: HomeCommandName;
      readonly status: "missing";
      /** Where Matter places it once its tools are ready. */
      readonly launcher: string;
    };

/** The state of Matter's `matter` and `matter-quark` commands on a computer. */
export interface AboutCommands {
  readonly binDir: string;
  readonly platform: NodeJS.Platform;
  readonly commands: readonly CommandStanding[];
  /** True when the login shell's PATH couldn't be read, so Matter checked its own PATH. */
  readonly pathUnread?: boolean;
}

/** One bundled third-party package in `dist/THIRD-PARTY-NOTICES.txt`, without
 * its full licence text (fetched on demand when opened). */
export interface LicencePackageSummary {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  readonly source?: string;
}

/** One parsed block of `dist/THIRD-PARTY-NOTICES.txt`. */
export interface ParsedLicenceNotice extends LicencePackageSummary {
  readonly declaredLicence: string;
  readonly text: string;
}

/** What Settings → About loads first for the licence viewer: Matter's own
 * licence (small) and the index of bundled packages (texts load on demand). */
export interface AboutLicences {
  readonly matterLicence: string;
  readonly packages: readonly LicencePackageSummary[];
}

const SEPARATOR = "=".repeat(80);
const RULE = "-".repeat(80);

/** Parses the deterministic notices file written by `formatLicenceNotices`
 * (`src/sdk/build/licence-notices.ts`). Returns `undefined` when the document
 * doesn't carry that structure so a broken file fails visibly instead of
 * showing an empty list. */
export function parseLicenceNotices(raw: string): ParsedLicenceNotice[] | undefined {
  const normalized = raw.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
  const marker = `\n\n${SEPARATOR}\n`;
  const first = normalized.indexOf(marker);
  if (first === -1) return undefined;
  const blocks = normalized.slice(first + marker.length).split(marker);
  const parsed: ParsedLicenceNotice[] = [];
  for (const block of blocks) {
    const ruleAt = block.indexOf(`\n${RULE}\n`);
    if (ruleAt === -1) return undefined;
    const headerLines = block.slice(0, ruleAt).split("\n");
    const body = block.slice(ruleAt + RULE.length + 2).trim();
    const title = headerLines[0]?.trim() ?? "";
    const space = title.lastIndexOf(" ");
    if (space <= 0 || space === title.length - 1) return undefined;
    const name = title.slice(0, space);
    const version = title.slice(space + 1);
    let declaredLicence = "";
    let licence = "";
    let source: string | undefined;
    for (const line of headerLines.slice(1)) {
      if (line.startsWith("Declared licence: "))
        declaredLicence = line.slice("Declared licence: ".length).trim();
      else if (line.startsWith("Taken under: "))
        licence = line.slice("Taken under: ".length).trim();
      else if (line.startsWith("Source: ")) source = line.slice("Source: ".length).trim();
    }
    if (!licence || !body) return undefined;
    parsed.push({
      id: `${name}@${version}`,
      name,
      version,
      declaredLicence,
      licence,
      ...(source ? { source } : {}),
      text: body,
    });
  }
  return parsed.length > 0 ? parsed : undefined;
}

/** Filters third-party licence summaries by whitespace-separated terms against
 * package name, version and licence identifier. */
export function filterLicencePackages(
  packages: readonly LicencePackageSummary[],
  query: string,
): readonly LicencePackageSummary[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return packages;
  return packages.filter((pkg) => {
    const haystack = `${pkg.name} ${pkg.version} ${pkg.licence}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}
