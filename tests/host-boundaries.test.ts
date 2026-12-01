import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { expect, onTestFinished, test } from "vitest";
import type { ProcessRecords } from "../src/home/processes.ts";
import { ledgerOf, ProcessLedger } from "../src/owned-process.ts";
import { openQuarkProcess } from "../src/quark-host/process-handle.ts";
import { codedResult, jsonContent } from "../src/sdk/mcp-results.ts";
import { fixture } from "./fixture.ts";
import { launch, testHost } from "./host-fixture.ts";
import { idleEvents, portsOf } from "./host-ports.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

/** These tests exercise routing and lifecycle with real process groups; the
 * ledger is in memory so recording needs no platform process-list access. */
function ledger(): ProcessRecords & { readonly size: number } {
  const owned = new Set<number>();
  const add: ProcessRecords["add"] = ({ pid }) => {
    owned.add(pid);
  };
  const remove = (pid: number) => {
    owned.delete(pid);
  };
  return {
    get size() {
      return owned.size;
    },
    add,
    remove,
    track(pid) {
      add({ pid, ends: "group" });
      return () => remove(pid);
    },
    async reap() {
      return [];
    },
  };
}

async function running() {
  const root = await tempFolder("host-boundary");
  const { installed, home } = await fixture(root);
  for (const quark of installed) {
    quark.manifest.services = {
      ...quark.manifest.services,
      "fixture.workspace": {
        getState: { input: { type: "object", properties: {}, additionalProperties: false } },
      },
    };
  }
  const processes = ledger();
  const host = testHost(installed, home, { processes });
  onTestFinished(async () => {
    await host.dispose();
    expect(processes.size).toBe(0);
  });
  await host.start();
  expect(host.state.quarks[0]?.status).toBe("ready");
  return { host, installed };
}
const stateCall = { service: "fixture.workspace", member: "getState", input: {} };

test("main refuses extra or non-object input before the provider is called", async () => {
  const { host } = await running();
  for (const input of [{ extra: true }, [{}, {}]])
    await expect(callNow(host, "fixture", { ...stateCall, input })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  await expect(callNow(host, "fixture", stateCall)).resolves.toMatchObject({ value: 0 });
});

test("a call whose input isn't JSON is refused coded, as any input that doesn't fit is", async () => {
  const { host } = await running();
  const refused = await callNow(host, "fixture", {
    ...stateCall,
    // What the types refuse, as a caller without them sends it.
    input: { when: new Date(0) } as never,
  }).catch((error: unknown) => error);
  expect(codedResult(refused)).toEqual(
    jsonContent({ ok: false, code: "INVALID_INPUT", message: "A call's input is not JSON" }),
  );
});

test.each([{ input: { type: "object" } }, { input: {}, timeoutMs: 60_000 }])(
  "a changed method policy starts fresh code: %j",
  async (policy) => {
    const { host, installed } = await running();
    const before = await callNow(host, "fixture", stateCall);
    const next = structuredClone(installed);
    for (const quark of next) {
      quark.revision = "f".repeat(64);
      quark.manifest.services = {
        ...quark.manifest.services,
        "fixture.workspace": { getState: policy },
      };
    }
    await host.apply(next);
    const after = await callNow(host, "fixture", stateCall);
    expect(after).toMatchObject({ value: 0, pid: expect.any(Number) });
    expect(after).not.toEqual(before);
  },
);

test.each(["ended", "stopping"])(
  "a %s process refuses a late start, with the reason it ended",
  async (phase) => {
    const { installed, home } = await fixture(await tempFolder("late-start"));
    const quark = installed[0];
    if (!quark) throw new Error("Missing fixture");
    const records = ledger();
    const scope = Effect.runSync(Scope.make());
    const process = Effect.runSync(
      openQuarkProcess(quark, launch, idleEvents, () => undefined, records).pipe(
        Scope.provide(scope),
        Effect.provide(portsOf()),
        Effect.provideService(
          ProcessLedger,
          ledgerOf((pid) => records.track(pid)),
        ),
      ),
    );
    onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
    const reason = "fixture ended while the start was held";
    const stopping = Effect.runPromise(
      phase === "stopping" ? Effect.asVoid(process.stop("quarks")) : process.kill(reason),
    );
    // Its start deadline is never armed: the start is refused before Start goes.
    await expect(
      Effect.runPromise(
        process.ready({
          home,
          grants: {},
          seen: false,
          connections: {},
          activationMs: 1000,
        }),
      ),
    ).rejects.toMatchObject({
      code: "QUARK_NOT_RUNNING",
      // The person reads that it is stopping; why it ended is the agent's.
      ...(phase === "ended" ? { reason, agentGuidance: expect.stringContaining(reason) } : {}),
    });
    await stopping;
  },
);
