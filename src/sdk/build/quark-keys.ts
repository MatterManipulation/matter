import type { SecretDeclaration } from "./manifest.ts";

/** Where `matter-quark link` writes a quark's keys for its editor, and the
 * name its check and build give the same file, unwritten. */
export const QUARK_KEYS_FILE = ".matter/quark.d.ts";

/**
 * The keys a quark's quark.json declares as TypeScript reads them: its
 * allowed actions and its secrets (a prefix's family as a template), merged
 * into `MatterQuarkKeys` (`src/sdk/keys.ts`), so `permission: "sned"`
 * or `Secrets.get("tokn")` fails to compile. A quark that declares none has
 * none, so any key fails.
 */
export function quarkKeys(source: {
  readonly settingsPages?: readonly { readonly id: string }[] | undefined;
  readonly permissions?: readonly { readonly id: string }[] | undefined;
  readonly secrets?: readonly SecretDeclaration[] | undefined;
}): string {
  const union = (keys: readonly string[]) => (keys.length ? keys.join(" | ") : "never");
  const permissions = (source.permissions ?? []).map(({ id }) => JSON.stringify(id));
  const secrets = (source.secrets ?? []).map((secret) =>
    "key" in secret
      ? JSON.stringify(secret.key)
      : `\`${secret.prefix.replaceAll("`", "\\`")}\${string}\``,
  );
  return `// Matter writes this from quark.json; it is written again as quark.json changes.
interface MatterQuarkKeys {
  settingsPages: ${union((source.settingsPages ?? []).map(({ id }) => JSON.stringify(id)))};
  permissions: ${union(permissions)};
  secrets: ${union(secrets)};
}
`;
}
