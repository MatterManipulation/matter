import * as Schema from "effect/Schema";

/** An object with no keys: what a tool that takes nothing takes, and the
 * answer to a question that asks nothing. `Schema.Struct({})` alone is
 * TypeScript's `{}`, which fits a text, an array and any keys at all, even
 * decoded strictly. */
export const noFields = Schema.Struct({}).check(
  Schema.makeFilter(
    (value) =>
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0,
    { message: "Expected no fields" },
  ),
);
