import { expect, test } from "vitest";
import { decodeDraftHandoff } from "../src/sdk/draft-handoff-schema.ts";

test("a window can hand fifty passages and images to a draft, with per-item byte checks", () => {
  const passage = { title: "Note", text: "Words" };
  const image = { name: "shot.png", bytes: new Uint8Array([1]) };
  const draft = { items: Array(50).fill(passage), images: Array(50).fill(image) };
  const decoded = decodeDraftHandoff(draft);
  expect(decoded.items).toEqual(draft.items);
  expect(decoded.images).toEqual(draft.images);
  for (const value of [
    { ...draft, items: [...draft.items, passage] },
    { ...draft, images: [...draft.images, image] },
    { items: [{ ...passage, text: "🌍".repeat(10_241) }] },
    { items: [], images: [{ ...image, bytes: new Uint8Array(32 * 1024 * 1024 + 1) }] },
  ])
    expect(() => decodeDraftHandoff(value)).toThrow(
      expect.objectContaining({ code: "INVALID_INPUT" }),
    );
});
