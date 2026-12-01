import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { answerSchema } from "../src/sdk/agent-questions-schema.ts";
import { contextItemSchema } from "../src/sdk/context-items-schema.ts";

const decodeLink = Schema.decodeUnknownSync(contextItemSchema, { onExcessProperty: "error" });
test("context URLs preserve historical spelling and remove parser-ignored whitespace", () => {
  expect(decodeLink({ kind: "link", url: " https://exa\tmple.com/a\nb\rc " })).toEqual({
    kind: "link",
    url: "https://example.com/abc",
  });
  for (const url of ["https:example.com", "https:/example.com"])
    expect(() => decodeLink({ kind: "link", url })).toThrow();
});
test("URI answers remove parser-ignored whitespace without normalizing spelling", () => {
  const schema = answerSchema([
    { key: "url", title: "URL", required: true, kind: "text", format: "uri" },
  ]);
  expect(Schema.decodeUnknownSync(schema)({ url: " HTTPS://EXAMPLE.com/a\nb " })).toEqual({
    url: "HTTPS://EXAMPLE.com/ab",
  });
});
