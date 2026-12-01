import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";

// A JSON document Matter trusts by its `signatures`: a map from key ID to an
// Ed25519 signature over a prefix naming the kind of document and the
// canonical JSON of every other field. One trusted key that verifies is
// enough, so a new key co-signs beside the old one and installs that only
// know the old one keep reading; a trusted key whose signature fails refuses
// the whole document; an ID Matter doesn't know is ignored.

/** The most signatures one document may carry. */
const SIGNATURES_MAX = 8;

const SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;

/** JSON with every object's keys in order, so the same fields always sign
 * the same bytes, and the bytes a document's JSON text decodes to: a
 * property whose value is `undefined` is left out and an `undefined` in an
 * array is `null`, as `JSON.stringify` writes them. */
function canonical(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((each) => (each === undefined ? "null" : canonical(each))).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, each]) => each !== undefined)
      .map(([key]) => key)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

const signedBytes = (prefix: string, fields: Record<string, unknown>) =>
  Buffer.from(prefix + canonical(fields), "utf8");

/** A public key as Matter compiles one in: Ed25519's 32 bytes, base64url. */
const publicKey = (key: string) =>
  createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: key }, format: "jwk" });

/** A private key by its ID, in PEM, as a signer holds one. */
export interface SigningKey {
  id: string;
  privateKeyPem: string;
}

/** `fields` with `signatures` beside them, one by each key in order. */
export function signDocument<F extends Record<string, unknown>>(
  fields: F,
  prefix: string,
  keys: readonly SigningKey[],
): F & { signatures: Record<string, string> } {
  // Signatures are never over signatures: a document carrying some is signed whole again.
  if ("signatures" in fields) throw new Error("The document already has signatures");
  const bytes = signedBytes(prefix, fields);
  const signatures = Object.fromEntries(
    keys.map(({ id, privateKeyPem }) => [
      id,
      sign(null, bytes, createPrivateKey(privateKeyPem)).toString("base64"),
    ]),
  );
  return { ...fields, signatures };
}

export type Verified =
  | { ok: true; fields: Record<string, unknown> }
  | { ok: false; reason: string };

/** The fields of `document` but `signatures`, once at least one key of
 * `trusted` (public keys by ID) verifies them and none fails; why not
 * otherwise, in a sentence for a log. */
export function verifyDocument(
  document: unknown,
  prefix: string,
  trusted: ReadonlyMap<string, string>,
): Verified {
  if (document === null || typeof document !== "object" || Array.isArray(document))
    return { ok: false, reason: "It isn't a JSON object" };
  const { signatures, ...fields } = document as Record<string, unknown>;
  if (signatures === null || typeof signatures !== "object" || Array.isArray(signatures))
    return { ok: false, reason: "It has no signatures" };
  const ids = Object.keys(signatures);
  if (!ids.length) return { ok: false, reason: "It has no signatures" };
  if (ids.length > SIGNATURES_MAX)
    return { ok: false, reason: `It has more than ${SIGNATURES_MAX} signatures` };
  const known = ids.filter((id) => trusted.has(id));
  if (!known.length)
    return { ok: false, reason: `It is signed by no key this Matter trusts (${ids.join(", ")})` };
  const bytes = signedBytes(prefix, fields);
  for (const id of known) {
    const signature = (signatures as Record<string, unknown>)[id];
    if (typeof signature !== "string" || !SIGNATURE.test(signature))
      return { ok: false, reason: `Its signature by ${id} isn't Ed25519's` };
    if (
      !verify(null, bytes, publicKey(trusted.get(id) as string), Buffer.from(signature, "base64"))
    )
      return { ok: false, reason: `Its signature by ${id} doesn't match` };
  }
  return { ok: true, fields };
}
