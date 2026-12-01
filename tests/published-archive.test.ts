import { readFileSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { makeSiteTransport } from "../src/installer/site-transport.ts";
import { LISTING_PATH } from "../src/sdk/marketplace-site.ts";
import { pinOf, signedListing, TEST_KEYS } from "./official-listing.ts";
import { fetching } from "./site-fetch.ts";

// An archive the `quarks` repository's packer made (its scripts/tree.test.ts
// writes it), kept here as bytes so neither repository imports the other:
// a name past ustar's 100 bytes, one only a pax record holds, an executable
// script and names that aren't ASCII. Matter must unpack it to the tree the
// packer's commit had.
const FIXTURE = resolve("tests/fixtures/published-archive");
const archive = new Uint8Array(readFileSync(join(FIXTURE, "archive.tar.gz")));
const tree = readFileSync(join(FIXTURE, "tree"), "utf8").trim();

test("Matter unpacks an archive the publisher packed to exactly its commit's tree", async () => {
  const home = await mkdtemp(join(tmpdir(), "matter-published-"));
  try {
    const address = "https://site.test";
    const pin = pinOf({
      address,
      repository: "quark-awkward",
      commit: "a".repeat(40),
      tree,
      archive,
    });
    const listing = signedListing({ name: "Matter", commit: "c".repeat(40), quarks: [pin] });
    const site = {
      address,
      fetch: fetching(async (url) => {
        const path = new URL(url).pathname;
        return path === LISTING_PATH
          ? new Response(listing)
          : new Response(new Uint8Array(archive));
      }),
    };
    const folder = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { transport } = yield* makeSiteTransport(home, site, TEST_KEYS);
          const resolved = yield* transport.resolve({ url: pin.url });
          const fetched = yield* transport.fetchQuark({ url: pin.url }, resolved);
          expect(fetched.tree).toBe(tree);
          const mode = statSync(join(fetched.folder, "bin/run.sh")).mode;
          return {
            executable: (mode & 0o100) !== 0,
            unicode: statSync(join(fetched.folder, "名前/ファイル-ü.md")).isFile(),
          };
        }),
      ),
    );
    expect(folder).toEqual({ executable: process.platform !== "win32", unicode: true });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
