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
import { tempFolder } from "./temp-folder.ts";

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
    const root = yield* Effect.promise(() => tempFolder("quark-asks"));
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
/** What the quark's request outside a call came to. */
const outsideOf = (test: { readonly host: QuarkHost }) =>
  Effect.map(
    Effect.promise(() => untilState(test.host, (state) => state.outside !== "waiting")),
    (state) => state.outside,
  );

it.live("a typed ask's source crosses the process with the rest of its input", () =>
  Effect.gen(function* () {
    const test = yield* started("ask", false, false, "https://example.com/code");
    const card = yield* Queue.take(test.cards);
    expect(card.input.input?.source).toEqual({
      label: "Get a code",
      url: "https://example.com/code",
    });
    card.answer(yes("ask"));
    expect(yield* outsideOf(test)).toBe("accepted");
  }),
);

it.live("a typed ask with a bad source URL is refused before any card", () =>
  Effect.gen(function* () {
    const test = yield* started("ask", false, false, "javascript:alert(1)");
    expect(yield* outsideOf(test)).toBe("INVALID_INPUT");
    expect(test.visible.size).toBe(0);
    expect(yield* Queue.size(test.cards)).toBe(0);
  }),
);

const OUTSIDE: {
  kind: Kind;
  input?: Record<string, unknown>;
  answer: ConfirmationOutcome;
  outcome: string;
}[] = [
  { kind: "confirm", answer: yes("confirm"), outcome: "confirmed" },
  {
    kind: "ask",
    input: { input: { secret: true } },
    answer: { decision: "cancelled" },
    outcome: "DECLINED",
  },
  {
    kind: "pick",
    input: { alternative: expect.anything() },
    answer: { decision: "confirmed" },
    outcome: "confirm",
  },
  {
    kind: "pick",
    input: { alternative: expect.anything() },
    answer: yes("pick"),
    outcome: "alternative",
  },
];
for (const { kind, input = {}, answer, outcome } of OUTSIDE)
  it.live(`Quark.${kind} outside a call asks as the quark and answers ${outcome}`, () =>
    Effect.gen(function* () {
      const test = yield* started(kind);
      const card = yield* Queue.take(test.cards);
      expect(card.caller).toBeUndefined();
      expect(card.input).toMatchObject(input);
      card.answer(answer);
      expect(yield* outsideOf(test)).toBe(outcome);
      expect(test.visible.size).toBe(0);
    }),
  );

it.live("Quark.confirm with its action off asks nobody", () =>
  Effect.gen(function* () {
    const test = yield* started("confirm", true);
    expect(yield* outsideOf(test)).toBe("PERMISSION_OFF");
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
    expect(yield* outsideOf(test)).toBe("PERMISSION_OFF");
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
    expect(state).toMatchObject({ outside: "waiting", second: "alternative" });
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
