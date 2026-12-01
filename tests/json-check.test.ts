import { expect, test } from "vitest";
import { JsonCheck, SCHEMAS_HELD } from "../src/quark-host/json-check.ts";

test("a schema updated under the same $id checks by what it says now", () => {
  const check = new JsonCheck();
  const before = {
    $id: "https://example.invalid/input",
    type: "object",
    properties: { name: { type: "string" } },
    additionalProperties: false,
  };
  const after = { ...before, properties: { title: { type: "string" } } };
  expect(check.problem(before, { name: "a" }, "input")).toBeUndefined();
  expect(check.problem(after, { title: "a" }, "input")).toBeUndefined();
  expect(check.problem(after, { name: "a" }, "input")).toBeDefined();
});

test("a check holds at most SCHEMAS_HELD compiled schemas, and checks rightly past them", () => {
  const check = new JsonCheck();
  const schemaOf = (n: number) => ({ type: "object", required: [`field${n}`] });
  for (let n = 0; n < 2 * SCHEMAS_HELD + 1; n++)
    expect(check.problem(schemaOf(n), { [`field${n}`]: 1 }, "input")).toBeUndefined();
  expect(check.held).toBeLessThanOrEqual(SCHEMAS_HELD);
  expect(check.problem(schemaOf(0), {}, "input")).toBe(
    "input must have required property 'field0'",
  );
});
