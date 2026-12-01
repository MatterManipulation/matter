// How `pnpm package` signs the Mac app: the one place that decides
// (docs/releasing.md, Signing the macOS app). Without a Developer ID
// certificate in the environment it is package.json's build as it stands:
// ad-hoc signed (`identity: "-"`), Hardened Runtime off, not notarised, which
// is every contributor's build, CI's, the package check's and the update
// rehearsal's. With one (CSC_LINK and CSC_KEY_PASSWORD), electron-builder
// signs with it, Hardened Runtime on with `entitlements.mac.plist`, and
// notarises and staples the app with the App Store Connect API key
// (APPLE_API_KEY, APPLE_API_KEY_ID, APPLE_API_ISSUER), which electron-builder
// 26.18 reads from the environment itself (MacTargetHelper.getNotarizeOptions),
// and signs the DMG; the DMG's own notarisation is the Release workflow's.

import { join } from "node:path";

/** The values that sign and notarise, which go to electron-builder alone. */
const SIGNING_VALUES = [
  "CSC_LINK",
  "CSC_KEY_PASSWORD",
  "APPLE_API_KEY",
  "APPLE_API_KEY_ID",
  "APPLE_API_ISSUER",
] as const;

const NOTARY_VALUES = ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"] as const;

/** The entitlements the Developer ID signed app and its helpers carry. */
export const ENTITLEMENTS = join(import.meta.dirname, "entitlements.mac.plist");

/** What electron-builder is given on a Mac: its extra arguments, and the
 * environment it runs in. */
export type MacSigning =
  | { kind: "ad-hoc"; args: readonly []; env: NodeJS.ProcessEnv }
  | { kind: "developer-id"; args: readonly string[]; env: NodeJS.ProcessEnv };

/** An environment without the signing values, for everything `pnpm package`
 * runs but electron-builder. GitHub gives a secret that isn't set as "". */
export function withoutSigning(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const rest = { ...env };
  for (const name of SIGNING_VALUES) delete rest[name];
  return rest;
}

/** How the Mac app is signed from `env`. Throws, naming only the values'
 * names, when they don't make a release Gatekeeper opens: a certificate
 * without the notary key (a signed app that isn't notarised is still
 * stopped), half a certificate, or `MAC_NOTARIZE=required` with none. */
export function macSigning(env: NodeJS.ProcessEnv): MacSigning {
  const given = (name: string) => Boolean(env[name]);
  const notarize = env.MAC_NOTARIZE ?? "";
  if (notarize !== "" && notarize !== "required")
    throw new Error(`MAC_NOTARIZE is "required" or unset, not "${notarize}"`);
  const certificate = ["CSC_LINK", "CSC_KEY_PASSWORD"].filter(given);
  if (certificate.length === 1)
    throw new Error(
      `The Developer ID certificate is CSC_LINK and CSC_KEY_PASSWORD together: only ${certificate[0]} is set`,
    );
  if (certificate.length === 0) {
    if (notarize === "required")
      throw new Error(
        "MAC_NOTARIZE is required and no Developer ID certificate is set (CSC_LINK, CSC_KEY_PASSWORD): this Mac app would be ad-hoc signed, which Gatekeeper stops",
      );
    return { kind: "ad-hoc", args: [], env: withoutSigning(env) };
  }
  const missing = NOTARY_VALUES.filter((name) => !given(name));
  if (missing.length)
    throw new Error(
      `A Developer ID signed Mac app is notarised too, or Gatekeeper still stops it: ${missing.join(", ")} not set`,
    );
  // The key's text in place of its file: refused without saying it.
  if (/[\r\n]|BEGIN/.test(env.APPLE_API_KEY ?? ""))
    throw new Error(
      "APPLE_API_KEY is the path of the App Store Connect key's .p8 file, not the key itself",
    );
  return {
    kind: "developer-id",
    args: [
      // Empty, not "-": electron-builder then finds the Developer ID
      // Application identity in the keychain it makes from CSC_LINK.
      "--config.mac.identity=",
      "--config.mac.hardenedRuntime=true",
      // The app and every helper, which otherwise take electron-builder's
      // own template.
      `--config.mac.entitlements=${ENTITLEMENTS}`,
      `--config.mac.entitlementsInherit=${ENTITLEMENTS}`,
      // No identity found fails the build rather than skipping the signing.
      "--config.forceCodeSigning=true",
      // The DMG signed with the same identity, which Release's Mac jobs then
      // notarise and staple; electron-builder notarises only the app.
      "--config.dmg.sign=true",
    ],
    env,
  };
}
