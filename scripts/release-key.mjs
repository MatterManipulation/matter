// pnpm release:key --id <key ID> --out <file>: a new Ed25519 release key pair
// under a key ID. Its public half goes into src/updates/release-keys.ts, the
// list the loader is built with, to be committed, and is printed; its private
// half goes only to the file `--out` names, outside the repository, made new
// and readable by its owner alone, and is never printed. `pnpm release --key
// <key ID>=<file>` signs with it. An ID that holds a key takes no other
// (`keysWith`), and a change to the list in a loader that has shipped raises
// LOADER_VERSION (docs/releasing.md).
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { RELEASE_KEYS } from "../src/updates/release-keys.ts";
import { keysFile, keysWith, outsideRepository } from "./release-files.ts";

const { values } = parseArgs({ options: { id: { type: "string" }, out: { type: "string" } } });
if (!values.id || !values.out)
  throw new Error(
    "pnpm release:key --id <key ID> --out <file for the private key, outside the repository>",
  );
const root = resolve(import.meta.dirname, "..");
const out = resolve(values.out);
// By where its folder really is, links followed.
if (!outsideRepository(root, out))
  throw new Error(`${out} is inside the repository: keep the private key outside it`);
const file = resolve(root, "src/updates/release-keys.ts");
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const key = publicKey.export({ format: "jwk" }).x;
// Checked before anything is written: an ID that holds a key takes no other.
const keys = keysWith(RELEASE_KEYS, values.id, key);
// "wx": never over a key already there, which would orphan every Matter built with it.
writeFileSync(out, privateKey.export({ format: "pem", type: "pkcs8" }), {
  flag: "wx",
  mode: 0o600,
});
writeFileSync(file, keysFile(keys));
console.log(`Wrote ${values.id}'s public key to ${file}: commit it. It is ${key}.
Wrote its private key to ${out}, readable by you alone. pnpm release signs with
it as --key ${values.id}=${out}.`);
