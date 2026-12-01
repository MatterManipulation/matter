// The shell's side of the server's process: a start that failed, as the
// shell says it and counts it.
import { resolve } from "node:path";
import * as Effect from "effect/Effect";
import { expect, test } from "vitest";
import { HomeInUse } from "../src/home/home-lock.ts";
import { matterFailure } from "../src/sdk/coded-error.ts";
import {
  failedStart,
  forkServer,
  ServerStopped,
  stoppedWorking,
} from "../src/shell/server-child.ts";
import { testStart } from "./main-owners.ts";
import { tempFolder } from "./temp-folder.ts";

/** What the shell did about a failed start, in order, and what it logged;
 * `answer` closes its box as the person would. */
function shell() {
  const did: string[] = [];
  const logged: string[] = [];
  const box = Promise.withResolvers<void>();
  return {
    did,
    logged,
    answer: async () => {
      box.resolve();
      await box.promise;
      await Promise.resolve();
    },
    effects: {
      failed: () => void did.push("failed try"),
      log: (line: string, detail?: string) => {
        logged.push([line, detail].filter(Boolean).join("\n"));
        did.push("log");
      },
      tell: (title: string, message: string) => {
        did.push(`tell ${title}: ${message}`);
        return box.promise;
      },
      quit: () => void did.push("quit"),
      quitting: () => did.includes("quit asked from outside"),
    },
  };
}

class QuarkStoreUnreadable extends matterFailure<QuarkStoreUnreadable>()("STORE_UNREADABLE", {
  message: "Matter couldn't read a file it starts with.",
  guidance: "Restore it from a backup.",
}) {}

test.each([
  ["reopen", ["failed try", "log", "hide", "ask", "relaunch", "quit"]],
  ["quit", ["failed try", "log", "hide", "ask", "quit"]],
] as const)(
  "a server that stops once it listened counts as a failed try before the box, which the person then answers with %s",
  async (answer, did) => {
    const done: string[] = [];
    await stoppedWorking(
      { how: "exited with 1", printed: "", inOrder: false },
      {
        failed: () => void done.push("failed try"),
        log: () => void done.push("log"),
        hide: () => void done.push("hide"),
        ask: async () => {
          done.push("ask");
          return answer;
        },
        relaunch: () => void done.push("relaunch"),
        quit: () => void done.push("quit"),
      },
    );
    expect(done).toEqual(did);
  },
);

test("a home another Matter holds is said in the box and spends no try of the version", async () => {
  const { did, effects, answer } = shell();
  const refused = new HomeInUse({ home: "/a/home" });
  failedStart(refused, effects);
  // The box waits for the person without holding Matter: it quits once answered.
  expect(did).not.toContain("quit");
  await answer();
  expect(did).toEqual([
    "log",
    `tell Matter couldn't start: ${refused.message}\n\n${refused.guidance}`,
    "quit",
  ]);
});

test("a failed try of an update says Matter opens again by itself, not to open it", async () => {
  const { did, effects, answer } = shell();
  const stopped = new ServerStopped({ how: "was ended by SIGKILL", report: "" });
  failedStart(stopped, { ...effects, trying: "2026.11.30.01" });
  await answer();
  expect(did).toEqual([
    "failed try",
    "log",
    "tell Matter couldn't start: Matter's server stopped as Matter started.\n\nThis is Matter 2026.11.30.01, an update, and it didn't start. Matter opens again by itself when you close this.",
    "quit",
  ]);
  expect(did.join("\n")).not.toContain("Open Matter again");
});

test("a home another Matter holds keeps its own words in a try too: that start opens nothing again", async () => {
  const { did, effects, answer } = shell();
  const refused = new HomeInUse({ home: "/a/home" });
  failedStart(refused, { ...effects, trying: "2026.11.30.01" });
  await answer();
  expect(did).toContain(`tell Matter couldn't start: ${refused.message}\n\n${refused.guidance}`);
});

test("answering the box asks no quit of its own once a quit is already under way", async () => {
  const { did, effects, answer } = shell();
  failedStart(new QuarkStoreUnreadable({}), effects);
  // A quit asked from outside while the box waited, still draining.
  did.push("quit asked from outside");
  await answer();
  expect(did.filter((step) => step === "quit")).toEqual([]);
});

test("any other failed start is a failed try of the version it runs", async () => {
  const { did, effects, answer } = shell();
  failedStart(new QuarkStoreUnreadable({}), effects);
  await answer();
  expect(did).toEqual([
    "failed try",
    "log",
    "tell Matter couldn't start: Matter couldn't read a file it starts with.\n\nRestore it from a backup.",
    "quit",
  ]);
});

test("a server that exits before it answers is a failed start said with how it ended, what it wrote in the log alone", async () => {
  const server = forkServer({
    entry: resolve("tests/fixtures/server-exits.mjs"),
    node: process.execPath,
    values: testStart(await tempFolder("server-exits"), resolve(".")),
  });
  const error = await Effect.runPromise(Effect.flip(server.listening));
  const { did, effects, logged, answer } = shell();
  failedStart(error, effects);
  await answer();
  expect(did).toEqual([
    "failed try",
    "log",
    "tell Matter couldn't start: Matter's server stopped as Matter started.\n\nIt exited with code 3. Open Matter again. If it stops again, Matter's log has what it wrote.",
    "quit",
  ]);
  expect(logged.join("\n")).toContain("what the server last wrote");
  expect(await Effect.runPromise(server.exited)).toEqual({
    how: "exited with code 3",
    inOrder: false,
    printed: "what the server last wrote",
  });
});
