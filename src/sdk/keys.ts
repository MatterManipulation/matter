declare global {
  /**
   * The keys a quark's quark.json declares, which its check and build give
   * TypeScript from it, and `matter-quark link` writes into the quark's
   * `.matter/quark.d.ts` for its editor (`src/sdk/build/quark-keys.ts`):
   *
   * ```ts
   * interface MatterQuarkKeys { permissions: "send"; secrets: "token" }
   * ```
   *
   * so `permission: "sned"` fails to compile. Where nothing gives them,
   * any string is a key.
   */
  interface MatterQuarkKeys {}
}

/** The keys a quark's quark.json declares (`MatterQuarkKeys`). */
export type QuarkKeys = MatterQuarkKeys;

type KeyOf<Kind extends string> = MatterQuarkKeys extends {
  readonly [K in Kind]: infer Key extends string;
}
  ? Key
  : string;

/** An allowed action quark.json declares. */
export type PermissionKey = KeyOf<"permissions">;
/** A secret quark.json declares. */
export type SecretKey = KeyOf<"secrets">;

/** A settings page quark.json declares. */
export type SettingsPageKey = KeyOf<"settingsPages">;
