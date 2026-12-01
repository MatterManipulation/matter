// What a quark's window shows of a refusal from Matter's client: `problemOf`
// from `@matter/sdk`, the one Matter's own page uses, keeps a coded
// refusal's code, words and guidance, as main's bridge rejects with one and
// as a client outside Matter does; anything else is its message alone.
import { expect, test } from "vitest";
import { matterFailure } from "../src/sdk/coded-error.ts";
import { problemOf } from "../src/sdk/index.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";

class Elsewhere extends matterFailure<Elsewhere>()("NOT_IN_MATTER", {
  message: "This needs Matter.",
  guidance: "Open the quark in Matter for this.",
}) {}

test("a refusal main's bridge rejects with keeps its code and guidance", () => {
  const rejected = {
    [IPC_FAILURE]: true,
    code: "ON_THE_COMPUTER",
    message: "Only studio's own window can save a file there.",
    guidance: "Save it at studio.",
  };
  expect(problemOf(rejected)).toEqual({
    code: "ON_THE_COMPUTER",
    message: "Only studio's own window can save a file there.",
    guidance: "Save it at studio.",
  });
});

test("a coded failure keeps its code and guidance", () => {
  expect(problemOf(new Elsewhere())).toMatchObject({
    code: "NOT_IN_MATTER",
    message: "This needs Matter.",
    guidance: "Open the quark in Matter for this.",
  });
});

test("anything else is its message alone", () => {
  expect(problemOf(new Error("The chooser closed."))).toEqual({ message: "The chooser closed." });
});

test("a plain object with words, as a stand-in client rejects with, reads as its words and keeps its code", () => {
  expect(
    problemOf({ code: "CHOOSER_UNAVAILABLE", message: "No chooser.", guidance: "Type it." }),
  ).toEqual({
    code: "CHOOSER_UNAVAILABLE",
    message: "No chooser.",
    guidance: "Type it.",
  });
  expect(problemOf({ message: "No chooser.", code: 7 })).toEqual({ message: "No chooser." });
});

test("anything with no words of its own reads as one plain sentence, never an object or undefined", () => {
  for (const given of [{ code: "X" }, {}, undefined, null, 42])
    expect(problemOf(given)).toEqual({ message: "That didn't work." });
});

test("a thrown string is its own words", () => {
  expect(problemOf("The folder is gone.")).toEqual({ message: "The folder is gone." });
});
