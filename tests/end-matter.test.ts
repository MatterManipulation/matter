import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { expect, test } from "vitest";
import type { Handoff } from "../src/contract/desk.ts";
import { endMatter, QUIT_STALLED_MS, quitOwner } from "../src/shell/end-matter.ts";
import type { ServerEnd } from "../src/shell/server-child.ts";
import { tempFolder } from "./temp-folder.ts";

/** What Matter did as it ended, in order, and the system's answer to an open. */
function ending(answer = "", answered: Promise<void> = Promise.resolve()) {
  const did: string[] = [];
  const logged: string[] = [];
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let shown!: () => void;
  // Settles as the box shows.
  const told = new Promise<void>((resolve) => {
    shown = resolve;
  });
  return {
    finished,
    told,
    did,
    logged,
    effects: {
      open: (file: string) =>
        Effect.sync(() => {
          did.push(`open ${file}`);
          return answer;
        }),
      log: (line: string) =>
        Effect.sync(() => {
          logged.push(line);
          // Up to its account, which follows ": ", past a drive's own colon.
          did.push(`log ${line.slice(0, line.indexOf(": "))}`);
        }),
      // The box, answered when `answered` settles.
      tell: (title: string, message: string) => {
        did.push(`tell ${title}: ${message}`);
        shown();
        return answered;
      },
      relaunch: () => did.push("relaunch"),
      quit: () => {
        did.push("quit");
        finish();
      },
    },
  };
}

/** The server's exit once its stop settled in order, and one at its own bound. */
const IN_ORDER: ServerEnd = { how: "exited with code 0", inOrder: true, printed: "" };
const AT_BOUND: ServerEnd = { how: "exited with code 1", inOrder: false, printed: "" };
const stopped = (end: ServerEnd) => Effect.succeed(end);

/** Install's installer on disk, handed off with the size and sha256 it was reviewed with. */
async function reviewed(): Promise<Handoff> {
  const file = join(await tempFolder("installer"), "Matter-2026.11.08.20.dmg");
  const bytes = Buffer.from("the installer Install reviewed");
  await writeFile(file, bytes);
  return {
    file,
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

test("Install's installer opens once every step has settled, checked once more, the last thing before Matter quits", async () => {
  const { did, effects } = ending();
  const handoff = await reviewed();
  let settle = () => {};
  const draining = new Promise<void>((resolve) => {
    settle = resolve;
  });
  const ended = Effect.runPromise(
    endMatter(
      stopped(IN_ORDER),
      [Effect.promise(() => draining), Effect.die(new Error("one owner failed"))],
      () => handoff,
      effects,
    ),
  );
  await new Promise((resolve) => setImmediate(resolve));
  expect(did).toEqual([]);
  settle();
  await ended;
  expect(did).toEqual([`open ${handoff.file}`, "quit"]);
});

test("an installer that changed while Matter ended isn't opened: the person is told, and Matter opens again", async () => {
  const { did, effects, logged } = ending();
  const handoff = await reviewed();
  // Changed after it was reviewed, while the owners drain.
  const drain = Effect.promise(() => writeFile(handoff.file, "another installer"));
  await Effect.runPromise(endMatter(stopped(IN_ORDER), [drain], () => handoff, effects));
  expect(logged.join("\n")).toMatch(/bytes|sha256/);
  expect(did).toEqual([
    `log Opening ${handoff.file} failed`,
    "tell Matter update: The update Matter downloaded isn't one it can trust",
    "relaunch",
    "quit",
  ]);
});

test("an installer the system won't open is said plainly and its system diagnosis is logged", async () => {
  const { did, effects, logged } = ending("Failed to open path");
  const handoff = await reviewed();
  await Effect.runPromise(endMatter(stopped(IN_ORDER), [], () => handoff, effects));
  expect(logged.join("\n")).toContain("Failed to open path");
  expect(did).toEqual([
    `open ${handoff.file}`,
    `log Opening ${handoff.file} failed`,
    "tell Matter update: Matter couldn't open the new version's installer.",
    "relaunch",
    "quit",
  ]);
});

test("the box saying an installer didn't open is answered before Matter opens again and quits", async () => {
  let answer = () => {};
  const { did, effects, told } = ending(
    "Failed to open path",
    new Promise<void>((resolve) => {
      answer = resolve;
    }),
  );
  const handoff = await reviewed();
  const ended = Effect.runPromise(endMatter(stopped(IN_ORDER), [], () => handoff, effects));
  await told;
  expect(did.at(-1)).toBe("tell Matter update: Matter couldn't open the new version's installer.");
  answer();
  await ended;
  expect(did.slice(-2)).toEqual(["relaunch", "quit"]);
});

test("a box that couldn't show still lets Matter open again and quit", async () => {
  const failed = Promise.reject(new Error("no display"));
  // Handled here too, as the box rejects before Matter reaches it.
  failed.catch(() => {});
  const { did, effects } = ending("Failed to open path", failed);
  const handoff = await reviewed();
  await Effect.runPromise(endMatter(stopped(IN_ORDER), [], () => handoff, effects));
  expect(did.slice(-3)).toEqual([
    "tell Matter update: Matter couldn't open the new version's installer.",
    "relaunch",
    "quit",
  ]);
});

test("with no Install, Matter just quits once its steps settle", async () => {
  const { did, effects } = ending();
  await Effect.runPromise(endMatter(stopped(IN_ORDER), [Effect.void], () => undefined, effects));
  expect(did).toEqual(["quit"]);
});

test("an installer isn't opened when the server's stop didn't settle in order: the log says why, and Matter quits", async () => {
  const { did, effects, logged } = ending();
  const handoff = await reviewed();
  await Effect.runPromise(endMatter(stopped(AT_BOUND), [Effect.void], () => handoff, effects));
  expect(logged.join("\n")).toContain("exited with code 1 before its stop settled");
  expect(did).toEqual([`log Install's installer ${handoff.file} wasn't opened`, "quit"]);
});

/** Matter's one way out on the test's clock: its server's stop held until
 * `settle` (its exit in order), then the shell's disposal, each step said in
 * `did` as it begins and ends, its windows' hiding and its server's group
 * ended too, and how many quits began. */
const owner = (did: string[], effects: ReturnType<typeof ending>["effects"]) =>
  Effect.gen(function* () {
    const exited = yield* Deferred.make<ServerEnd>();
    let began = 0;
    const out = yield* quitOwner({
      ...effects,
      hide: () => did.push("hide"),
      exit: () => did.push("exit"),
      server: {
        stop: Effect.sync(() => did.push("server asked to stop")).pipe(
          Effect.andThen(Deferred.await(exited)),
          Effect.tap(() => Effect.sync(() => did.push("server exited"))),
        ),
        // A server too stuck to stop: its group ends, and nothing else changes.
        kill: Effect.sync(() => did.push("server's group ended")),
      },
      steps: () => {
        began += 1;
        return [Effect.sync(() => did.push("shell disposed"))];
      },
    });
    return {
      out,
      settle: () => Deferred.doneUnsafe(exited, Effect.succeed(IN_ORDER)),
      began: () => began,
    };
  });

it.effect(
  "a quit hides Matter's windows before it waits, then asks the server to stop and waits for its exit, then the shell, and opens the installer last",
  () =>
    Effect.gen(function* () {
      const { did, effects, finished } = ending();
      const { out, settle, began } = yield* owner(did, effects);
      const handoff = yield* Effect.promise(reviewed);
      expect(out.handOff(handoff)).toBe(true);
      expect(out.asked()).toBe(false);
      expect(out.quitting).toBe(true);
      // Gone at once, while the server's exit is still awaited.
      expect(did).toEqual(["hide", "server asked to stop"]);
      settle();
      yield* Effect.promise(() => finished);
      expect(did).toEqual([
        "hide",
        "server asked to stop",
        "server exited",
        "shell disposed",
        `open ${handoff.file}`,
        "quit",
      ]);
      expect(began()).toBe(1);
      // The quit its last step asks is the one that ends Matter.
      expect(out.asked()).toBe(true);
    }),
);

it.effect(
  "a Quit asked again does nothing until the quit has waited ten seconds; from then the next ends the server's group, then Matter, and opens no installer",
  () =>
    Effect.gen(function* () {
      const { did, effects, logged } = ending();
      const { out, began } = yield* owner(did, effects);
      const handoff = yield* Effect.promise(reviewed);
      expect(out.handOff(handoff)).toBe(true);
      expect(out.asked()).toBe(false);
      expect(out.asked()).toBe(false);
      yield* TestClock.adjust(QUIT_STALLED_MS - 1);
      expect(out.asked()).toBe(false);
      expect(did).toEqual(["hide", "server asked to stop"]);
      yield* TestClock.adjust(1);
      expect(out.asked()).toBe(false);
      expect(did).toEqual([
        "hide",
        "server asked to stop",
        `log Matter's quit waited ${QUIT_STALLED_MS} ms on the server's stop`,
        `log Install's installer ${handoff.file} wasn't opened`,
        "server's group ended",
        "exit",
      ]);
      expect(logged.at(-1)).toContain("ended before it stopped in order");
      expect(began()).toBe(1);
      // Ended: what Electron asks next goes through.
      expect(out.asked()).toBe(true);
    }),
);

it.effect(
  "the box never holds Matter: a Quit asked again while nobody answers it ends Matter once the quit has waited ten seconds",
  () =>
    Effect.gen(function* () {
      const { did, effects, told } = ending("Failed to open path", new Promise<void>(() => {}));
      const { out, settle } = yield* owner(did, effects);
      const handoff = yield* Effect.promise(reviewed);
      expect(out.handOff(handoff)).toBe(true);
      expect(out.asked()).toBe(false);
      settle();
      // The quit's steps ran, and the box is up, unanswered.
      yield* Effect.promise(() => told);
      expect(did).not.toContain("relaunch");
      yield* TestClock.adjust(QUIT_STALLED_MS);
      expect(out.asked()).toBe(false);
      // Where the quit stalled: the server had stopped in order, and the
      // installer's failure was already said.
      expect(did.slice(-3)).toEqual([
        `log Matter's quit waited ${QUIT_STALLED_MS} ms on the person's answer to its box`,
        "server's group ended",
        "exit",
      ]);
      expect(did).not.toContain("quit");
    }),
);

it.effect("an Apply during Quit takes no handoff, and the quit under way opens nothing", () =>
  Effect.gen(function* () {
    const { did, effects, finished } = ending();
    const { out, settle } = yield* owner(did, effects);
    expect(out.asked()).toBe(false);
    expect(out.handOff(yield* Effect.promise(reviewed))).toBe(false);
    settle();
    yield* Effect.promise(() => finished);
    expect(did).toEqual([
      "hide",
      "server asked to stop",
      "server exited",
      "shell disposed",
      "quit",
    ]);
  }),
);

it.effect("a handoff is taken once: a second never replaces the first", () =>
  Effect.gen(function* () {
    const { did, effects, finished } = ending();
    const { out, settle } = yield* owner(did, effects);
    const handoff = yield* Effect.promise(reviewed);
    expect(out.handOff(handoff)).toBe(true);
    expect(out.handOff({ ...handoff, file: "/elsewhere/Matter.dmg" })).toBe(false);
    out.asked();
    settle();
    yield* Effect.promise(() => finished);
    expect(did.slice(-2)).toEqual([`open ${handoff.file}`, "quit"]);
  }),
);

it.effect(
  "a launch while Matter quits opens Matter once the quit has ended, once however many came; before a quit it is no such ask",
  () =>
    Effect.gen(function* () {
      const { did, effects, finished } = ending();
      const { out, settle } = yield* owner(did, effects);
      // Not quitting: the window comes forward instead.
      expect(out.openAgain()).toBe(false);
      expect(out.asked()).toBe(false);
      expect(out.openAgain()).toBe(true);
      expect(out.openAgain()).toBe(true);
      // Nothing opens while the last Matter still stops.
      expect(did).toEqual(["hide", "server asked to stop"]);
      settle();
      yield* Effect.promise(() => finished);
      expect(did).toEqual([
        "hide",
        "server asked to stop",
        "server exited",
        "shell disposed",
        "relaunch",
        "quit",
      ]);
    }),
);

it.effect("a launch while a quit that stalled is ended opens Matter after it", () =>
  Effect.gen(function* () {
    const { did, effects } = ending();
    const { out } = yield* owner(did, effects);
    expect(out.asked()).toBe(false);
    expect(out.openAgain()).toBe(true);
    yield* TestClock.adjust(QUIT_STALLED_MS);
    expect(out.asked()).toBe(false);
    expect(did.slice(-3)).toEqual(["server's group ended", "relaunch", "exit"]);
  }),
);

it.effect("a launch while Install's quit runs opens nothing over the installer it opens", () =>
  Effect.gen(function* () {
    const { did, effects, finished, logged } = ending();
    const { out, settle } = yield* owner(did, effects);
    const handoff = yield* Effect.promise(reviewed);
    expect(out.handOff(handoff)).toBe(true);
    expect(out.asked()).toBe(false);
    expect(out.openAgain()).toBe(true);
    settle();
    yield* Effect.promise(() => finished);
    expect(did.slice(-3)).toEqual([
      `open ${handoff.file}`,
      "log A launch as Matter quit for Install opens no Matter",
      "quit",
    ]);
    expect(did).not.toContain("relaunch");
    expect(logged.at(-1)).toContain("it opens the installer instead");
  }),
);

it.effect(
  "launches that come once the quit's last step ran, before Matter is gone, open one Matter",
  () =>
    Effect.gen(function* () {
      const { did, effects, finished } = ending();
      const { out, settle } = yield* owner(did, effects);
      expect(out.asked()).toBe(false);
      settle();
      yield* Effect.promise(() => finished);
      expect(out.openAgain()).toBe(true);
      expect(out.openAgain()).toBe(true);
      expect(did.filter((each) => each === "relaunch")).toEqual(["relaunch"]);
    }),
);
