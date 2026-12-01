import { expect, test } from "vitest";
import { sameSource } from "../src/renderer/same-source.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { QuarkSourceView } from "../src/sdk/desktop.ts";

const GIT: QuarkSourceView = {
  kind: "git",
  url: "https://example.org/quarks.git",
  ref: "main",
  path: "board",
  commit: "a".repeat(40),
  tree: "b".repeat(40),
};
type Installed = Pick<
  QuarkDescriptor,
  "installation" | "manifest" | "source" | "revision" | "rebuild" | "error"
>;
const installed = (
  installation: string,
  source: QuarkSourceView,
  id = "board",
  more: Partial<Installed> = {},
) => ({ installation, manifest: { id }, source, revision: "r1", ...more }) as Installed;

test("two installations from Git are the same source at the same address, folder, commit and tree", () => {
  const mac = installed("board-mac", GIT);
  expect(sameSource(mac, installed("board-studio", { ...GIT, ref: "release" }))).toBe(true);
  for (const other of [
    { ...GIT, url: "https://example.org/fork.git" },
    { ...GIT, path: "other" },
    { ...GIT, commit: "c".repeat(40) },
    { ...GIT, tree: "d".repeat(40) },
  ])
    expect(sameSource(mac, installed("board-studio", other))).toBe(false);
  expect(sameSource(mac, installed("board-studio", GIT, "draw"))).toBe(false);
});

test("a folder is the same source as its own installation alone", () => {
  const folder = { kind: "folder", path: "/quarks/board" } as const;
  expect(sameSource(installed("board-mac", folder), installed("board-mac", folder))).toBe(true);
  expect(sameSource(installed("board-mac", folder), installed("board-studio", folder))).toBe(false);
});

test("two copies of a quark Matter comes with are the same source while both are its current package", () => {
  const shipped = { kind: "matter" } as const;
  const mac = installed("code-mac", shipped, "code", { revision: "hash-of-this-build" });
  const studio = (more: Partial<Installed> = {}) =>
    installed("code-studio", shipped, "code", { revision: "hash-of-this-build", ...more });
  expect(sameSource(mac, studio())).toBe(true);
  // A copy whose update to this Matter's package failed is the one before it.
  expect(sameSource(mac, studio({ revision: "hash-of-the-last-build" }))).toBe(false);
  expect(sameSource(mac, studio({ rebuild: {} }))).toBe(false);
  expect(sameSource(mac, studio({ error: "Its package can't be read" }))).toBe(false);
});
