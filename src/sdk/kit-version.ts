import * as Schema from "effect/Schema";
import { matterFailure } from "./coded-error.ts";
import { compareVersions, isVersion } from "./date-version.ts";
import { MATTER_TOOLS } from "./matter-names.ts";

/**
 * This kit's version. Every change to the kit's public declarations gets a
 * new one, so a quark made with something new asks older Matters to update:
 * `tests/kit-version.test.ts` fails on declarations that changed under the
 * same version. `KIT-CHANGES.md`'s newest `## Kit` heading says the same;
 * until Matter's first release it is that file's one section.
 * Which packages Matter builds again is `runtime`'s to say, never this.
 */
export const KIT = "2026.12.04.13";

/** The kit a quark.json's fields name, read on its own before the rest: a
 * source written for a newer kit may hold fields this Matter doesn't know,
 * and still says which kit it needs. None when it names none, or no version. */
export function declaredKit(fields: unknown): string | undefined {
  if (!fields || typeof fields !== "object" || !("kit" in fields)) return undefined;
  return typeof fields.kit === "string" && isVersion(fields.kit) ? fields.kit : undefined;
}

/** How a source stands against this kit: newer, so this Matter neither
 * offers, installs nor builds it; older, so what changed since may be why it
 * doesn't build; written for this kit; or undefined when it names no valid kit. */
export function kitStanding(fields: unknown): "newer" | "older" | "current" | undefined {
  const kit = declaredKit(fields);
  if (kit === undefined) return undefined;
  const order = compareVersions(kit, KIT);
  return order > 0 ? "newer" : order < 0 ? "older" : "current";
}

/** What a source's quark.json says of its kit, as guidance names it. */
export const kitAccount = (fields: unknown) => {
  const kit = declaredKit(fields);
  return kit ? `Its quark.json says "kit": "${kit}"` : "Its quark.json names no kit";
};

/** How an older source moves to this kit. */
export const kitChangesSince = (kit?: string) =>
  `read ${MATTER_TOOLS.quarkGuide} from its index and bring the quark's code, its window and tests included, up to this kit as the guide describes${kit ? ` (it was made for ${kit})` : ""}`;

/** Why this Matter refuses a source written for a newer kit than its own;
 * none for one it can build. Read from its quark.json's fields before
 * anything else in them, a Marketplace listing, a review, an install, an
 * update check, `check` and the build refuse with it. */
export function newerKitRefusal(fields: unknown): QuarkNeedsNewerMatter | undefined {
  if (kitStanding(fields) !== "newer") return undefined;
  return new QuarkNeedsNewerMatter({ kit: declaredKit(fields) });
}
/** A source written for a newer kit than this Matter's: `kit` is the one its
 * quark.json names. */
class QuarkNeedsNewerMatter extends matterFailure<QuarkNeedsNewerMatter>()(
  "QUARK_NEEDS_NEWER_MATTER",
  {
    fields: { kit: Schema.optionalKey(Schema.String) },
    message: "Needs a newer Matter",
    guidance: "It can be installed once Matter is updated.",
    agentGuidance: (fields) =>
      `${kitAccount(fields)}, and this Matter's kit is ${KIT}, older: it can be installed once Matter is updated.`,
  },
) {}
