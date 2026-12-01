import { expect, test } from "vitest";
import { failedThere } from "../src/renderer/failed-there.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";

const STUDIO = () => "studio";

test("a failure nobody declared, from another computer, names that computer", () => {
  expect(failedThere(STUDIO)({ [IPC_FAILURE]: true, message: "Matter couldn't do that" })).toEqual({
    [IPC_FAILURE]: true,
    code: "UNEXPECTED",
    message: "Something went wrong on studio.",
  });
  expect(
    failedThere(STUDIO)({
      [IPC_FAILURE]: true,
      code: "UNEXPECTED",
      message: "Something went wrong.",
      detail: { mayHaveRun: true },
    }),
  ).toEqual({
    [IPC_FAILURE]: true,
    code: "UNEXPECTED",
    message: "Something went wrong on studio.",
    detail: { mayHaveRun: true },
  });
});

test("a coded failure from another computer keeps its own words, and what isn't a failure passes as it is", () => {
  const coded = {
    [IPC_FAILURE]: true as const,
    code: "FOLDER_MISSING",
    message: "That folder isn't there.",
    guidance: "Go up, or type another path.",
  };
  expect(failedThere(STUDIO)(coded)).toEqual(coded);
  const thrown = new Error("socket");
  expect(failedThere(STUDIO)(thrown)).toBe(thrown);
});
