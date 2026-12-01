import { value } from "linked-kit-probe";
import { expect, test } from "vitest";

test("imports the package currently linked by the kit", () => {
  expect(value).toBe(process.env.LINKED_KIT_VALUE);
});
