import { join } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { readSourceText } from "../src/installer/sources.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { tempFolder } from "./temp-folder.ts";

test("a missing selected folder gives people a next step and keeps the path in its report", async () => {
  const folder = join(await tempFolder("missing-picker"), "gone");
  const error = await Effect.runPromise(readSourceText(folder)).catch((cause: unknown) => cause);
  const problem = problemOf(error);
  expect(problem.code).toBe("NO_SUCH_FOLDER");
  expect(problem.message).toBe("The chosen folder is unavailable.");
  expect(problem.guidance).toBe("Choose again.");
  expect(problem.report).toContain(folder);
  expect(error).toMatchObject({ agentGuidance: expect.stringContaining("absolute path") });
});
