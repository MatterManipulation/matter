import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import type { InstalledQuark } from "../src/home/registry.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import { outsideCaller, quarkCaller } from "../src/quark-host/callers.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { dependencyPlan, misfit, misfitRefusal } from "../src/quark-host/dependencies.ts";
import { identityOf } from "../src/quark-host/identity.ts";
import type { Task } from "../src/quark-host/tasks.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import { KIT } from "../src/sdk/kit-version.ts";
import { QUARK_LIMITS } from "../src/sdk/limits.ts";
import { confirmationQueue } from "./confirmation-queue.ts";
import { ownTasks } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import {
  installQuark,
  loadInstalledQuarks,
  removeQuark,
  runOnHome,
  setQuarkEnabled,
} from "./home.ts";
import { testHost, toolValue, untilHost } from "./host-fixture.ts";
import { editPackage } from "./package-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const release of cleanup.reverse()) await release();
  cleanup.length = 0;
});
async function releaseProvider(home: string) {
  const data = quarkDataDir(home, "provider");
  await mkdir(data, { recursive: true });
  await writeFile(join(data, "release"), "");
}
async function packages() {
  const root = await tempFolder("dependencies");
  return root;
}

test("a separately installed consumer uses its declared provider even when installed first", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const { home } = await fixture(root, { id: "provider" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  expect(host.state.quarks.map((quark) => quark.status)).toEqual(["ready", "ready"]);
  await callNow(host, "provider", {
    service: "provider.workspace",
    member: "increment",
    input: { amount: 7 },
  });
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} }),
  ).resolves.toMatchObject({ value: 7 });
  await expect(toolValue(host, "matter_consumer_get")).resolves.toMatchObject({ value: 7 });
});

test("a provider hears which quark called it, and nothing for the person's window", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const { home } = await fixture(root, { id: "provider" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "askWhoCalled", input: {} }),
  ).resolves.toEqual({ quark: "consumer", title: "consumer" });
  await expect(
    callNow(host, "provider", { service: "provider.workspace", member: "whoCalled", input: {} }),
  ).resolves.toBeNull();
});

test("a provider opens its window for a consumer's call: the person behind it goes there, an agent's leaves them, and none opens once the call has ended", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    operationMember: "openDependency",
  });
  const { home } = await fixture(root, { id: "provider" });
  const opened: { quark: string; view?: string; focus: boolean }[] = [];
  const host = testHost(await loadInstalledQuarks(home), home, {
    windows: async (request) => {
      if (request.action !== "open") throw new Error(`Unexpected ${request.action}`);
      opened.push({ quark: request.quark, view: request.view, focus: request.focus === true });
      return {
        ok: true,
        window: {
          id: `${request.quark}:1`,
          quark: request.quark,
          title: request.quark,
          view: request.view ?? null,
          params: request.params ?? {},
          placement: "tiled",
          focused: request.focus === true,
          minimized: false,
          onScreen: true,
        },
      };
    },
  });
  cleanup.push(() => host.dispose());
  await host.start();
  // The consumer's window asks: the person is behind the provider's call too.
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "openDependency", input: {} }),
  ).resolves.toBe("opened");
  // An agent's tool asks: the window opens, and the person stays where they were.
  await expect(toolValue(host, "matter_consumer_get")).resolves.toBe("opened");
  expect(opened).toEqual([
    { quark: "provider", view: "main", focus: true },
    { quark: "provider", view: "main", focus: false },
  ]);
  await callNow(host, "consumer", {
    service: "consumer.agent",
    member: "openDependencyLater",
    input: {},
  });
  const refused = async () =>
    (
      (await callNow(host, "provider", {
        service: "provider.workspace",
        member: "getState",
        input: {},
      })) as { refused?: string }
    ).refused;
  await expect.poll(refused).toBe("OPEN_OUTSIDE_CALL");
  expect(opened).toHaveLength(2);
});

test("a provider's card for a consumer's call is the person's, and ends with that call: a yes after it acts on nothing", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const { home } = await fixture(root, { id: "provider" });
  const queue = confirmationQueue();
  const host = testHost(await loadInstalledQuarks(home), home, {
    confirmations: (quark, input, signal, caller) =>
      queue.request(input, { ...quark, title: quark.id }, signal, caller),
  });
  cleanup.push(() => host.dispose());
  await host.start();
  const add = (signal?: AbortSignal) =>
    callNow(
      host,
      "consumer",
      {
        service: "consumer.agent",
        member: "confirmedIncrementDependency",
        input: { amount: 1 },
      },
      signal,
    );
  // Answered while its call runs, the provider acts.
  const kept = add();
  await expect.poll(() => queue.snapshot()).toHaveLength(1);
  expect(queue.snapshot()[0]?.caller).toEqual({ kind: "person" });
  queue.resolve({ id: queue.snapshot()[0]?.id ?? "", decision: "confirmed" });
  await expect(kept).resolves.toBe(1);
  // The consumer doesn't pass its call's signal on: the card still ends with that call.
  const stop = new AbortController();
  const stopped = add(stop.signal);
  await expect.poll(() => queue.snapshot()).toHaveLength(1);
  const card = queue.snapshot()[0]?.id ?? "";
  stop.abort();
  await expect(stopped).rejects.toMatchObject({ code: "ABORTED" });
  await expect.poll(() => queue.snapshot()).toEqual([]);
  queue.resolve({ id: card, decision: "confirmed" });
  // The next yes adds once more: the stopped call's late one added nothing.
  const next = add();
  await expect.poll(() => queue.snapshot()).toHaveLength(1);
  queue.resolve({ id: queue.snapshot()[0]?.id ?? "", decision: "confirmed" });
  await expect(next).resolves.toBe(2);
});

test("a card two quarks down ends with the call that began it, though neither passes its signal on", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "relay", service: "relay.workspace" },
  });
  await fixture(root, {
    id: "relay",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const { home } = await fixture(root, { id: "provider" });
  const queue = confirmationQueue();
  const host = testHost(await loadInstalledQuarks(home), home, {
    confirmations: (quark, input, signal, caller) =>
      queue.request(input, { ...quark, title: quark.id }, signal, caller),
  });
  cleanup.push(() => host.dispose());
  await host.start();
  const add = (signal?: AbortSignal) =>
    callNow(
      host,
      "consumer",
      { service: "consumer.agent", member: "relayDependency", input: { amount: 1 } },
      signal,
    );
  const stop = new AbortController();
  const stopped = add(stop.signal);
  await expect.poll(() => queue.snapshot()).toHaveLength(1);
  const card = queue.snapshot()[0]?.id ?? "";
  stop.abort();
  await expect(stopped).rejects.toMatchObject({ code: "ABORTED" });
  await expect.poll(() => queue.snapshot()).toEqual([]);
  queue.resolve({ id: card, decision: "confirmed" });
  // The next yes adds once: the stopped call's late one added nothing.
  const next = add();
  await expect.poll(() => queue.snapshot()).toHaveLength(1);
  queue.resolve({ id: queue.snapshot()[0]?.id ?? "", decision: "confirmed" });
  await expect(next).resolves.toBe(1);
});

test("a consumer's deadline runs again once the person's turn with its provider's refused call is over, one card left open or not", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    operationMember: "confirmTwiceThenWait",
    operationTimeoutMs: 3_000,
  });
  const { home } = await fixture(root, {
    id: "provider",
    permission: "act",
    gated: { member: "confirmTwice" },
  });
  const installed = await loadInstalledQuarks(home);
  const provider = installed.find((quark) => quark.manifest.id === "provider");
  const queue = confirmationQueue();
  const host = testHost(installed, home, {
    permissions: {
      installations: { [provider?.installation ?? "missing"]: { act: true } },
      seeWindows: true,
    },
    confirmations: (quark, input, signal, caller) =>
      queue.request(input, { ...quark, title: quark.id }, signal, caller),
  });
  cleanup.push(() => host.dispose());
  await host.start();
  // The consumer's tool catches its provider's refusal, then waits for good.
  const waiting = callNow(host, "consumer", {
    service: "consumer.agent",
    member: "confirmTwiceThenWait",
    input: {},
  });
  const timedOut = expect(waiting).rejects.toMatchObject({ code: "QUARK_TIMEOUT" });
  await expect.poll(() => queue.snapshot()).toHaveLength(2);
  host.setPermissions({ installations: {}, seeWindows: true });
  queue.resolve({ id: queue.snapshot()[0]?.id ?? "", decision: "confirmed" });
  // The other card goes with the provider's call, and the consumer's deadline runs out.
  await timedOut;
  expect(queue.snapshot()).toEqual([]);
});

test("a provider's card is checked against the allowed action of the consumer's call too: turned off while it waits, the yes adds nothing and that call ends with its own refusal", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    permission: "act",
    operationMember: "tryConfirmedIncrementDependency",
  });
  const { home } = await fixture(root, {
    id: "provider",
    permission: "act",
    gated: { member: "confirmedIncrement" },
  });
  const installed = await loadInstalledQuarks(home);
  const queue = confirmationQueue();
  const host = testHost(installed, home, {
    confirmations: (quark, input, signal, caller) =>
      queue.request(input, { ...quark, title: quark.id }, signal, caller),
  });
  cleanup.push(() => host.dispose());
  await host.start();
  /** Turns `act` on for these quarks alone. */
  const allow = (...ids: string[]) =>
    host.setPermissions({
      installations: Object.fromEntries(
        installed
          .filter((quark) => ids.includes(quark.manifest.id))
          .map((quark) => [quark.installation, { act: true }]),
      ),
      seeWindows: true,
    });
  allow("consumer", "provider");
  const added = () =>
    callNow(host, "provider", { service: "provider.workspace", member: "getState", input: {} });
  /** The consumer's tool, which has the provider ask and answers what the
   * provider refused as its own result, approved once `before` has run: what
   * the agent reads, and its turns with the person. */
  const approved = async (before: () => void) => {
    const turns: string[] = [];
    const settled = host
      .runTool("consumer", "matter_consumer_get", {}, undefined, (turn) => turns.push(turn))
      .then(
        (result) => {
          const [first] = CallToolResultSchema.parse(result).content;
          return { value: JSON.parse(first?.type === "text" ? first.text : "null") as unknown };
        },
        (error: unknown) => ({ error }),
      );
    await expect.poll(() => queue.snapshot()).toHaveLength(1);
    before();
    queue.resolve({ id: queue.snapshot()[0]?.id ?? "", decision: "confirmed" });
    return { ...(await settled), turns };
  };

  await expect(approved(() => {})).resolves.toMatchObject({ value: 1 });
  await expect(added()).resolves.toMatchObject({ value: 1 });

  // The consumer's turned off: its call ends with its own refusal after the
  // person's yes, though its code would have answered the provider's.
  await expect(approved(() => allow("provider"))).resolves.toEqual({
    error: expect.objectContaining({
      code: "PERMISSION_OFF",
      message: "“Act as the person” isn't allowed for consumer.",
    }),
    turns: ["asking", "confirmed"],
  });
  await expect(added()).resolves.toMatchObject({ value: 1 });

  // The provider's turned off: the consumer's code reads the provider's refusal.
  allow("consumer", "provider");
  await expect(approved(() => allow("consumer"))).resolves.toMatchObject({
    value: { code: "PERMISSION_OFF", message: "“Act as the person” isn't allowed for provider." },
  });
  await expect(added()).resolves.toMatchObject({ value: 1 });
});

test("a consumer's call ended for its allowed action reads as the person's last answer to any card of its turn, its own or its provider's, in whatever order they came, and a card closed unanswered says nothing", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    permission: "act",
    operationMember: "confirmBesideDependency",
  });
  const { home } = await fixture(root, { id: "provider", permission: "act" });
  const installed = await loadInstalledQuarks(home);
  const consumer = installed.find((quark) => quark.manifest.id === "consumer");
  const queue = confirmationQueue();
  const host = testHost(installed, home, {
    confirmations: (quark, input, signal, caller) =>
      queue.request(input, { ...quark, title: quark.id }, signal, caller),
  });
  cleanup.push(() => host.dispose());
  await host.start();
  const { handle: tasks, service } = ownTasks();
  cleanup.push(async () => tasks.interrupt());
  const ended: Task[] = [];
  tasks.onEnded((task) => ended.push(task));
  const provider = (member: string) =>
    callNow(host, "provider", { service: "provider.workspace", member, input: {} });
  const card = (title: string) => queue.snapshot().find((each) => each.title === title)?.id ?? "";
  /** What became of a card: the person's answer, or, for the provider's
   * first, the provider closing it unanswered. */
  type Step = { card: "Own?" | "One?"; outcome: "confirmed" | "cancelled" | "dropped" };
  /** The consumer's tool, as an agent's task: it asks its own card, its
   * provider asks two, and a third once released. With all three waiting,
   * `steps` happen, the consumer's allowed action goes off, and `last` ends
   * the call: a yes on the provider's second card, or the provider asking its
   * third. What the task heard of the turn, and how it ended. */
  const run = async (steps: Step[], last: "Two?" | "release") => {
    host.setPermissions({
      installations: { [consumer?.installation ?? "missing"]: { act: true } },
      seeWindows: true,
    });
    const turns: string[] = [];
    const before = ended.length;
    await Effect.runPromise(
      service.answer(
        {
          owner: { id: "consumer", title: "consumer" },
          tool: "matter_consumer_get",
          caller: outsideCaller("s1"),
        },
        (heard) =>
          Effect.promise(async (signal) =>
            CallToolResultSchema.parse(
              await host.runTool("consumer", "matter_consumer_get", {}, signal, (turn) => {
                turns.push(turn);
                heard(turn);
              }),
            ),
          ),
        QUARK_LIMITS.callMs,
      ),
    );
    await expect
      .poll(() =>
        queue
          .snapshot()
          .map((each) => each.title)
          .sort(),
      )
      .toEqual(["One?", "Own?", "Two?"]);
    await expect
      .poll(async () => ((await provider("getState")) as { waiting: number }).waiting)
      .toBe(1);
    for (const { card: title, outcome } of steps) {
      if (outcome === "dropped") {
        await provider("dropOne");
        await expect.poll(() => card(title)).toBe("");
      } else queue.resolve({ id: card(title), decision: outcome });
      // Main takes each before the next step.
      await turn();
    }
    host.setPermissions({ installations: {}, seeWindows: true });
    if (last === "Two?") queue.resolve({ id: card("Two?"), decision: "confirmed" });
    else await provider("release");
    await expect.poll(() => ended.length).toBe(before + 1);
    // The provider's request still held goes, and every card went with the call.
    await provider("release");
    await expect.poll(() => queue.snapshot()).toEqual([]);
    return { turns, status: ended[before]?.status };
  };
  // Every order of the consumer's card and the provider's first, each either
  // way and the provider's first also closed unanswered. Among them: the
  // consumer's declined, then a yes on the provider's second while its first
  // waits; the consumer's declined, a yes on the provider's first, then its
  // third asked once the action is off; and the consumer's declined, the
  // provider's first closed, then its third asked.
  const orders: Step["card"][][] = [[], ["Own?"], ["One?"], ["Own?", "One?"], ["One?", "Own?"]];
  const outcomes = (each: Step["card"]) =>
    each === "One?"
      ? (["confirmed", "cancelled", "dropped"] as const)
      : (["confirmed", "cancelled"] as const);
  const happened = (cards: Step["card"][]): Step[][] =>
    cards.reduce<Step[][]>(
      (sequences, each) =>
        sequences.flatMap((sequence) =>
          outcomes(each).map((outcome) => [...sequence, { card: each, outcome }]),
        ),
      [[]],
    );
  for (const steps of orders.flatMap(happened))
    for (const last of ["Two?", "release"] as const) {
      const answered = steps.flatMap(({ outcome }) => (outcome === "dropped" ? [] : [outcome]));
      const latest = last === "Two?" ? "confirmed" : (answered.at(-1) ?? "timeout");
      expect(await run(steps, last), JSON.stringify({ steps, last })).toEqual({
        turns: ["asking", latest],
        status: latest === "cancelled" ? "declined" : "failed",
      });
    }
});

test("a provider's request still finding out who asked as its call returns ends with that call, and pauses nothing", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    operationMember: "confirmAndReturnThenWait",
    operationTimeoutMs: 3_000,
  });
  const { home } = await fixture(root, { id: "provider" });
  const installed = await loadInstalledQuarks(home);
  const consumer = installed.find((quark) => quark.manifest.id === "consumer");
  const queue = confirmationQueue();
  // Naming the agent behind the call: the first time as the call begins, then
  // for the provider's request, which waits until the test lets it go.
  let described = 0;
  const held: (() => void)[] = [];
  const host = testHost(installed, home, {
    describeAgent: async () => {
      described += 1;
      if (described > 1) await new Promise<void>((resolve) => held.push(resolve));
      return { record: "r1", quark: { id: "consumer", title: "consumer" }, name: "Builder" };
    },
    confirmations: (quark, input, signal, caller) =>
      queue.request(input, { ...quark, title: quark.id }, signal, caller),
  });
  cleanup.push(() => host.dispose());
  await host.start();
  const waiting = host.runTool(
    "consumer",
    "matter_consumer_get",
    {},
    undefined,
    undefined,
    quarkCaller({ installation: consumer?.installation ?? "missing", key: "c1-builder" }, "r1"),
  );
  const timedOut = expect(waiting).rejects.toMatchObject({ code: "QUARK_TIMEOUT" });
  // The provider answers while its request still waits to name who asked.
  await expect.poll(() => held).toHaveLength(1);
  await callNow(host, "provider", { service: "provider.workspace", member: "release", input: {} });
  await expect
    .poll(async () => {
      const state = await callNow(host, "consumer", {
        service: "consumer.workspace",
        member: "getState",
        input: {},
      });
      return (state as { value: number }).value;
    })
    .toBe(1);
  for (const release of held) release();
  await timedOut;
  expect(queue.snapshot()).toEqual([]);
});

test("a card a provider's call shows closes unanswered as that call returns, and its consumer's deadline runs on", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    operationMember: "confirmAndReturnThenWait",
    operationTimeoutMs: 3_000,
  });
  const { home } = await fixture(root, { id: "provider" });
  const queue = confirmationQueue();
  const asked: string[] = [];
  const host = testHost(await loadInstalledQuarks(home), home, {
    confirmations: (quark, input, signal, caller) => {
      asked.push(input.title);
      return queue.request(input, { ...quark, title: quark.id }, signal, caller);
    },
  });
  cleanup.push(() => host.dispose());
  await host.start();
  const waiting = callNow(host, "consumer", {
    service: "consumer.agent",
    member: "confirmAndReturnThenWait",
    input: {},
  });
  const timedOut = expect(waiting).rejects.toMatchObject({ code: "QUARK_TIMEOUT" });
  let settled = false;
  void waiting
    .catch(() => {})
    .finally(() => {
      settled = true;
    });
  // The provider returns once its card shows: one asked as its call ends may
  // never show, as main can read the call's answer first.
  await expect.poll(() => asked).toEqual(["Later?"]);
  await callNow(host, "provider", { service: "provider.workspace", member: "release", input: {} });
  // Gone with the provider's call, while the consumer's still runs.
  await expect.poll(() => queue.snapshot()).toEqual([]);
  expect(settled).toBe(false);
  await timedOut;
});

test("a consumer starts before a slow provider and connects when it is ready", async () => {
  const root = await packages();
  // The provider's start waits until the test lets it go.
  await fixture(root, { id: "provider", activation: "gated" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  const starting = host.start();
  const status = (id: string) =>
    host.state.quarks.find((quark) => quark.manifest.id === id)?.status;
  await untilHost(host, (state) =>
    state.quarks.some((quark) => quark.manifest.id === "consumer" && quark.status === "ready"),
  );
  expect(status("provider")).toBe("starting");
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} }),
  ).rejects.toThrow();
  const data = quarkDataDir(home, "provider");
  await mkdir(data, { recursive: true });
  await writeFile(join(data, "release"), "");
  await starting;
  await callNow(host, "provider", {
    service: "provider.workspace",
    member: "increment",
    input: { amount: 4 },
  });
  await expect.poll(() => toolValue(host, "matter_consumer_get")).toMatchObject({ value: 4 });
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} }),
  ).resolves.toMatchObject({ value: 4 });
});

test("a consumer's subscriber hears its provider go", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  await callNow(host, "provider", {
    service: "provider.workspace",
    member: "increment",
    input: { amount: 3 },
  });
  // The consumer keeps its provider's value in its own state, from its subscriber.
  await expect.poll(() => toolValue(host, "matter_consumer_get")).toMatchObject({ value: 3 });
  await callNow(host, "provider", { service: "provider.workspace", member: "crash", input: {} });
  await expect.poll(() => toolValue(host, "matter_consumer_get")).toMatchObject({ value: null });
});

test("awaiting a dependency's handle asks its provider nothing, and the provider's next package still reaches it", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "awaitDependency", input: {} }),
  ).resolves.toMatchObject({ value: 0 });
  // A new package sends the consumer a new snapshot of the provider's service.
  await fixture(root, { id: "provider", marker: "second" });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  await callNow(host, "provider", {
    service: "provider.workspace",
    member: "increment",
    input: { amount: 5 },
  });
  await expect.poll(() => toolValue(host, "matter_consumer_get")).toMatchObject({ value: 5 });
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} }),
  ).resolves.toMatchObject({ value: 5, marker: "second" });
});

test("a dependency cycle fails visibly without hanging independent quarks", async () => {
  const root = await packages();
  await fixture(root, { id: "alpha", dependency: { quark: "beta", service: "beta.workspace" } });
  await fixture(root, { id: "beta", dependency: { quark: "alpha", service: "alpha.workspace" } });
  const { home } = await fixture(root, { id: "independent" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  expect(
    host.state.quarks.filter((quark) => quark.status === "failed").map((quark) => quark.error),
  ).toEqual([expect.any(String), expect.any(String)]);
  await expect(toolValue(host, "matter_independent_get")).resolves.toMatchObject({ value: 0 });
});

/** A fingerprint, told apart from another by its letter. */
const print = (letter: string) => letter.repeat(64);
/** Two kits a package may have been built with. */
const OLDER_KIT = "2026.11.01.20";
const NEWER_KIT = "2026.11.08.10";
const workspace = { version: 1, members: { read: print("a") } };

test("a cycle fails only the quarks on it, in every order; one outside that uses them runs with a warning", () => {
  const quark = (id: string, uses: string[]) =>
    ({
      manifest: {
        id,
        builtWith: NEWER_KIT,
        exports: { [`${id}.workspace`]: { 1: { read: print("a") } } },
        optionalDependencies: Object.fromEntries(
          uses.map((provider) => [provider, { [`${provider}.workspace`]: workspace }]),
        ),
      },
      enabled: true,
    }) as unknown as InstalledQuark;
  const quarks = [
    quark("alpha", ["beta"]),
    quark("beta", ["alpha"]),
    quark("gamma", ["alpha", "delta"]),
    quark("delta", []),
  ];
  const orders = (items: InstalledQuark[]): InstalledQuark[][] =>
    items.length <= 1
      ? [items]
      : items.flatMap((item, at) =>
          orders([...items.slice(0, at), ...items.slice(at + 1)]).map((rest) => [item, ...rest]),
        );
  for (const order of orders(quarks)) {
    const plan = dependencyPlan(order);
    const named = order.map((each) => each.manifest.id).join(",");
    expect([...plan.errors.keys()].sort(), named).toEqual(["alpha", "beta"]);
    // Its provider first, whatever order they were installed in.
    expect(
      plan.ordered.map((each) => each.manifest.id),
      named,
    ).toEqual(["delta", "gamma"]);
    expect(plan.warnings.get("gamma"), named).toEqual([expect.stringContaining("alpha")]);
  }
});

test("a dependency that wouldn't bind makes no cycle: both start, the one built against the other's old input without it", () => {
  const quark = (id: string, add: string, uses: Record<string, string>) =>
    ({
      manifest: {
        id,
        title: id,
        builtWith: NEWER_KIT,
        exports: { [`${id}.cards`]: { 1: { add: print(add) } } },
        optionalDependencies: Object.fromEntries(
          Object.entries(uses).map(([provider, built]) => [
            provider,
            { [`${provider}.cards`]: { version: 1, members: { add: print(built) } } },
          ]),
        ),
      },
      enabled: true,
    }) as unknown as InstalledQuark;
  // Alpha was built against Beta's add before its input changed; Beta fits Alpha.
  const alpha = quark("alpha", "a", { beta: "a" });
  const beta = quark("beta", "b", { alpha: "a" });
  for (const order of [
    [alpha, beta],
    [beta, alpha],
  ]) {
    const plan = dependencyPlan(order);
    expect(plan.errors.size).toBe(0);
    expect(plan.ordered.map((each) => each.manifest.id)).toEqual(["alpha", "beta"]);
    expect(plan.warnings.get("alpha")).toEqual([expect.stringContaining("beta")]);
    expect(plan.warnings.has("beta")).toBe(false);
  }
});

test("a consumer fits a provider that added methods; one it was built against gone or changed runs without it, saying why in its log", () => {
  const board = (members: Record<string, string>) =>
    ({
      manifest: {
        id: "board",
        builtWith: NEWER_KIT,
        exports: { "board.cards": { 1: members } },
      },
      enabled: true,
    }) as unknown as InstalledQuark;
  const cards = { "board.cards": { version: 1, members: { add: print("a") } } };
  const notes = {
    manifest: {
      id: "notes",
      builtWith: NEWER_KIT,
      exports: { "notes.workspace": { 1: { read: print("a") } } },
      optionalDependencies: { board: cards },
    },
    enabled: true,
  } as unknown as InstalledQuark;
  const journal = {
    manifest: {
      id: "journal",
      builtWith: NEWER_KIT,
      optionalDependencies: { notes: { "notes.workspace": workspace } },
    },
    enabled: true,
  } as unknown as InstalledQuark;
  const plan = (provider: InstalledQuark) => dependencyPlan([provider, notes, journal]);

  const added = plan(board({ add: print("a"), archive: print("r") }));
  expect(added.errors.size).toBe(0);
  expect(added.warnings.size).toBe(0);
  expect(added.logged.size).toBe(0);
  for (const provider of [board({ archive: print("r") }), board({ add: print("b") })]) {
    const { errors, ordered, warnings, logged } = plan(provider);
    expect(errors.size).toBe(0);
    // What no longer fits is the quark's log's, naming the member that moved;
    // its warning says it runs without it.
    expect(logged.get("notes")).toEqual([expect.stringContaining("board.cards v1 has")]);
    expect(logged.get("notes")?.[0]).toContain("add");
    expect(warnings.get("notes")).toEqual([expect.any(String)]);
    // A quark that uses one running without its own provider runs as well.
    expect(ordered.map((quark) => quark.manifest.id)).toEqual(["board", "notes", "journal"]);
    expect(warnings.has("journal")).toBe(false);
  }
});

test("each misfit says which member moved and how, and which quark to update", () => {
  const board = (versions: Record<number, Record<string, string>>, builtWith = NEWER_KIT) =>
    ({
      manifest: {
        id: "board",
        title: "Board",
        builtWith,
        exports: Object.keys(versions).length ? { "board.cards": versions } : undefined,
      },
      enabled: true,
    }) as unknown as InstalledQuark;
  const notes = (builtWith = NEWER_KIT) =>
    ({
      manifest: {
        id: "notes",
        title: "Notes",
        builtWith,
        optionalDependencies: {
          board: { "board.cards": { version: 2, members: { add: print("a"), list: print("l") } } },
        },
      },
      enabled: true,
    }) as unknown as InstalledQuark;
  const v2 = (add: string) => ({ 2: { add: print(add), list: print("l") } });
  const cases = [
    // A member of version 2 moved: the side built with the older kit is stale.
    [
      board(v2("b")),
      notes(OLDER_KIT),
      { kind: "changed", member: "add", stale: "consumer" },
      "Notes",
    ],
    [
      board(v2("b"), OLDER_KIT),
      notes(),
      { kind: "changed", member: "add", stale: "provider" },
      "Board",
    ],
    [board(v2("b")), notes(), { kind: "changed", member: "add", stale: "both" }, "Notes"],
    [
      board({ 2: { add: print("a") } }),
      notes(),
      { kind: "removed", member: "list", stale: "both" },
      "Notes",
    ],
    // No version 2, and a newer one: the consumer moves.
    [board({ 1: {}, 3: {} }), notes(), { kind: "moved-on", offered: [1, 3] }, "Notes"],
    // Only older ones, or none: the provider is behind.
    [board({ 1: {} }), notes(), { kind: "behind", offered: [1] }, "Board"],
    [board({}), notes(), { kind: "behind", offered: [] }, "Board"],
  ] as const;
  for (const [provider, consumer, wrong, update] of cases) {
    expect(misfit(consumer.manifest, provider.manifest)).toMatchObject({
      ...wrong,
      service: "board.cards",
      version: 2,
    });
    // The warning names the provider it runs without, and the consumer only
    // when the consumer is the one to update.
    const [warning] = dependencyPlan([provider, consumer]).warnings.get("notes") ?? [];
    expect(warning).toContain("Board");
    if (update === "Notes") expect(warning).toContain("Notes");
    else expect(warning).not.toContain("Notes");
    // The member that moved is the agent's to read, never the person's.
    const found = misfit(consumer.manifest, provider.manifest);
    if ("member" in wrong && found) {
      expect(misfitRefusal(found, "Notes", "Board").agentGuidance).toContain(wrong.member);
      expect(warning).not.toContain(wrong.member);
    }
  }
});

test("a provider serving two versions binds a consumer of either", () => {
  const consumer = (id: string, version: number, built: string) =>
    ({
      manifest: {
        id,
        builtWith: NEWER_KIT,
        optionalDependencies: {
          board: { "board.cards": { version, members: { add: print(built) } } },
        },
      },
      enabled: true,
    }) as unknown as InstalledQuark;
  const board = {
    manifest: {
      id: "board",
      builtWith: NEWER_KIT,
      exports: { "board.cards": { 1: { add: print("a") }, 2: { add: print("b") } } },
    },
    enabled: true,
  } as unknown as InstalledQuark;
  const plan = dependencyPlan([board, consumer("notes", 1, "a"), consumer("journal", 2, "b")]);
  expect(plan.warnings.size).toBe(0);
  expect(plan.ordered.map((quark) => quark.manifest.id)).toEqual(["board", "notes", "journal"]);
});

test("a hanging unrelated quark does not delay a provider and its consumer", async () => {
  const root = await packages();
  await fixture(root, { id: "unrelated", activation: "hang" });
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home, { activationMs: 500 });
  cleanup.push(() => host.dispose());
  const starting = host.start();
  await expect
    .poll(() => toolValue(host, "matter_consumer_get").catch(() => null))
    .toMatchObject({ value: 0 });
  expect(host.state.quarks.find((quark) => quark.manifest.id === "unrelated")?.status).toBe(
    "starting",
  );
  await starting;
  expect(host.state.quarks.find((quark) => quark.manifest.id === "unrelated")).toMatchObject({
    status: "failed",
    error: expect.any(String),
  });
});

test("cancelling one consumer call reaches its provider without cancelling a peer", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const controller = new AbortController();
  const pending = callNow(
    host,
    "consumer",
    { service: "consumer.agent", member: "waitDependency", input: {} },
    controller.signal,
  );
  const cancelled = expect(pending).rejects.toMatchObject({ code: "ABORTED" });
  const peer = new AbortController();
  const peerPending = callNow(
    host,
    "consumer",
    { service: "consumer.agent", member: "waitDependency", input: {} },
    peer.signal,
  );
  const peerCancelled = expect(peerPending).rejects.toMatchObject({ code: "ABORTED" });
  await expect.poll(() => toolValue(host, "matter_provider_get")).toMatchObject({ waiting: 2 });
  controller.abort(new Error("caller cancelled"));
  await cancelled;
  await expect
    .poll(() => toolValue(host, "matter_provider_get"))
    .toMatchObject({ waiting: 1, cancellations: 1 });
  peer.abort(new Error("peer cancelled"));
  await peerCancelled;
  await expect
    .poll(() => toolValue(host, "matter_provider_get"))
    .toMatchObject({ waiting: 0, cancellations: 2 });
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} }),
  ).resolves.toMatchObject({ value: 0 });
});

test("a provider's coded failure reaches its consumer whole, without sharing a mutable Error", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(
      callNow(host, "consumer", {
        service: "consumer.agent",
        member: "failDependency",
        input: {},
      }),
    ).resolves.toEqual({
      code: "FIXTURE_REFUSED",
      message: "Fixture refuses this request",
      guidance: "Ask for fewer rows.",
      detail: { limit: 3 },
    });
});

test("consumer cleanup can still use its provider before that provider shuts down", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    cleanupDependency: true,
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  await host.dispose();
  await setQuarkEnabled(home, "consumer", false);
  const next = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => next.dispose());
  await next.start();
  await expect(toolValue(next, "matter_provider_get")).resolves.toMatchObject({
    setting: "consumer released",
  });
});

test("an optional provider can be absent, with no warning, without blocking its consumer or granting undeclared services", async () => {
  const root = await packages();
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  // Absent is the person's choice: nothing to warn about.
  expect(host.state.quarks[0], host.state.quarks[0]?.error).toMatchObject({ status: "ready" });
  expect(host.state.quarks[0]?.warnings).toBeUndefined();
  await expect(toolValue(host, "matter_consumer_get")).resolves.toMatchObject({ value: 0 });
  await expect(
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} }),
  ).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    // Not installed, it has no title: the person reads its quark's ID.
    message: "The provider quark isn't installed",
    // The provider never had it, but the consumer's handler ran: its call may have.
    detail: { provider: "provider", state: "unavailable", mayHaveRun: true },
    agentGuidance: expect.stringContaining("matter_quarks"),
  });
});

test("an optional handle fails while its provider starts, naming it by its title, then reaches it", async () => {
  const root = await packages();
  await fixture(root, { id: "provider", title: "Provider Hub", activation: "gated" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  const starting = host.start();
  const read = () =>
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} });
  await untilHost(host, (state) =>
    state.quarks.some((quark) => quark.manifest.id === "consumer" && quark.status === "ready"),
  );
  await expect(read()).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    message: "Provider Hub is still starting",
    detail: { provider: "provider" },
  });
  await releaseProvider(home);
  await starting;
  await expect(read()).resolves.toMatchObject({ value: 0 });
});

test("a running consumer names its provider as it is now: renamed and failed, then off and removed", async () => {
  const root = await packages();
  await fixture(root, { id: "provider", title: "Provider Hub" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const read = () =>
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} });
  await expect(read()).resolves.toMatchObject({ value: 0 });
  const consumerRun = () =>
    host.state.quarks.find((quark) => quark.manifest.id === "consumer")?.run;
  const run = consumerRun();
  // The same exports from the same kit, under another title: only the provider starts again, and fails.
  await fixture(root, { id: "provider", title: "Provider Center", activation: "throw" });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(consumerRun()).toBe(run);
  await expect(read()).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    message: "Provider Center isn't running",
  });
  // Turned off, which starts its consumer again, then removed, which the
  // consumer, staying as it runs, hears too.
  await setQuarkEnabled(home, "provider", false);
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  await expect(read()).rejects.toMatchObject({ message: "Provider Center isn't running" });
  const off = consumerRun();
  const provider = (await loadInstalledQuarks(home)).find(
    (quark) => quark.manifest.id === "provider",
  );
  if (!provider) throw new Error("Missing fixture");
  await removeQuark(home, identityOf(provider));
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(consumerRun()).toBe(off);
  await expect(read()).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    message: "The provider quark isn't installed",
  });
});

test("while its provider starts again for an update, an optional handle says it is starting, not off", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const read = () =>
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} });
  await expect(read()).resolves.toMatchObject({ value: 0 });
  // Another tool can't be swapped in: the provider starts again, slowly.
  await fixture(root, {
    id: "provider",
    operationName: "matter_provider_read",
    activation: "gated",
  });
  const applying = host.apply(await loadInstalledQuarks(home));
  await untilHost(host, (state) =>
    state.quarks.some((quark) => quark.manifest.id === "provider" && quark.status === "starting"),
  );
  await expect(read()).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    detail: { provider: "provider", state: "connecting" },
  });
  await releaseProvider(home);
  await expect(applying).resolves.toBe(true);
  await expect(read()).resolves.toMatchObject({ value: 0 });
});

test("a replacement provider reads as starting even when the old package's cleanup failed", async () => {
  const root = await packages();
  // Cleanup failure stays in the log; the old process exits before its replacement starts.
  await fixture(root, { id: "provider", cleanupFails: true });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const read = () =>
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} });
  await fixture(root, { id: "provider", activation: "gated" });
  const applying = host.apply(await loadInstalledQuarks(home));
  await untilHost(host, (state) =>
    state.quarks.some((quark) => quark.manifest.id === "provider" && quark.status === "starting"),
  );
  await expect(read()).rejects.toMatchObject({ detail: { state: "connecting" } });
  await releaseProvider(home);
  await expect(applying).resolves.toBe(true);
  await expect(read()).resolves.toMatchObject({ value: 0 });
});

test.each(["ready", "disabled", "incompatible", "failed"] as const)(
  "optional providers respect versions and lifecycle when %s",
  async (reason) => {
    const root = await packages();
    const { home } = await fixture(root, {
      id: "consumer",
      dependency: {
        quark: "provider",
        service: "provider.workspace",
        version: reason === "incompatible" ? 2 : 1,
      },
    });
    await fixture(root, {
      id: "provider",
      ...(reason === "failed" ? { activation: "throw" as const } : {}),
    });
    if (reason === "disabled") await setQuarkEnabled(home, "provider", false);
    const host = testHost(await loadInstalledQuarks(home), home);
    cleanup.push(() => host.dispose());
    await host.start();
    expect(host.state.quarks.find((quark) => quark.manifest.id === "consumer")).toMatchObject({
      status: "ready",
    });
    if (reason === "ready") {
      await callNow(host, "provider", {
        service: "provider.workspace",
        member: "increment",
        input: { amount: 9 },
      });
      expect(
        await callNow(host, "consumer", {
          service: "consumer.agent",
          member: "readDependency",
          input: {},
        }),
      ).toMatchObject({ value: 9 });
    } else {
      // Turned off is the person's choice; broken or out of step is a problem.
      const warnings = host.state.quarks.find(
        (quark) => quark.manifest.id === "consumer",
      )?.warnings;
      if (reason === "disabled") expect(warnings).toBeUndefined();
      else expect(warnings?.length).toBeGreaterThan(0);
      await expect(
        callNow(host, "consumer", {
          service: "consumer.agent",
          member: "readDependency",
          input: {},
        }),
      ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    }
  },
);

test("a consumer whose provider serves its version in another shape runs without it, and its calls say which quarks to install again", async () => {
  const root = await packages();
  await fixture(root, { id: "provider", fingerprint: print("b") });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const consumer = host.state.quarks.find((quark) => quark.manifest.id === "consumer");
  expect(consumer).toMatchObject({ status: "ready", warnings: [expect.any(String)] });
  // Both were built with one kit, so both are named, by their titles.
  const refused = callNow(host, "consumer", {
    service: "consumer.agent",
    member: "readDependency",
    input: {},
  });
  await expect(refused).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    message: expect.stringMatching(/consumer.*provider/),
    agentGuidance: expect.stringContaining("provider.workspace v1 has another getState"),
    // The provider never had it, but the consumer's handler ran: its call may have.
    detail: { provider: "provider", state: "unavailable", mayHaveRun: true },
  });
});

test("a running consumer whose provider changes a member in place runs on without it, naming the member, until it is built against the provider as it is", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const dependency = { quark: "provider", service: "provider.workspace" };
  const { home } = await fixture(root, { id: "consumer", dependency });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const provided = () =>
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} });
  const warnings = () =>
    host.state.quarks.find((quark) => quark.manifest.id === "consumer")?.warnings;
  await expect(provided()).resolves.toMatchObject({ value: 0 });
  expect(warnings()).toBeUndefined();

  await fixture(root, { id: "provider", fingerprint: print("b") });
  await host.apply(await loadInstalledQuarks(home));
  expect(warnings()).toEqual([expect.any(String)]);
  await expect(provided()).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    agentGuidance: expect.stringContaining("provider.workspace v1 has another getState"),
  });

  await fixture(root, { id: "consumer", dependency: { ...dependency, fingerprint: print("b") } });
  await host.apply(await loadInstalledQuarks(home));
  expect(warnings()).toBeUndefined();
  await expect(provided()).resolves.toMatchObject({ value: 0 });
});

test("a consumer's refusal follows its provider built again with another kit, though what it exports is the same", async () => {
  const root = await packages();
  const provider = (builtWith: string) =>
    fixture(root, { id: "provider", fingerprint: print("b"), builtWith, marker: builtWith });
  await provider(OLDER_KIT);
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const refused = (stale: "provider" | "both") =>
    misfitRefusal(
      { kind: "changed", service: "provider.workspace", version: 1, member: "getState", stale },
      "consumer",
      "provider",
    );
  const read = () =>
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} });
  // Built with an older kit, the provider is the one to install again.
  await expect(read()).rejects.toMatchObject({ message: refused("provider").message });
  // Built again with the consumer's kit, both are named.
  await provider(KIT);
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  await expect(read()).rejects.toMatchObject({
    message: refused("both").message,
    agentGuidance: refused("both").agentGuidance,
  });
});

test("an interface its manifest does not declare has no provider", async () => {
  const root = await packages();
  const { home, source } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "missing", service: "missing.private" },
  });
  await editPackage(source, (manifest) => ({
    ...manifest,
    optionalDependencies: { missing: { "missing.public": workspace } },
  }));
  await installQuark(home, source);
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  expect(host.state.quarks[0]).toMatchObject({
    status: "failed",
    detail: expect.stringContaining("missing.private"),
  });
});

test("a quark added, updated or turned off changes alone, and the others keep running", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const status = (id: string) =>
    host.state.quarks.find((quark) => quark.manifest.id === id)?.status;
  // Every status the consumer passes through: a restart would show as stopping.
  const seen = new Set<string | undefined>();
  host.subscribe(() => seen.add(status("consumer")));
  const provided = () =>
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} });
  await callNow(host, "provider", {
    service: "provider.workspace",
    member: "increment",
    input: { amount: 2 },
  });

  await fixture(root, { id: "added" });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(status("added")).toBe("ready");
  await expect(provided()).resolves.toMatchObject({ value: 2 });

  // The same interfaces from a new package: it is swapped in while it runs, so
  // it never stops, and its consumer's binding reaches the new code at once.
  const providerSeen = new Set<string | undefined>();
  const stopWatching = host.subscribe(() => providerSeen.add(status("provider")));
  await fixture(root, { id: "provider", marker: "second" });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  stopWatching();
  expect([...providerSeen]).toEqual(["stopping", "starting", "ready"]);
  await expect(provided()).resolves.toMatchObject({ value: 0, marker: "second" });
  await expect(toolValue(host, "matter_provider_get")).resolves.toMatchObject({ value: 0 });

  await setQuarkEnabled(home, "added", false);
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(status("added")).toBe("disabled");
  expect([...seen]).toEqual(["ready"]);

  // Other interfaces under a running consumer: the consumer starts again with
  // them, and runs without the provider, saying why.
  await fixture(root, { id: "provider", exports: { "provider.workspace": 2 } });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(seen).toContain("stopping");
  expect(status("provider")).toBe("ready");
  // Named as the person knows the provider, never by its interface's ID.
  const provider = host.state.quarks.find((quark) => quark.manifest.id === "provider");
  const consumer = host.state.quarks.find((quark) => quark.manifest.id === "consumer");
  expect(consumer).toMatchObject({
    status: "ready",
    warnings: [expect.stringContaining(provider?.manifest.title ?? "?")],
  });
  expect(consumer?.warnings?.join()).not.toContain("provider.workspace");
});

test("a changed quark exits before its replacement starts", async () => {
  const root = await packages();
  const { home } = await fixture(root, { id: "journal", marker: "1", journal: true });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const pid = async () =>
    (
      (await callNow(host, "journal", {
        service: "journal.workspace",
        member: "getState",
        input: {},
      })) as {
        pid: number;
      }
    ).pid;
  const before = await pid();
  await fixture(root, { id: "journal", marker: "2", journal: true });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(await pid()).not.toBe(before);
  expect(() => process.kill(before, 0)).toThrow();
  const journal = await readFile(join(home, "quarks", "journal", "journal.txt"), "utf8");
  expect(journal.trim().split("\n")).toEqual(["start 1", "stop 1", "start 2"]);
});

test("a consumer updated to the interface version its provider offers connects to it", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace", version: 2 },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const provided = () =>
    callNow(host, "consumer", { service: "consumer.agent", member: "readDependency", input: {} });
  await expect(provided()).rejects.toThrow();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace", version: 1 },
  });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  await expect.poll(() => provided().catch(() => undefined)).toMatchObject({ value: 0 });
});

test("a consumer added after its provider failed connects when a new package of it starts", async () => {
  const root = await packages();
  const { home } = await fixture(root, { id: "provider", activation: "throw" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  await fixture(root, { id: "provider" });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  await expect
    .poll(() =>
      callNow(host, "consumer", {
        service: "consumer.agent",
        member: "readDependency",
        input: {},
      }).catch(() => undefined),
    )
    .toMatchObject({ value: 0 });
});

test("a package that doesn't stop cleanly ends with its process, and its replacement starts afresh", async () => {
  const root = await packages();
  const { home } = await fixture(root, { id: "leaky", cleanupFails: true });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose().catch(() => {}));
  await host.start();
  const before = (await toolValue(host, "matter_leaky_get")) as { pid: number };
  await fixture(root, { id: "leaky", operationName: "matter_leaky_count" });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  // What the old package held went with its process, so nothing is held beside the new one.
  expect(host.state.quarks.find((quark) => quark.manifest.id === "leaky")?.status).toBe("ready");
  const after = (await toolValue(host, "matter_leaky_count")) as { pid: number };
  expect(after.pid).not.toBe(before.pid);
});

test("a quark its consumer uses, removed and installed again, starts afresh, without its secrets", async () => {
  const root = await packages();
  await fixture(root, { id: "vault" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "vault", service: "vault.workspace" },
  });
  const run = Effect.runPromiseWith(
    await runOnHome(home, QuarkSecrets.layer)(Effect.context<QuarkSecrets>()),
  );
  const secrets = await run(QuarkSecrets);
  const host = testHost(await loadInstalledQuarks(home), home, {
    async secrets(quarkId, request, signal) {
      if (request.action === "get")
        return run(secrets.get(quarkId.installation, request.key), { signal: signal });
      if (request.action === "set")
        await run(secrets.set(quarkId.installation, request.key, request.value), {
          signal: signal,
        });
      return undefined;
    },
  });
  cleanup.push(() => host.dispose());
  await host.start();
  const vault = (member: string, input: JsonValue) =>
    callNow(host, "vault", { service: "vault.workspace", member, input });
  await vault("setSecret", { key: "token", value: "hunter2" });
  const before = (await vault("getState", {})) as { pid: number };

  // Removed, it stops, and its consumer starts again without it.
  const removed = (await loadInstalledQuarks(home)).find((quark) => quark.manifest.id === "vault");
  if (!removed) throw new Error("Missing fixture");
  await removeQuark(home, identityOf(removed));
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  await expect(vault("getState", {})).rejects.toBeDefined();
  // Installed again under its ID, even from the same package.
  await fixture(root, { id: "vault" });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);

  await expect(vault("getSecret", { key: "token" })).resolves.toBeNull();
  expect(((await vault("getState", {})) as { pid: number }).pid).not.toBe(before.pid);
});

test("an updated tool checks its new input schema", async () => {
  const root = await packages();
  const { home, source } = await fixture(root, { id: "tooled" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();

  // The same code, whose tool now needs an input the old check never asked for.
  await editPackage(source, (manifest) => ({
    ...manifest,
    operations: (manifest.operations as { inputSchema: object }[]).map((tool) => ({
      ...tool,
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
        additionalProperties: false,
      },
    })),
  }));
  await installQuark(home, source);
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);

  await expect(host.query("matter_tooled_get", {})).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
});

test("a tool call checks the ready package's permission after an update", async () => {
  const root = await packages();
  const { home, source } = await fixture(root, { id: "tooled" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const before = (await toolValue(host, "matter_tooled_get")) as { pid: number };

  // The same code, whose tool now acts as the person.
  await editPackage(source, (manifest) => ({
    ...manifest,
    permissions: [{ id: "act", title: "Act as the person" }],
    operations: (manifest.operations as object[]).map((tool) => ({ ...tool, permission: "act" })),
  }));
  await installQuark(home, source);
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);

  await expect(host.query("matter_tooled_get", {})).rejects.toMatchObject({
    code: "PERMISSION_OFF",
  });
  // It started again on the new package rather than taking it while it ran.
  const state = await callNow(host, "tooled", {
    service: "tooled.workspace",
    member: "getState",
    input: {},
  });
  expect((state as { pid: number }).pid).not.toBe(before.pid);
});

test("a dependency write whose provider dies reports that it may have run", async () => {
  const root = await packages();
  await fixture(root, { id: "provider" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  const file = join(root, "written.txt");
  await expect(
    callNow(host, "consumer", {
      service: "consumer.agent",
      member: "writeDependency",
      input: { file },
    }),
  ).rejects.toMatchObject({
    code: "DEPENDENCY_UNAVAILABLE",
    detail: { provider: "provider", mayHaveRun: true },
    guidance: expect.any(String),
  });
  expect(await readFile(file, "utf8")).toBe("written");
});

test("main marks a dependency call it refuses before dispatch as never run, naming the provider by its title", async () => {
  const root = await packages();
  await fixture(root, { id: "provider", title: "Provider Hub", activation: "throw" });
  const { home } = await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  // Its consumer's warning names it as the person knows it.
  expect(host.state.quarks.find((quark) => quark.manifest.id === "consumer")?.warnings).toContain(
    "Optional quark failed to start: Provider Hub",
  );
  // Go through main even while the optional handle would refuse locally.
  await expect(
    callNow(host, "consumer", {
      service: "consumer.agent",
      member: "rawDependency",
      input: {},
    }),
  ).resolves.toMatchObject({
    ok: false,
    error: {
      code: "DEPENDENCY_UNAVAILABLE",
      message: "Provider Hub isn't running",
      guidance: "Settings → Quarks says why.",
      detail: { provider: "provider", mayHaveRun: false },
    },
  });
});

test("a call carries the agent behind it absolutely, through every quark it reaches, and each quark hears what changes about it", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    operationMember: "askAgentBehind",
  });
  const { home } = await fixture(root, { id: "provider", operationMember: "agentHere" });
  const installed = await loadInstalledQuarks(home);
  const installationOf = (id: string) =>
    installed.find((quark) => quark.manifest.id === id)?.installation ?? "missing";
  let access: "own" | "asks" = "own";
  const host = testHost(installed, home, {
    agentAccess: async () => access,
    describeAgent: async ({ installation }) => ({
      record: "r1",
      quark:
        installation === installationOf("consumer")
          ? { id: "consumer", title: "Consumer" }
          : { id: "provider", title: "Provider" },
      name: "K",
    }),
  });
  cleanup.push(() => host.dispose());
  await host.start();
  const behind = (quark: string, agent: Parameters<typeof host.runTool>[5]) =>
    host
      .runTool(quark, `matter_${quark}_get`, {}, undefined, undefined, agent)
      .then((result) =>
        JSON.parse((result as { content: { text: string }[] }).content[0]?.text ?? "null"),
      );
  // An outside client's agent, at the provider through the consumer.
  expect(await behind("consumer", outsideCaller("s9", "Claude Code"))).toEqual({
    id: "outside:s9",
    kind: "outside",
    session: "s9",
    // As its client called itself as it connected: what a card shows asked.
    name: "Claude Code",
    access: "own",
  });
  // The consumer's own agent is never the provider's of the same key.
  const consumers = await behind(
    "consumer",
    quarkCaller({ installation: installationOf("consumer"), key: "k1" }, "r1"),
  );
  const providers = await behind(
    "provider",
    quarkCaller({ installation: installationOf("provider"), key: "k1" }, "r1"),
  );
  // All the provider hears of the consumer's agent: whose it is and its name
  // as Matter's record has them, and no installation or key.
  expect(consumers).toEqual({
    id: expect.any(String),
    kind: "quark",
    quark: { id: "consumer", title: "Consumer" },
    name: "K",
    access: "own",
  });
  expect(providers).toMatchObject({ kind: "quark", quark: { id: "provider" } });
  expect(consumers.id).not.toBe(providers.id);
  // How the person lets it work changed; then its client left.
  access = "asks";
  await host.refreshCallAgents();
  host.callAgentGone((agent) => agent.kind === "outside");
  const heard = (quark: string) =>
    callNow(host, quark, { service: `${quark}.workspace`, member: "heardAgents", input: {} });
  await expect
    .poll(() => heard("provider"))
    .toEqual(
      expect.arrayContaining([
        { agent: "outside:s9", access: "asks" },
        { agent: "outside:s9", gone: true },
        { agent: providers.id, access: "asks" },
      ]),
    );
  expect(await heard("consumer")).toEqual(
    expect.arrayContaining([
      { agent: "outside:s9", gone: true },
      { agent: consumers.id, access: "asks" },
    ]),
  );
});

test("work a call starts as the quark's own reaches its provider after the call ended, as the quark's, and can't open its window", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
    operationMember: "askAgentBehindLaterAsQuark",
  });
  const { home } = await fixture(root, { id: "provider" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  // Opening the window is refused inside it even while the call runs, as from start.
  await expect(
    host.runTool("consumer", "matter_consumer_get", {}, undefined, undefined, outsideCaller("s9")),
  ).resolves.toMatchObject({ content: [{ text: "OPEN_OUTSIDE_CALL" }] });
  const later = () =>
    callNow(host, "consumer", { service: "consumer.workspace", member: "heardLater", input: {} });
  await writeFile(join(quarkDataDir(home, "consumer"), "release-later"), "");
  // The provider heard it as the quark's own: no agent behind it.
  expect(await later()).toEqual([null]);
});

test("a quark keeps hearing about every agent that called it, however many have", async () => {
  const root = await packages();
  const { home } = await fixture(root, { id: "provider", operationMember: "agentHere" });
  let access: "own" | "asks" = "own";
  const host = testHost(await loadInstalledQuarks(home), home, { agentAccess: async () => access });
  cleanup.push(() => host.dispose());
  await host.start();
  for (let each = 0; each < 520; each += 1)
    await host.runTool(
      "provider",
      "matter_provider_get",
      {},
      undefined,
      undefined,
      outsideCaller(`s${each}`),
    );
  access = "asks";
  await host.refreshCallAgents();
  const heard = () =>
    callNow(host, "provider", { service: "provider.workspace", member: "heardAgents", input: {} });
  await expect.poll(async () => ((await heard()) as unknown[]).length).toBe(520);
  expect(await heard()).toContainEqual({ agent: "outside:s0", access: "asks" });
});

test("a call into another quark made in a call the host no longer has is refused, never run as the quark's own", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const { home } = await fixture(root, { id: "provider" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  await expect(
    callNow(host, "consumer", {
      service: "consumer.agent",
      member: "rawDependencyDuring",
      input: {},
    }),
  ).resolves.toMatchObject({ ok: false, error: { code: "ABORTED" } });
});

test("a refused undeclared Use does not enrol its provider to hear about the calling agent", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "refused", service: "refused.workspace", undeclared: true },
    operationMember: "rawDependencyInCall",
  });
  await fixture(root, {
    id: "declared",
    dependency: { quark: "provider", service: "provider.workspace" },
    operationMember: "rawDependencyInCall",
  });
  await fixture(root, { id: "refused" });
  const { home, installed } = await fixture(root, { id: "provider" });
  let access: "own" | "asks" = "own";
  const host = testHost(installed, home, { agentAccess: async () => access });
  cleanup.push(() => host.dispose());
  await host.start();
  const ask = async (quark: string) => {
    const result = CallToolResultSchema.parse(
      await host.runTool(
        quark,
        `matter_${quark}_get`,
        {},
        undefined,
        undefined,
        outsideCaller("s9"),
      ),
    );
    const first = result.content[0];
    return JSON.parse(first?.type === "text" ? first.text : "null");
  };
  expect(await ask("consumer")).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining("Undeclared dependency interface") },
  });
  expect(await ask("declared")).toEqual({ ok: true });
  access = "asks";
  await host.refreshCallAgents();
  host.callAgentGone(() => true);
  // A reply from each process follows the changes sent on its channel.
  for (const quark of ["consumer", "declared", "provider"])
    expect(
      await callNow(host, quark, {
        service: `${quark}.workspace`,
        member: "awaitAgentGone",
        input: { agent: "outside:s9" },
      }),
    ).toEqual([
      { agent: "outside:s9", access: "asks" },
      { agent: "outside:s9", gone: true },
    ]);
  expect(
    await callNow(host, "refused", {
      service: "refused.workspace",
      member: "heardAgents",
      input: {},
    }),
  ).toEqual([]);
});

test("restarting quarks settles when a live update introduces a dependency cycle between a provider and its consumer", async () => {
  const root = await packages();
  await fixture(root, {
    id: "consumer",
    dependency: { quark: "provider", service: "provider.workspace" },
  });
  const { home } = await fixture(root, { id: "provider" });
  const host = testHost(await loadInstalledQuarks(home), home);
  cleanup.push(() => host.dispose());
  await host.start();
  expect(host.state.quarks.map((quark) => quark.status)).toEqual(["ready", "ready"]);

  // Reinstall only provider, adding a dependency on consumer.workspace with exports unchanged.
  await fixture(root, {
    id: "provider",
    dependency: { quark: "consumer", service: "consumer.workspace" },
  });
  await expect(host.apply(await loadInstalledQuarks(home))).resolves.toBe(true);
  expect(host.state.quarks.find((quark) => quark.manifest.id === "provider")).toMatchObject({
    status: "failed",
    error: "It and consumer need each other",
  });
  expect(host.state.quarks.find((quark) => quark.manifest.id === "consumer")).toMatchObject({
    status: "ready",
  });

  // Restart settles rather than deadlocking on the mutual dependency.
  await host.restart();
  expect(host.state.hostStatus).toBe("ready");
  expect(host.state.quarks.find((quark) => quark.manifest.id === "provider")).toMatchObject({
    status: "failed",
    error: "It and consumer need each other",
  });
  expect(host.state.quarks.find((quark) => quark.manifest.id === "consumer")).toMatchObject({
    status: "failed",
    error: "It and provider need each other",
  });
});
