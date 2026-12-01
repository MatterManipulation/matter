import * as Schema from "effect/Schema";
import { installationSchema, quarkIdSchema } from "../sdk/quark-id.ts";

export const identitySchema = Schema.Struct({
  id: quarkIdSchema,
  installation: installationSchema,
  revision: Schema.String.check(Schema.isMinCodePoints(1)),
});
export type QuarkIdentity = typeof identitySchema.Type;
export const identityOf = (quark: {
  readonly installation: string;
  readonly revision: string;
  readonly manifest: { readonly id: string };
}): QuarkIdentity =>
  Object.freeze({
    id: quark.manifest.id,
    installation: quark.installation,
    revision: quark.revision,
  });
/** Whether both name one installation's one package. */
export const sameIdentity = (a: QuarkIdentity, b: QuarkIdentity): boolean =>
  a.id === b.id && a.installation === b.installation && a.revision === b.revision;
/** One installation's one package as a key of what main keeps for it (what
 * its run hears): made from the identity, never read back into one. */
export const identityKey = (identity: QuarkIdentity): string =>
  JSON.stringify([identity.id, identity.installation, identity.revision]);
/** Whom a call is for: the quark that runs under an ID now, as Matter's
 * window and a consumer name it, or exactly the installation and package
 * chosen before the call waited on anything. */
export type CallTarget = string | QuarkIdentity;
export const idOf = (target: CallTarget): string =>
  typeof target === "string" ? target : target.id;
