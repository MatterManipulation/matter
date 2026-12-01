import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import { describe, expect, test } from "vitest";
import { filterLicencePackages, parseLicenceNotices } from "../src/contract/about.ts";
import { readAboutLicences, readAboutLicenceText } from "../src/server/about.ts";
import { tempFolder } from "./temp-folder.ts";

const SEP = "=".repeat(80);
const RULE = "-".repeat(80);

const SAMPLE_NOTICES = [
  "Third-party notices for bundled packages",
  [
    SEP,
    "alpha-pkg 1.2.3",
    "Declared licence: MIT",
    "Taken under: MIT",
    "Source: https://github.com/example/alpha-pkg",
    RULE,
    "--- LICENSE ---",
    "MIT License\n\nCopyright (c) Alpha",
  ].join("\n"),
  [
    SEP,
    "@scope/beta 2.0.0",
    "Declared licence: (MIT OR Apache-2.0)",
    "Taken under: Apache-2.0",
    RULE,
    "--- LICENSE-APACHE ---",
    "Apache License 2.0",
    "",
    "--- NOTICE ---",
    "Beta notice text",
  ].join("\n"),
].join("\n\n");

describe("open-source licence parsing and reading", () => {
  test("parses formatLicenceNotices output and rejects malformed files", () => {
    const parsed = parseLicenceNotices(SAMPLE_NOTICES);
    expect(parsed).toHaveLength(2);
    expect(parsed?.[0]).toEqual({
      id: "alpha-pkg@1.2.3",
      name: "alpha-pkg",
      version: "1.2.3",
      declaredLicence: "MIT",
      licence: "MIT",
      source: "https://github.com/example/alpha-pkg",
      text: "--- LICENSE ---\nMIT License\n\nCopyright (c) Alpha",
    });
    expect(parsed?.[1]?.id).toBe("@scope/beta@2.0.0");
    expect(parsed?.[1]?.text).toContain("Apache License 2.0");
    expect(parsed?.[1]?.text).toContain("Beta notice text");

    expect(parseLicenceNotices("")).toBeUndefined();
    expect(parseLicenceNotices("Not a notices document")).toBeUndefined();
  });

  test("filters packages across name, version and licence terms", () => {
    const parsed = parseLicenceNotices(SAMPLE_NOTICES) ?? [];
    expect(filterLicencePackages(parsed, "")).toHaveLength(2);
    expect(filterLicencePackages(parsed, "alpha").map((p) => p.id)).toEqual(["alpha-pkg@1.2.3"]);
    expect(filterLicencePackages(parsed, "apache 2.0").map((p) => p.id)).toEqual([
      "@scope/beta@2.0.0",
    ]);
    expect(filterLicencePackages(parsed, "nonexistent")).toEqual([]);
  });

  test("reads Matter's LICENSE and fetches individual package texts on demand", async () => {
    const root = await tempFolder("about-licences");
    await mkdir(join(root, "dist"), { recursive: true });
    await writeFile(join(root, "LICENSE"), "MIT License\n\nMatter\n");
    await writeFile(join(root, "dist", "THIRD-PARTY-NOTICES.txt"), SAMPLE_NOTICES);

    const summary = await Effect.runPromise(readAboutLicences(root));
    expect(summary.matterLicence).toBe("MIT License\n\nMatter");
    expect(summary.packages.map((p) => p.id)).toEqual(["alpha-pkg@1.2.3", "@scope/beta@2.0.0"]);

    const text = await Effect.runPromise(readAboutLicenceText(root, "alpha-pkg@1.2.3"));
    expect(text).toBe("--- LICENSE ---\nMIT License\n\nCopyright (c) Alpha");

    const missing = await Effect.runPromise(
      Effect.flip(readAboutLicenceText(root, "missing@0.0.0")),
    );
    expect(missing.code).toBe("ABOUT_LICENCE_NOT_FOUND");
  });

  test("fails visibly with ABOUT_LICENCES_UNREADABLE when shipped files are missing", async () => {
    const emptyRoot = await tempFolder("about-licences-missing");
    const error = await Effect.runPromise(Effect.flip(readAboutLicences(emptyRoot)));
    expect(error.code).toBe("ABOUT_LICENCES_UNREADABLE");
  });

  test("ships LICENSE and parseable dist/THIRD-PARTY-NOTICES.txt from the build", async () => {
    const root = resolve(".");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      build?: { files?: string[] };
    };
    expect(pkg.build?.files).toContain("LICENSE");

    const summary = await Effect.runPromise(readAboutLicences(root));
    expect(summary.matterLicence).toContain("MIT License");
    expect(summary.packages.length).toBeGreaterThan(50);

    const first = summary.packages[0];
    expect(first).toBeDefined();
    if (!first) return;
    const text = await Effect.runPromise(readAboutLicenceText(root, first.id));
    expect(text.length).toBeGreaterThan(20);
  });
});
