import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { matterTool } from "../src/quark-host/matter-tools/table.ts";
import { matterFailure } from "../src/sdk/coded-error.ts";
import { textContent } from "../src/sdk/mcp-results.ts";
import { noFields } from "../src/sdk/no-fields.ts";

// A tool of Matter's declares every failure its Effect can fail with: one it
// doesn't list is refused by the compiler, not found in a review.

class Listed extends matterFailure<Listed>()("LISTED", { message: "Listed." }) {}
class Unlisted extends matterFailure<Unlisted>()("UNLISTED", { message: "Not listed." }) {}

const entry = {
  description: "A tool for this test.",
  input: noFields,
  annotations: { readOnlyHint: true },
};

test("a tool whose Effect can fail with a class its entry doesn't list doesn't compile", () => {
  const listed = matterTool<Listed>()({
    ...entry,
    run: () => Effect.fail(new Listed()),
  });
  const unlisted = matterTool<Listed>()({
    ...entry,
    // This negative type probe deliberately returns a failure the tool doesn't list.
    // @ts-expect-error: Unlisted isn't one of the failures this tool declares.
    // @effect-diagnostics-next-line missingEffectError:off
    run: () => Effect.fail(new Unlisted()),
  });
  const answers = matterTool<never>()({
    ...entry,
    run: () => Effect.succeed(textContent("Done.")),
  });
  expect([listed, unlisted, answers].map((tool) => tool.description)).toEqual([
    entry.description,
    entry.description,
    entry.description,
  ]);
});
