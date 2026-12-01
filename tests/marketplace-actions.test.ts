import { expect, test } from "vitest";
import { marketplaceActions as on } from "../src/renderer/marketplace-actions.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { entry, installed, marketplace } from "./marketplace-window-fixture.ts";

type Args = Parameters<typeof on>;
/** The actions on a Linux computer, where the fixture's quark runs. */
const marketplaceActions = (market: Args[0], listed: Args[1], own: Args[2]) =>
  on(market, listed, own, "linux");

test("a quark made for other systems offers nothing to install, and one installed stays", () => {
  const macOnly = { ...entry, quark: { ...entry.quark, platforms: ["macos" as const] } };
  expect(on(marketplace, macOnly, [], "linux")).toEqual({ kind: "elsewhere" });
  expect(on(marketplace, macOnly, [], "darwin")).toEqual({ kind: "install" });
  // Its newer version dropped this system: what is installed opens, with no update.
  if (installed.source.kind !== "git") throw new Error("The fixture installs from Git");
  const older = { ...installed, source: { ...installed.source, tree: "c".repeat(40) } };
  expect(on(marketplace, macOnly, [older], "win32")).toEqual({
    kind: "installed",
    installed: older,
  });
});

test("a quark written for a newer kit than this Matter's offers neither an install nor an update", () => {
  const newer = { ...entry, quark: { ...entry.quark, kit: "2999.01.01.00" } };
  expect(marketplaceActions(marketplace, newer, [])).toEqual({ kind: "newer" });
  if (installed.source.kind !== "git") throw new Error("The fixture installs from Git");
  const older = { ...installed, source: { ...installed.source, tree: "c".repeat(40) } };
  expect(marketplaceActions(marketplace, newer, [older])).toEqual({
    kind: "newer",
    installed: older,
  });
  // Written for this kit, or an older one, it installs and updates.
  const current = { ...entry, quark: { ...entry.quark, kit: KIT } };
  expect(marketplaceActions(marketplace, current, [older])).toEqual({
    kind: "update",
    installed: older,
  });
  const old = { ...entry, quark: { ...entry.quark, kit: "2026.01.01.00" } };
  expect(marketplaceActions(marketplace, old, [])).toEqual({ kind: "install" });
});

test("an installed source opens, and only a changed folder offers an update", () => {
  expect(marketplaceActions(marketplace, entry, [])).toEqual({ kind: "install" });
  expect(marketplaceActions(marketplace, entry, [installed])).toEqual({
    kind: "installed",
    installed,
  });
  // Installed from an older version of the folder the marketplace lists now.
  if (installed.source.kind !== "git") throw new Error("The fixture installs from Git");
  const updated = { ...installed, source: { ...installed.source, tree: "c".repeat(40) } };
  expect(marketplaceActions(marketplace, entry, [updated])).toEqual({
    kind: "update",
    installed: updated,
  });
});

test("the quark installed under the listed ID is the one it opens, not one its folder held before", () => {
  const before = { ...installed, id: "old-pdf", title: "Old PDF" };
  expect(marketplaceActions(marketplace, entry, [before, installed])).toEqual({
    kind: "installed",
    installed,
  });
  expect(marketplaceActions(marketplace, entry, [before])).toEqual({ kind: "install" });
});

test("a taken ID blocks installation", () => {
  for (const source of [
    { kind: "folder" as const, path: "/work/pdf" },
    {
      kind: "git" as const,
      url: "https://example.org/other.git",
      ref: "main",
      commit: "a",
      tree: "a",
    },
    {
      kind: "git" as const,
      url: marketplace.url,
      path: "other",
      ref: "main",
      commit: "a",
      tree: "a",
    },
  ]) {
    const other = { ...installed, source };
    expect(marketplaceActions(marketplace, entry, [other])).toEqual({
      kind: "conflict",
      installed: other,
    });
  }
});

test("a root quark is not the folder of the same name", () => {
  const root = { ...entry, folder: undefined };
  expect(marketplaceActions(marketplace, root, [installed])).toEqual({
    kind: "conflict",
    installed,
  });
});

test("an unread or failed source and a broken entry cannot offer an install", () => {
  for (const read of [
    { state: "unread" as const },
    { state: "reading" as const },
    { state: "failed" as const, problem: { code: "GIT_AUTH", message: "Access refused" } },
  ]) {
    expect(marketplaceActions({ ...marketplace, read }, entry, [])).toEqual({
      kind: "unavailable",
    });
  }
  expect(
    marketplaceActions(marketplace, { folder: "pdf", problem: "Invalid manifest" }, []),
  ).toEqual({ kind: "problem", problem: "Invalid manifest" });
});

test("a changed copy is offered its original only where the original can be installed here", () => {
  const copy = {
    ...installed,
    source: {
      kind: "folder" as const,
      path: "/work/pdf",
      upstream: {
        url: marketplace.url,
        ref: "main",
        path: entry.folder ?? "",
        commit: "a".repeat(40),
        tree: "b".repeat(40),
        version: "1.0.0",
        title: "PDF",
      },
    },
  };
  expect(marketplaceActions(marketplace, entry, [copy])).toEqual({
    kind: "changed",
    installed: copy,
  });
  const macOnly = { ...entry, quark: { ...entry.quark, platforms: ["macos" as const] } };
  expect(marketplaceActions(marketplace, macOnly, [copy])).toEqual({
    kind: "installed",
    installed: copy,
  });
  const newer = { ...entry, quark: { ...entry.quark, kit: "2999.01.01.00" } };
  expect(marketplaceActions(marketplace, newer, [copy])).toEqual({
    kind: "newer",
    installed: copy,
  });
});
