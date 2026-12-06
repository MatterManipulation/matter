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

it.live("a typed ask with a bad source URL is refused before any card", () =>
  Effect.gen(function* () {
    const test = yield* started("ask", false, false, "javascript:alert(1)");
    const state = yield* Effect.promise(() =>
      untilState(test.host, (state) => state.outside !== "waiting"),
    );
    expect(state.outside).toBe("INVALID_INPUT");
    expect(test.visible.size).toBe(0);
    expect(yield* Queue.size(test.cards)).toBe(0);
  }),
);

it.live("Quark.pick preserves its primary choice", () =>
  Effect.gen(function* () {
    const test = yield* started("pick");
    const card = yield* Queue.take(test.cards);
    expect(card.caller).toBeUndefined();
    expect(card.input.alternative).toBeDefined();
    card.answer({ decision: "confirmed" });
    expect(
      (yield* Effect.promise(() => untilState(test.host, (state) => state.outside !== "waiting")))
        .outside,
    ).toBe("confirm");
  }),
);

it.live("Quark.confirm outside a call is confirmed as the quark", () =>
  Effect.gen(function* () {
    const test = yield* started("confirm");
    const card = yield* Queue.take(test.cards);
    expect(card.caller).toBeUndefined();
    card.answer(yes("confirm"));
    const state = yield* Effect.promise(() =>
      untilState(test.host, (state) => state.outside !== "waiting"),
    );
    expect(state.outside).toBe(resultOf("confirm"));
    expect(test.visible.size).toBe(0);
  }),
);

it.live("Quark.ask outside a call carries its input payload and declines as DECLINED", () =>
  Effect.gen(function* () {
    const test = yield* started("ask");
    const card = yield* Queue.take(test.cards);
    expect(card.caller).toBeUndefined();
    expect(card.input.input).toMatchObject({ secret: true });
    card.answer({ decision: "cancelled" });
    const state = yield* Effect.promise(() =>
      untilState(test.host, (state) => state.outside !== "waiting"),
    );
    expect(state.outside).toBe("DECLINED");
    expect(test.visible.size).toBe(0);
  }),
);

it.live("Quark.pick outside a call can choose its alternative", () =>
  Effect.gen(function* () {
    const test = yield* started("pick");
    const card = yield* Queue.take(test.cards);
    expect(card.caller).toBeUndefined();
    expect(card.input.alternative).toBeDefined();
    card.answer(yes("pick"));
    const state = yield* Effect.promise(() =>
      untilState(test.host, (state) => state.outside !== "waiting"),
    );
    expect(state.outside).toBe(resultOf("pick"));
    expect(test.visible.size).toBe(0);
  }),
);

it.live("Quark.confirm with its action off asks nobody", () =>
  Effect.gen(function* () {
    const test = yield* started("confirm", true);
    const state = yield* Effect.promise(() =>
      untilState(test.host, (state) => state.outside !== "waiting"),
    );
    expect(state.outside).toBe("PERMISSION_OFF");
    expect(test.visible.size).toBe(0);
    expect(yield* Queue.size(test.cards)).toBe(0);
  }),
);

it.live("Quark.ask rechecks its action at yes", () =>
  Effect.gen(function* () {
    const test = yield* started("ask", true, true);
    const card = yield* Queue.take(test.cards);
    yield* test.permit(false);
    card.answer(yes("ask"));
    expect(
      (yield* Effect.promise(() => untilState(test.host, (state) => state.outside !== "waiting")))
        .outside,
    ).toBe("PERMISSION_OFF");
    expect(test.visible.size).toBe(0);
  }),
);

it.live("canceling Quark.pick removes its card and ignores a late answer", () =>
  Effect.gen(function* () {
    const test = yield* started("pick");
    const first = yield* Queue.take(test.cards);
    yield* test.call("stopOutside");
    expect(first.signal.aborted).toBe(true);
    expect(test.visible.size).toBe(0);
    first.answer(yes("pick"));
    yield* test.call("askSecond");
    const second = yield* Queue.take(test.cards);
    expect(second.signal.aborted).toBe(false);
    second.answer(yes("pick"));
    const state = yield* Effect.promise(() =>
      untilState(test.host, (state) => state.second !== "waiting"),
    );
    expect(state).toMatchObject({ outside: "waiting", second: resultOf("pick") });
    expect(test.visible.size).toBe(0);
  }),
);

it.live("Quark.confirm and Quark.ask share one outside card slot", () =>
  Effect.gen(function* () {
    const test = yield* started("confirm");
    const card = yield* Queue.take(test.cards);
    yield* Effect.promise(() => writeFile(join(test.folder, "request-kind"), "ask"));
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
