import { expect, test } from "vitest";
import { MARKETPLACE_LIMITS, marketplaceLayout, type TreeEntry } from "../src/sdk/marketplace.ts";
import { parseMarketplaceManifest, parseQuarkSummary } from "../src/sdk/marketplace-schema.ts";

const file = (path: string, size = 10): TreeEntry => ({ path, kind: "file", size });

test("each top-level folder with a quark.json is a quark, and other folders are not", () => {
  const layout = marketplaceLayout([
    file("package.json"),
    file("vendor/matter-sdk.tgz"),
    file("pdf/quark.json"),
    file("pdf/src/index.ts"),
    file("budget/quark.json"),
    file("tools/nested/quark.json"),
  ]);
  expect(layout.quarks.map((quark) => quark.folder)).toEqual(["budget", "pdf"]);
});

test("a quark.json at the root makes the repository one quark, whatever its folders hold", () => {
  const layout = marketplaceLayout([file("quark.json"), file("examples/quark.json")]);
  expect(layout.quarks).toEqual([{ manifest: "quark.json", screenshots: [] }]);
});

test("a quark's optional files are listed only when they are there", () => {
  const layout = marketplaceLayout([
    file("marketplace.json"),
    file("icon.svg"),
    file("pdf/quark.json"),
    file("pdf/icon.svg"),
    file("pdf/README.md"),
    file("pdf/screenshots/2.png"),
    file("pdf/screenshots/1.jpg"),
    file("pdf/screenshots/notes.txt"),
    file("pdf/screenshots/old/3.png"),
    file("plain/quark.json"),
  ]);
  expect(layout).toEqual({
    manifest: "marketplace.json",
    icon: "icon.svg",
    quarks: [
      {
        folder: "pdf",
        manifest: "pdf/quark.json",
        icon: "pdf/icon.svg",
        readme: "pdf/README.md",
        screenshots: ["pdf/screenshots/1.jpg", "pdf/screenshots/2.png"],
      },
      { folder: "plain", manifest: "plain/quark.json", screenshots: [] },
    ],
  });
});

test("only regular files within their bounds are shown", () => {
  const layout = marketplaceLayout([
    { path: "icon.svg", kind: "link", size: 10 },
    file("pdf/quark.json"),
    file("pdf/icon.svg", MARKETPLACE_LIMITS.iconBytes + 1),
    { path: "pdf/README.md", kind: "submodule", size: 0 },
    ...Array.from({ length: MARKETPLACE_LIMITS.screenshots + 2 }, (_, index) =>
      file(`pdf/screenshots/${index}.png`),
    ),
  ]);
  expect(layout.icon).toBeUndefined();
  expect(layout.quarks).toEqual([
    expect.objectContaining({ folder: "pdf", screenshots: expect.any(Array) }),
  ]);
  const [pdf] = layout.quarks;
  expect(pdf && "manifest" in pdf && [pdf.icon, pdf.readme, pdf.screenshots.length]).toEqual([
    undefined,
    undefined,
    MARKETPLACE_LIMITS.screenshots,
  ]);
});

test("a quark.json that can't be read as a file stays listed, with a problem", () => {
  const layout = marketplaceLayout([
    { path: "linked/quark.json", kind: "link", size: 10 },
    file("huge/quark.json", MARKETPLACE_LIMITS.textBytes + 1),
    file("has space/quark.json"),
  ]);
  expect(layout.quarks).toEqual([
    { folder: "has space", problem: expect.any(String) },
    { folder: "huge", problem: expect.any(String) },
    { folder: "linked", problem: expect.any(String) },
  ]);
});

test("a quark's entry reads its quark.json as the build does", () => {
  const source = {
    id: "pdf",
    title: "PDF",
    version: "1.0.0",
    kit: "2026.11.30.05",
    description: "Work on PDFs.",
  };
  expect(parseQuarkSummary(JSON.stringify(source))).toEqual({
    ok: true,
    value: {
      id: "pdf",
      title: "PDF",
      version: "1.0.0",
      kit: "2026.11.30.05",
      summary: "Work on PDFs.",
    },
  });
  expect(parseQuarkSummary(JSON.stringify({ ...source, platforms: ["macos", "linux"] }))).toEqual({
    ok: true,
    value: {
      id: "pdf",
      title: "PDF",
      version: "1.0.0",
      kit: "2026.11.30.05",
      summary: "Work on PDFs.",
      platforms: ["macos", "linux"],
    },
  });
  // A system Matter doesn't run on, or one named twice, doesn't fit.
  expect(parseQuarkSummary(JSON.stringify({ ...source, platforms: ["darwin"] })).ok).toBe(false);
  expect(parseQuarkSummary(JSON.stringify({ ...source, platforms: ["macos", "macos"] })).ok).toBe(
    false,
  );
  // A field the build derives is refused here as it is there.
  expect(parseQuarkSummary(JSON.stringify({ ...source, icon: "icon.svg" })).ok).toBe(false);
  expect(parseQuarkSummary("{").ok).toBe(false);
});

test("a marketplace's manifest names it, and drops the fields this Matter doesn't know", () => {
  expect(parseMarketplaceManifest(JSON.stringify({ name: "Dana's quarks" }))).toEqual({
    ok: true,
    value: { name: "Dana's quarks" },
  });
  expect(parseMarketplaceManifest(JSON.stringify({ name: "" })).ok).toBe(false);
  expect(parseMarketplaceManifest(JSON.stringify({ name: "x", other: [] }))).toEqual({
    ok: true,
    value: { name: "x" },
  });
  expect(parseMarketplaceManifest(JSON.stringify({ name: "x", version: 1 }))).toEqual({
    ok: true,
    value: { name: "x" },
  });
});

test("a marketplace of a later version is refused whole, as needing a newer Matter", () => {
  expect(parseMarketplaceManifest(JSON.stringify({ name: "x", version: 2, quarks: [] }))).toEqual({
    ok: false,
    newer: true,
    problem: "This marketplace needs a newer Matter",
  });
  expect(parseMarketplaceManifest(JSON.stringify({ name: "x", version: "1" })).ok).toBe(false);
});

const COMMIT = "a".repeat(40);
const TREE = "b".repeat(40);

test("a list's entries are URLs or pins, freely mixed, each read on its own", () => {
  const quarks = [
    "https://example.com/a.git",
    { url: "https://example.com/b.git", commit: COMMIT, tree: TREE, kit: "2026.11.21.22" },
    { url: "https://example.com/c.git", commit: COMMIT, tree: TREE, path: "quarks/c", later: 1 },
    "not a url",
  ];
  expect(parseMarketplaceManifest(JSON.stringify({ name: "List", quarks }))).toEqual({
    ok: true,
    value: {
      name: "List",
      quarks: [
        { kind: "url", url: "https://example.com/a.git" },
        {
          kind: "pin",
          url: "https://example.com/b.git",
          commit: COMMIT,
          tree: TREE,
          kit: "2026.11.21.22",
        },
        {
          kind: "pin",
          url: "https://example.com/c.git",
          commit: COMMIT,
          tree: TREE,
          path: "quarks/c",
        },
        { kind: "url", url: "not a url" },
      ],
    },
  });
  const many = Array.from({ length: MARKETPLACE_LIMITS.listed + 1 }, (_, i) => `/r/${i}.git`);
  expect(parseMarketplaceManifest(JSON.stringify({ name: "x", quarks: many })).ok).toBe(false);
});

test("an object without both commit and tree is refused, and a shape this Matter can't read is its own row", () => {
  const parsed = parseMarketplaceManifest(
    JSON.stringify({
      name: "x",
      quarks: [
        { url: "https://example.com/a.git" },
        { url: "https://example.com/b.git", commit: COMMIT },
        { url: "https://example.com/c.git", commit: "main", tree: TREE },
        1,
        ["https://example.com/d.git"],
      ],
    }),
  );
  expect(parsed).toMatchObject({
    ok: true,
    value: {
      quarks: [
        { kind: "refused", url: "https://example.com/a.git" },
        { kind: "refused", url: "https://example.com/b.git" },
        { kind: "refused", url: "https://example.com/c.git" },
        { kind: "unknown" },
        { kind: "unknown" },
      ],
    },
  });
  if (!parsed.ok) return;
  expect(parsed.value.quarks?.[0]).toEqual({
    kind: "refused",
    url: "https://example.com/a.git",
    problem: "A pinned entry names both its commit and its tree",
  });
});
