import { expect, test } from "vitest";
import { firstOpenGreeting } from "../src/sdk/first-open-greeting.ts";
import { personLine } from "../src/sdk/person.ts";

const WORK = { name: "Ada", work: "architect at a small studio", codes: false };

test("someone who said what they do gets offers for it, with what they said", () => {
  const greeting = firstOpenGreeting(WORK);
  expect(greeting).toMatch(/offer three quarks for what they do/);
  expect(greeting.endsWith(`\n\n${personLine(WORK)}`)).toBe(true);
});

test.each([
  ["said nothing", {}],
  ["gave only a name", { name: "Ada" }],
  ["gave a name and whether they write code", { name: "Ada", codes: true }],
])("someone who %s isn't asked what they do, and is told what they can do", (_who, person) => {
  const greeting = firstOpenGreeting(person);
  expect(greeting).not.toMatch(/ask what they do/);
  expect(greeting).not.toMatch(/offer three quarks/);
  expect(greeting).toMatch(/they can ask you for one in their own words/);
  // Whatever they did say still goes with it, a name to greet them by included.
  const line = personLine(person);
  if (line) expect(greeting.endsWith(`\n\n${line}`)).toBe(true);
});
