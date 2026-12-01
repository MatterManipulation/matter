import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Stream from "effect/Stream";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  brokenAtom,
  heard,
  latest,
  pushed,
  refusal,
  settled,
  started,
  valueOr,
} from "../src/renderer/shell/main.ts";
import { refused } from "./bridge-fixture.ts";

/** A channel whose snapshot answers when the test says, and which counts its listeners. */
function channel<T>() {
  const listeners = new Set<(value: T) => void>();
  let answer!: { resolve(value: T): void; reject(cause: unknown): void };
  return {
    pushes: {
      snapshot: () =>
        new Promise<T>((resolve, reject) => {
          answer = { resolve, reject };
        }),
      subscribe(listener: (value: T) => void) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    push: (value: T) => {
      for (const listener of listeners) listener(value);
    },
    answer: () => answer,
    listening: () => listeners.size,
  };
}

/** Lets what main said reach the atom: a turn of the event loop, no time passing. */
const settle = () => new Promise<void>((done) => setImmediate(done));

/** A fact read as its readers do: its value, `"none"` until main says one. */
function read<T>(main: ReturnType<typeof channel<T>>) {
  const fact = pushed(() => main.pushes);
  const registry = AtomRegistry.make();
  const value = valueOr(fact, "none" as const);
  return { fact, registry, value: () => registry.get(value) };
}

test("main's snapshot is the fact's first value, and each push replaces the last", async () => {
  const main = channel<string>();
  const fact = read(main);
  expect(fact.value()).toBe("none");
  main.answer().resolve("snapshot");
  await settle();
  expect(fact.value()).toBe("snapshot");
  main.push("pushed");
  await settle();
  expect(fact.value()).toBe("pushed");
});

test("a push heard before the snapshot answers shows at once, and outlasts the answer", async () => {
  const main = channel<string>();
  const fact = read(main);
  fact.value();
  main.push("pushed");
  await settle();
  expect(fact.value()).toBe("pushed");
  main.answer().resolve("stale snapshot");
  await settle();
  expect(fact.value()).toBe("pushed");
});

test("only the latest of several pushes is read: one that a newer push overtook while it waited never shows", async () => {
  const main = channel<number>();
  const { fact, registry } = read(main);
  const shown: number[] = [];
  registry.subscribe(fact, (said) => {
    if (AsyncResult.isSuccess(said)) shown.push(said.value);
  });
  main.answer().resolve(0);
  await settle();
  for (const value of [1, 2, 3]) main.push(value);
  await settle();
  expect(shown.at(-1)).toBe(3);
  expect(shown).not.toContain(2);
});

test("every reader shares one subscription, kept while nothing reads it", async () => {
  const main = channel<number>();
  const { fact, registry, value } = read(main);
  const stops = [0, 1].map(() => registry.subscribe(fact, () => {}));
  expect(main.listening()).toBe(1);
  for (const stop of stops) stop();
  await settle();
  expect(main.listening()).toBe(1);
  main.push(2);
  await settle();
  expect(value()).toBe(2);
  registry.dispose();
  expect(main.listening()).toBe(0);
});

test("a read main refused says why until a push brings the fact", async () => {
  const main = channel<string>();
  const { fact, registry, value } = read(main);
  value();
  main.answer().reject({ ...refused("Couldn't read it"), code: "UNREADABLE" });
  await settle();
  expect(refusal(registry.get(fact))).toEqual({ code: "UNREADABLE", message: "Couldn't read it" });
  expect(value()).toBe("none");
  main.push("pushed");
  await settle();
  expect(refusal(registry.get(fact))).toBeUndefined();
  expect(value()).toBe("pushed");
});

test("a read that breaks for no reason main gave reads as refused, in Matter's words for a bug, until a push brings the fact", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => logged.mockRestore());
  const main = channel<string>();
  const { fact, registry, value } = read(main);
  expect(AsyncResult.isInitial(registry.get(fact))).toBe(true);
  main.answer().reject(new Error("no handler"));
  await settle();
  expect(refusal(registry.get(fact))).toEqual({ message: "Matter couldn't do that" });
  expect(String(logged.mock.calls[0]?.[1])).toContain("no handler");
  main.push("pushed");
  await settle();
  expect(value()).toBe("pushed");
});

test("a startup fact is immediate, shared, and follows pushes", () => {
  const main = channel<string>();
  const fact = started(() => ({ ...main.pushes, snapshot: "startup" }));
  const registry = AtomRegistry.make();
  expect(registry.get(fact)).toBe("startup");
  registry.subscribe(fact, () => {});
  registry.subscribe(fact, () => {});
  expect(main.listening()).toBe(1);
  main.push("signed in");
  expect(registry.get(fact)).toBe("signed in");
  registry.dispose();
  expect(main.listening()).toBe(0);
});

const changes = (main: ReturnType<typeof channel<string>>, waiting: number) =>
  latest(
    () =>
      heard(main.pushes, waiting).pipe(
        Stream.scan(
          (): readonly string[] => [],
          (seen, said) => (Result.isSuccess(said) ? [...seen, said.success] : seen),
        ),
      ),
    undefined,
  );

test("a channel of changes says its answer first, then every change heard since the page listened", async () => {
  const main = channel<string>();
  const registry = AtomRegistry.make();
  const all = changes(main, 8);
  registry.mount(all);
  main.push("change before the answer");
  await settle();
  expect(registry.get(all)).toEqual([]);
  main.answer().resolve("answer");
  main.push("change after");
  await settle();
  expect(registry.get(all)).toEqual(["answer", "change before the answer", "change after"]);
  registry.dispose();
  expect(main.listening()).toBe(0);
});

test("a channel of changes drops none: more waiting than it holds is a bug, kept as the page's for its root to show", async () => {
  const main = channel<string>();
  const registry = AtomRegistry.make();
  const all = changes(main, 2);
  registry.mount(all);
  for (const change of ["one", "two"]) main.push(change);
  main.answer().resolve("answer");
  await settle();
  expect(registry.get(all)).toEqual(["answer", "one", "two"]);
  const slow = channel<string>();
  const held = changes(slow, 2);
  registry.mount(held);
  for (const change of ["one", "two", "three"]) slow.push(change);
  slow.answer().resolve("answer");
  await settle();
  // What it heard before the one too many stays; the bug is the page's to show.
  expect(registry.get(held)).toEqual(["answer", "one", "two"]);
  expect(String(Cause.squash(registry.get(brokenAtom) ?? Cause.empty))).toContain(
    "More than 2 changes from main wait to be read",
  );
});

test("a channel whose read breaks goes on with the changes main sends", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => logged.mockRestore());
  const main = channel<string>();
  const registry = AtomRegistry.make();
  const all = changes(main, 8);
  registry.mount(all);
  main.answer().reject(new Error("no handler"));
  main.push("change");
  await settle();
  expect(registry.get(all)).toEqual(["change"]);
});

test("a request that fails with main's refusal and a bug beside it reads as Matter's unexpected failure, never as the refusal alone, with both in one line of the log", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => logged.mockRestore());
  const request = Effect.failCause(
    Cause.combine(
      Cause.fail({ message: "The disk is full" }),
      Cause.die(new Error("release broke")),
    ),
  );
  expect(await settled(request)).toEqual({ message: "Matter couldn't do that" });
  expect(logged).toHaveBeenCalledOnce();
  const said = String(logged.mock.calls[0]?.[1]);
  expect(said).toContain("release broke");
  expect(said).toContain("The disk is full");
});

test("a request only interrupted has no outcome to say, and logs nothing", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => logged.mockRestore());
  expect(await settled(Effect.interrupt)).toBeUndefined();
  expect(logged).not.toHaveBeenCalled();
});
