import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { attachedContent, checkedParts } from "../src/quark-host/call-parts.ts";

const quark = { manifest: { gluons: {} } } as never;
const images = Array.from({ length: 64 }, () => ({
  image: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64"),
  mimeType: "image/png",
}));

test("a write's parts too many to pass say the write ran, so its caller checks before retrying", () => {
  expect(() => checkedParts(images, quark, "write")).toThrow(
    expect.objectContaining({ code: "RESULT_TOO_LARGE", detail: { effect: "write" } }),
  );
});

test("too many images or gluons say how many came and how many pass, never a size", () => {
  const said = (parts: unknown) => {
    try {
      checkedParts(parts, { manifest: { gluons: { note: {} } } } as never);
    } catch (error) {
      return (error as Error).message;
    }
    return "passed";
  };
  const gluons = Array.from({ length: 11 }, (_, n) => ({ gluon: { kind: "note", id: `n${n}` } }));
  expect(said(images.slice(0, 8))).toBe("passed");
  expect(said(images.slice(0, 9))).toMatch(/\b9 images\b.*\b8\b/);
  expect(said(gluons.slice(0, 10))).toBe("passed");
  expect(said(gluons)).toMatch(/\b11 gluons\b.*\b10\b/);
  expect(said(images.slice(0, 9)) + said(gluons)).not.toMatch(/\bKB\b/);
});

it.effect(
  "a write's parts that fit as they came but not as the agent reads them say the write ran",
  () =>
    Effect.gen(function* () {
      const parts = [
        { text: "x".repeat(4_192_304) },
        ...Array.from({ length: 99 }, () => ({ text: "" })),
      ];
      expect(
        yield* Effect.flip(
          attachedContent(
            parts,
            { manifest: { gluons: {} }, installation: "i" } as never,
            () => Effect.succeed({}),
            "write",
          ),
        ),
      ).toMatchObject({ code: "RESULT_TOO_LARGE", detail: { effect: "write" } });
    }),
);
