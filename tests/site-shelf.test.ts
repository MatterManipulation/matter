import { expect, test } from "vitest";
import { installRequest, shelfOf } from "../site/marketplace.ts";

const pin = {
  url: "https://github.com/MatterManipulation/quark-draw.git",
  repository: "quark-draw",
  commit: "a".repeat(40),
  tree: "b".repeat(40),
  kit: "2026.11.21.22",
  archive: {
    url: `https://mattermanipulation.com/marketplace/archives/quark-draw/${"a".repeat(40)}.tar.gz`,
    size: 1,
    sha256: "d".repeat(64),
  },
  summary: { id: "draw", title: "Draw", version: "0.1.1", summary: "Boards." },
  readme: false,
  screenshots: 0,
};
const listing = (quarks: unknown[]) => ({
  version: 1,
  name: "Matter",
  commit: "c".repeat(40),
  issued: 1,
  quarks,
});

test("the Quarks page copies Matter's own address of each repository, never one the listing wrote", () => {
  const shelf = shelfOf(
    listing([{ ...pin, url: "https://example.com/elsewhere.git", repository: "quark-other" }, pin]),
  );
  expect(shelf).toEqual({
    ok: true,
    quarks: [{ url: pin.url, title: "Draw", summary: "Boards." }],
  });
  if (!shelf.ok || !shelf.quarks[0]) throw new Error("No quark");
  expect(installRequest(shelf.quarks[0])).toBe(
    `Install the "Draw" quark from Matter's official marketplace: ${pin.url}, repository root.`,
  );
});

test("an icon that isn't base64 alone is no icon on the page", () => {
  const icon = 'data:image/svg+xml;base64,AAAA") ; background: url("x';
  expect(shelfOf(listing([{ ...pin, summary: { ...pin.summary, icon } }]))).toEqual({
    ok: true,
    quarks: [],
  });
});
