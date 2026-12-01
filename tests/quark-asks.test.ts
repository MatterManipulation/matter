import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import { afterAll, beforeAll } from "vitest";
import { startHome } from "../src/home/home-format.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import type {
  ConfirmationInput,
  ConfirmationOutcome,
  RequestCaller,
} from "../src/sdk/confirmations.ts";
import type { Permissions } from "../src/sdk/contracts.ts";
import { fileCause, removeTree } from "../src/sdk/files.ts";
import { frameReader } from "../src/state/frames.ts";
import { installQuark, loadInstalledQuarks } from "./home.ts";
import type { QuarkHost } from "./host-fixture.ts";
import { KIT_COMMAND, testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";

type Kind = "confirm" | "ask" | "pick";
interface State {
  outside: string;
  second: string;
}
interface Card {
  input: ConfirmationInput;
  signal: AbortSignal;
  caller: RequestCaller | undefined;
  answer: (answer: ConfirmationOutcome) => void;
}
const kinds: readonly Kind[] = ["confirm", "ask", "pick"];
const run = promisify(execFile);
let built: string;
beforeAll(async () => {
  built = await mkdtemp(join(tmpdir(), "matter-quark-asks-package-"));
  await run(process.execPath, [
    KIT_COMMAND,
    "build",
    "tests/fixtures/host-probe",
    "--out",
    join(built, "package"),
  ]);
});
afterAll(async () => {
  if (built)
    await Effect.runPromise(
      removeTree(built).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
});

const untilState = (host: QuarkHost, holds: (state: State) => boolean): Promise<State> =>
  new Promise((resolve, reject) => {
    const read = frameReader();
    const watch = crypto.randomUUID();
    const stop = host.subscribeServices((update) => {
      if (update.quarkId !== "host-probe" || update.watch !== watch) return;
      if ("lost" in update) {
        stop();
        reject(new Error(update.lost.message));
        return;
      }
      const value = read(update.frame) as State;
      if (holds(value)) {
        stop();
        host.unwatch("host-probe", update.watch);
        resolve(value);
      }
    });
    const opened = host.watch("host-probe", "host-probe.probe", "state", watch);
    if (!opened.ok) {
      stop();
      reject(new Error(opened.error.message));
    }
  });

const started = (kind: Kind, permission = false, allowed = false, source?: string) =>
  Effect.gen(function* () {
    const root = yield* Effect.acquireRelease(
      Effect.promise(() => mkdtemp(join(tmpdir(), "matter-quark-asks-"))),
      (root) => removeTree(root).pipe(Effect.catch((failure) => Effect.die(fileCause(failure)))),
    );
    const home = join(root, "home");
    const installed = yield* Effect.promise(async () => {
      await startHome(home);
      await installQuark(home, join(built, "package"), {
        source: { kind: "folder", path: "tests/fixtures/host-probe" },
      });
      const [installed] = await loadInstalledQuarks(home);
      if (!installed) throw new Error("No host probe installed");
      return installed;
    });
    const folder = quarkDataDir(home, "host-probe");
    yield* Effect.promise(async () => {
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "ask"), "");
      await writeFile(join(folder, "request-kind"), kind);
      if (source !== undefined) await writeFile(join(folder, "input-source"), source);
      if (permission) await writeFile(join(folder, "permission"), "");
    });
    const cards = yield* Queue.unbounded<Card>();
    const visible = new Set<Card>();
    const permissions = (on: boolean): Permissions => ({
      installations: { [installed.installation]: on ? { count: true as const } : {} },
      seeWindows: true,
    });
    const host = testHost([installed], home, {
      permissions: permissions(allowed),
      confirmations: (_identity, input, signal, caller) => {
        const { promise: outcome, resolve: answer } = Promise.withResolvers<ConfirmationOutcome>();
        const card = { input, signal, caller, answer };
        visible.add(card);
        signal.addEventListener(
          "abort",
          () => {
            visible.delete(card);
            answer({ decision: "timeout" });
          },
          { once: true },
        );
        Queue.offerUnsafe(cards, card);
        return { waiting: true, outcome };
      },
    });
    yield* Effect.addFinalizer(() => Effect.promise(() => host.dispose()));
    yield* Effect.promise(() => host.start());
    const call = (member: "stopOutside" | "askSecond") =>
      Effect.promise(() => callNow(host, "host-probe", { service: "host-probe.probe", member }));
    return {
      host,
      cards,
      visible,
      folder,
      call,
      permit: (on: boolean) => Effect.sync(() => host.setPermissions(permissions(on))),
    };
  });

const yes = (kind: Kind): ConfirmationOutcome => ({
  decision: "confirmed",
  ...(kind === "ask" ? { inputValue: "one-time-code" } : {}),
  ...(kind === "pick" ? { alternative: true } : {}),
});
const resultOf = (kind: Kind) =>
  kind === "ask" ? "accepted" : kind === "pick" ? "alternative" : "confirmed";

it.live("a typed ask's source crosses the process with the rest of its input", () =>
  Effect.gen(function* () {
    const test = yield* started("ask", false, false, "https://example.com/code");
    const card = yield* Queue.take(test.cards);
    expect(card.input.input?.source).toEqual({
      label: "Get a code",
      url: "https://example.com/code",
    });
    card.answer(yes("ask"));
    expect(
      (yield* Effect.promise(() => untilState(test.host, (state) => state.outside !== "waiting")))
        .outside,
    ).toBe("accepted");
  }),
);

for (const source of [
  "http://example.com",
  "javascript:alert(1)",
  "not a URL",
  "https://user:secret@example.com",
]) {
  it.live(`a typed ask with source ${source} is refused before any card`, () =>
    Effect.gen(function* () {
      const test = yield* started("ask", false, false, source);
      const state = yield* Effect.promise(() =>
        untilState(test.host, (state) => state.outside !== "waiting"),
      );
      expect(state.outside).toBe("INVALID_INPUT");
      expect(test.visible.size).toBe(0);
      expect(yield* Queue.size(test.cards)).toBe(0);
    }),
  );
}

it.live("Quark.pick preserves its primary choice", () =>
  Effect.gen(function* () {
    const test = yield* started("pick");
    const card = yield* Queue.take(test.cards);
    card.answer({ decision: "confirmed" });
    expect(
      (yield* Effect.promise(() => untilState(test.host, (state) => state.outside !== "waiting")))
        .outside,
    ).toBe("confirm");
  }),
);

for (const kind of kinds) {
  for (const decision of ["confirmed", "cancelled"] as const) {
    it.live(`Quark.${kind} outside a call is ${decision} as the quark`, () =>
      Effect.gen(function* () {
        const test = yield* started(kind);
        const card = yield* Queue.take(test.cards);
        expect(card.caller).toBeUndefined();
        if (kind === "ask") expect(card.input.input).toMatchObject({ secret: true });
        if (kind === "pick") expect(card.input.alternative).toBeDefined();
        card.answer(decision === "confirmed" ? yes(kind) : { decision });
        const state = yield* Effect.promise(() =>
          untilState(test.host, (state) => state.outside !== "waiting"),
        );
        expect(state.outside).toBe(decision === "confirmed" ? resultOf(kind) : "DECLINED");
        expect(test.visible.size).toBe(0);
      }),
    );
  }
  it.live(`Quark.${kind} with its action off asks nobody`, () =>
    Effect.gen(function* () {
      const test = yield* started(kind, true);
      const state = yield* Effect.promise(() =>
        untilState(test.host, (state) => state.outside !== "waiting"),
      );
      expect(state.outside).toBe("PERMISSION_OFF");
      expect(test.visible.size).toBe(0);
      expect(yield* Queue.size(test.cards)).toBe(0);
    }),
  );
  it.live(`Quark.${kind} rechecks its action at yes`, () =>
    Effect.gen(function* () {
      const test = yield* started(kind, true, true);
      const card = yield* Queue.take(test.cards);
      yield* test.permit(false);
      card.answer(yes(kind));
      expect(
        (yield* Effect.promise(() => untilState(test.host, (state) => state.outside !== "waiting")))
          .outside,
      ).toBe("PERMISSION_OFF");
      expect(test.visible.size).toBe(0);
    }),
  );
  it.live(`canceling Quark.${kind} removes its card and ignores a late answer`, () =>
    Effect.gen(function* () {
      const test = yield* started(kind);
      const first = yield* Queue.take(test.cards);
      yield* test.call("stopOutside");
      expect(first.signal.aborted).toBe(true);
      expect(test.visible.size).toBe(0);
      first.answer(yes(kind));
      yield* test.call("askSecond");
      const second = yield* Queue.take(test.cards);
      expect(second.signal.aborted).toBe(false);
      second.answer(yes(kind));
      const state = yield* Effect.promise(() =>
        untilState(test.host, (state) => state.second !== "waiting"),
      );
      expect(state).toMatchObject({ outside: "waiting", second: resultOf(kind) });
      expect(test.visible.size).toBe(0);
    }),
  );
}
for (const [first, second] of [
  ["confirm", "ask"],
  ["ask", "pick"],
  ["pick", "confirm"],
] as const) {
  it.live(`Quark.${first} and Quark.${second} share one outside card slot`, () =>
    Effect.gen(function* () {
      const test = yield* started(first);
      const card = yield* Queue.take(test.cards);
      yield* Effect.promise(() => writeFile(join(test.folder, "request-kind"), second));
      yield* test.call("askSecond");
      expect(
        (yield* Effect.promise(() => untilState(test.host, (state) => state.second !== "waiting")))
          .second,
      ).toBe("CONFIRMATION_BUSY");
      expect(test.visible.size).toBe(1);
      expect(card.signal.aborted).toBe(false);
      expect(yield* Queue.size(test.cards)).toBe(0);
    }),
  );
}
