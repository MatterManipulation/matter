import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { CONTEXT_LIMITS } from "../src/sdk/context-items.ts";
import { contextItemSchema } from "../src/sdk/context-items-schema.ts";

describe("what a message carries beside its words", () => {
  it("takes a file, a link and text", () => {
    for (const item of [
      { kind: "file", path: "/docs/lease.pdf" },
      { kind: "link", url: "https://example.org/rights" },
      { kind: "text", title: "Totals", text: "Rent: 1,200" },
    ])
      expect(
        Result.isSuccess(
          Schema.decodeUnknownResult(contextItemSchema, { onExcessProperty: "error" })(item),
        ),
      ).toBe(true);
  });

  it("refuses links that aren't the web's", () => {
    for (const url of ["file:///etc/passwd", "javascript:alert(1)"])
      expect(
        Result.isSuccess(
          Schema.decodeUnknownResult(contextItemSchema, { onExcessProperty: "error" })({
            kind: "link",
            url,
          }),
        ),
      ).toBe(false);
  });

  it("refuses text over the agent answer's size", () => {
    const big = "x".repeat(CONTEXT_LIMITS.textBytes + 1);
    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(contextItemSchema, { onExcessProperty: "error" })({
          kind: "text",
          title: "Big",
          text: big,
        }),
      ),
    ).toBe(false);
  });
});

it("a link is kept without the space around it", () => {
  expect(
    Schema.decodeUnknownSync(contextItemSchema, { onExcessProperty: "error" })({
      kind: "link",
      url: " https://example.com ",
    }),
  ).toEqual({ kind: "link", url: "https://example.com" });
});
