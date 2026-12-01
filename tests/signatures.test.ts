import { generateKeyPairSync } from "node:crypto";
import { describe, expect, test } from "vitest";
import { signDocument, verifyDocument } from "../src/signatures.ts";

/** A throwaway Ed25519 pair: its public half as Matter compiles one in, its
 * private half as CI holds one. */
const pairOf = (id: string) => {
  const pair = generateKeyPairSync("ed25519");
  return {
    id,
    publicKey: pair.publicKey.export({ format: "jwk" }).x as string,
    privateKeyPem: pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  };
};
const everyday = pairOf("marketplace-1");
const backup = pairOf("backup-1");
const stranger = pairOf("marketplace-9");
const trusted = new Map([
  [everyday.id, everyday.publicKey],
  [backup.id, backup.publicKey],
]);
const PREFIX = "matter test document\n";
const fields = { version: 1, name: "Matter", list: [{ b: 2, a: 1 }] };

describe("a document signed by key ID", () => {
  test("is trusted when one known key signs it, alone or co-signed", () => {
    for (const keys of [[everyday], [backup], [everyday, backup], [stranger, backup]]) {
      const signed = signDocument(fields, PREFIX, keys);
      expect(Object.keys(signed.signatures)).toEqual(keys.map(({ id }) => id));
      expect(verifyDocument(JSON.parse(JSON.stringify(signed)), PREFIX, trusted)).toEqual({
        ok: true,
        fields,
      });
    }
  });

  test("signs the same bytes whatever order its keys come in", () => {
    const reordered = { list: [{ a: 1, b: 2 }], name: "Matter", version: 1 };
    const signed = signDocument(fields, PREFIX, [everyday]);
    expect(
      verifyDocument({ ...reordered, signatures: signed.signatures }, PREFIX, trusted),
    ).toEqual({ ok: true, fields: reordered });
  });

  test("an unknown key ID alone is refused, and with a known one is ignored", () => {
    expect(verifyDocument(signDocument(fields, PREFIX, [stranger]), PREFIX, trusted)).toEqual({
      ok: false,
      reason: "It is signed by no key this Matter trusts (marketplace-9)",
    });
    const { signatures } = signDocument(fields, PREFIX, [everyday]);
    // An unknown ID is ignored whatever it holds: a later algorithm's, say.
    const cosigned = { ...fields, signatures: { ...signatures, "later-1": { kind: "pq" } } };
    expect(verifyDocument(cosigned, PREFIX, trusted)).toEqual({ ok: true, fields });
  });

  test("a known key with a bad signature refuses the whole document, beside a good one", () => {
    const good = signDocument(fields, PREFIX, [everyday]).signatures;
    const other = signDocument({ ...fields, name: "Else" }, PREFIX, [backup]).signatures;
    const refused = verifyDocument(
      { ...fields, signatures: { ...good, ...other } },
      PREFIX,
      trusted,
    );
    expect(refused).toEqual({ ok: false, reason: "Its signature by backup-1 doesn't match" });
  });

  test("a changed field, another prefix or a missing map is refused", () => {
    const signed = signDocument(fields, PREFIX, [everyday]);
    expect(verifyDocument({ ...signed, name: "Else" }, PREFIX, trusted)).toMatchObject({
      ok: false,
    });
    expect(verifyDocument(signed, "matter latest.json\n", trusted)).toMatchObject({ ok: false });
    expect(verifyDocument(fields, PREFIX, trusted)).toEqual({
      ok: false,
      reason: "It has no signatures",
    });
    expect(verifyDocument({ ...fields, signatures: {} }, PREFIX, trusted)).toEqual({
      ok: false,
      reason: "It has no signatures",
    });
    expect(
      verifyDocument({ ...fields, signatures: { [everyday.id]: "short" } }, PREFIX, trusted),
    ).toEqual({ ok: false, reason: "Its signature by marketplace-1 isn't Ed25519's" });
    expect(verifyDocument([fields], PREFIX, trusted)).toEqual({
      ok: false,
      reason: "It isn't a JSON object",
    });
  });

  test("more than eight signatures are refused", () => {
    const { signatures } = signDocument(fields, PREFIX, [everyday]);
    const many = Object.fromEntries(
      Array.from({ length: 8 }, (_, index) => [`other-${index}`, "x"]),
    );
    expect(
      verifyDocument({ ...fields, signatures: { ...signatures, ...many } }, PREFIX, trusted),
    ).toEqual({ ok: false, reason: "It has more than 8 signatures" });
  });
});

describe("the bytes a signature is over", () => {
  test("a field left undefined signs as its JSON leaves it out, so a round trip still verifies", () => {
    const signed = signDocument({ ...fields, note: undefined, list: [1, undefined] }, PREFIX, [
      everyday,
    ]);
    expect(verifyDocument(JSON.parse(JSON.stringify(signed)), PREFIX, trusted)).toMatchObject({
      ok: true,
    });
  });

  test("a document that already carries signatures is never signed again", () => {
    const signed = signDocument(fields, PREFIX, [everyday]);
    expect(() => signDocument(signed, PREFIX, [backup])).toThrow("already has signatures");
  });
});
