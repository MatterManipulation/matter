import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { afterEach, expect, test } from "vitest";
import { MATTER_AGENT, quarkCaller } from "../src/quark-host/callers.ts";
import type {
  ConfirmationInput,
  ConfirmationOutcome,
  RequestCaller,
} from "../src/sdk/confirmations.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { QuarkChange } from "../src/sdk/desktop.ts";
import { problemOf } from "../src/sdk/errors.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentQuarkRestart, agentQuarkSwitch } from "../src/server/agent-quarks.ts";
import { unmoved } from "../src/unmoved.ts";
import { askOf } from "./confirmations-of.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { fixture } from "./fixture.ts";
import { installQuark, loadInstalledQuarks, setQuarkEnabled } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Matter's quark switch and Start again as the endpoint serves them, over
 * a home with one quark, Notes, and main's registry; the person's answers
 * to its cards in order, a function answering after what they do meanwhile. */
async function bench(
  states: () => QuarkDescriptor[] = () => [],
  /** What starting a quark again does to how it stands. */
  started: () => void = () => {},
) {
  const root = await tempFolder("agent-quark-switches");
  const { home, source } = await fixture(root, { id: "notes", title: "Notes" });
  const answers: (ConfirmationOutcome | (() => Promise<ConfirmationOutcome>))[] = [];
  const cards: ConfirmationInput[] = [];
  const confirm = (input: ConfirmationInput, _signal: AbortSignal, _caller?: RequestCaller) => {
    cards.push(input);
    const answer = answers.shift() ?? { decision: "timeout" };
    return {
      waiting: true,
      outcome: Promise.resolve(typeof answer === "function" ? answer() : answer),
    };
  };
  const installed = unmoved(() => loadInstalledQuarks(home));
  /** A change of the set as main's change lane answers it. */
  const changed = (work: () => Promise<unknown>) =>
    unmoved(async (): Promise<QuarkChange> => {
      try {
        await work();
        return { ok: true, quarks: { quarks: [] } as never };
      } catch (error) {
        return { ok: false, problem: problemOf(error) };
      }
    });
  const startedAgain: string[] = [];
  const switches = askOf(
    agentQuarkSwitch({
      installed,
      setEnabled: (target, on) => changed(() => setQuarkEnabled(home, target, on)),
    }),
    confirm,
  );
  // One for the bench's life, as main makes one: it paces a quark's restarts.
  const clock = { ms: 0 };
  const restart = agentQuarkRestart({
    quarks: Effect.sync(states),
    startAgain: (id) =>
      changed(async () => {
        startedAgain.push(id);
        started();
      }),
    now: Effect.sync(() => clock.ms),
  });
  const restarts = (request: { quark: string }) => Effect.runPromise(restart(request));
  const tools = testTools(home, {
    state: { hostStatus: "ready", quarks: [] } as never,
    main: { quarkSwitches: switches, quarkRestarts: restarts },
  });
  cleanups.push(() => tools.dispose());
  const json = async (name: string, input: unknown, caller = MATTER_AGENT) =>
    JSON.parse(
      ((await tools.call(name, input, agentRequest(caller))).content[0] as { text: string }).text,
    ) as Record<string, unknown>;
  return {
    home,
    source,
    answers,
    cards,
    clock,
    startedAgain,
    json,
    /** A call that answers with a task, then what the agent hears once it ends. */
    async settle(name: string, input: unknown, caller = MATTER_AGENT) {
      const answer = await json(name, input, caller);
      expect(answer).toMatchObject({ ok: true, task: expect.stringMatching(/^t-/) });
      await tools.tasks.ended(answer.task as string);
      return JSON.parse(
        (tools.tasks.status(answer.task as string, caller).content[0] as { text: string }).text,
      ) as Record<string, unknown>;
    },
    enabled: async () =>
      (await loadInstalledQuarks(home)).find((one) => one.manifest.id === "notes")?.enabled,
  };
}

test("an agent turns a quark off on the person's yes alone, the card naming it and what stops", async () => {
  const world = await bench();
  world.answers.push({ decision: "cancelled" });
  expect(await world.settle(MATTER_TOOLS.quarkSwitch, { quark: "notes", on: false })).toMatchObject(
    {
      ok: false,
      code: "DECLINED",
    },
  );
  expect(await world.enabled()).toBe(true);
  expect(world.cards[0]).toMatchObject({ title: "Turn off Notes?", confirmLabel: "Turn off" });
  expect(world.cards[0]?.summary).toContain("stops");

  world.answers.push({ decision: "confirmed" });
  expect(await world.settle(MATTER_TOOLS.quarkSwitch, { quark: "notes", on: false })).toEqual({
    on: false,
  });
  expect(await world.enabled()).toBe(false);

  // Turning it on asks too.
  world.answers.push({ decision: "confirmed" });
  expect(await world.settle(MATTER_TOOLS.quarkSwitch, { quark: "notes", on: true })).toEqual({
    on: true,
  });
  expect(world.cards[2]).toMatchObject({ title: "Turn on Notes?", confirmLabel: "Turn on" });
  expect(await world.enabled()).toBe(true);
});

test("a quark already where it is asked to be answers at once, asking nobody, and an unknown one is refused unasked", async () => {
  const world = await bench();
  expect(await world.json(MATTER_TOOLS.quarkSwitch, { quark: "notes", on: true })).toEqual({
    on: true,
  });
  expect(await world.json(MATTER_TOOLS.quarkSwitch, { quark: "nothing", on: false })).toMatchObject(
    { ok: false, code: "UNKNOWN_QUARK" },
  );
  expect(world.cards).toEqual([]);
});

test("the switch acts on the installation and package its card showed: one updated meanwhile stays on", async () => {
  const world = await bench();
  world.answers.push(async () => {
    // A new package of it installs while the person decides.
    await writeFile(join(world.source, "changed.txt"), "another package");
    await installQuark(world.home, world.source);
    return { decision: "confirmed" };
  });
  expect(await world.settle(MATTER_TOOLS.quarkSwitch, { quark: "notes", on: false })).toMatchObject(
    {
      ok: false,
      code: "QUARK_CHANGED",
    },
  );
  expect(await world.enabled()).toBe(true);
});

test("a quark's own agent turning it off is told on the card that it stops too", async () => {
  const world = await bench();
  const [notes] = await loadInstalledQuarks(world.home);
  const own = quarkCaller(
    { installation: notes?.installation ?? "", key: "writer" },
    "a".repeat(32),
  );
  world.answers.push({ decision: "cancelled" }, { decision: "cancelled" });
  await world.settle(MATTER_TOOLS.quarkSwitch, { quark: "notes", on: false }, own);
  await world.settle(MATTER_TOOLS.quarkSwitch, { quark: "notes", on: false });
  expect(world.cards[0]?.rows).toContainEqual(
    expect.objectContaining({ label: "This agent", warn: true }),
  );
  expect(world.cards[1]?.rows.map((row) => row.label)).not.toContain("This agent");
});

const described = (
  status: QuarkDescriptor["status"],
  { rebuild, error }: Pick<QuarkDescriptor, "rebuild" | "error"> = {},
) =>
  ({
    manifest: { id: "notes", title: "Notes" },
    status,
    enabled: status !== "disabled",
    ...(rebuild ? { rebuild } : {}),
    ...(error ? { error } : {}),
  }) as QuarkDescriptor;

test("an agent starts a failed quark again, unasked, and hears how it stands; one that hasn't failed is left as it is", async () => {
  let now: QuarkDescriptor[] = [described("ready")];
  let afterStart: QuarkDescriptor[] = [];
  const world = await bench(
    () => now,
    () => {
      now = afterStart;
    },
  );
  expect(await world.json(MATTER_TOOLS.quarkRestart, { quark: "notes" })).toMatchObject({
    ok: false,
    code: "QUARK_NOT_FAILED",
  });
  now = [described("disabled")];
  expect(await world.json(MATTER_TOOLS.quarkRestart, { quark: "notes" })).toMatchObject({
    ok: false,
    code: "QUARK_NOT_FAILED",
    guidance: expect.stringContaining(MATTER_TOOLS.quarkSwitch),
  });
  expect(await world.json(MATTER_TOOLS.quarkRestart, { quark: "nothing" })).toMatchObject({
    ok: false,
    code: "UNKNOWN_QUARK",
  });
  expect(world.startedAgain).toEqual([]);

  now = [described("failed", { error: "It couldn't start" })];
  afterStart = [described("ready")];
  expect(await world.json(MATTER_TOOLS.quarkRestart, { quark: "notes" })).toEqual({
    status: "ready",
  });
  // One that fails again says so, and why: never as if it ran.
  now = [described("failed", { error: "It couldn't start" })];
  afterStart = [described("failed", { error: "It couldn't start again" })];
  expect(await world.json(MATTER_TOOLS.quarkRestart, { quark: "notes" })).toEqual({
    status: "failed",
    problem: "It couldn't start again",
  });
  // It just failed again: an agent's next start waits, so a loop can't start
  // it over and over (its start may ask an upstream or run npm).
  now = [described("failed", { error: "It couldn't start again" })];
  afterStart = [described("ready")];
  expect(await world.json(MATTER_TOOLS.quarkRestart, { quark: "notes" })).toMatchObject({
    ok: false,
    code: "QUARK_RESTART_TOO_SOON",
    guidance: expect.stringContaining("10 s"),
  });
  expect(world.startedAgain).toEqual(["notes", "notes"]);
  world.clock.ms += 10_000;
  // One whose build for this Matter failed is started again too: it builds again.
  now = [described("unavailable", { rebuild: { failed: { message: "npm was offline" } } })];
  afterStart = [described("ready")];
  expect(await world.json(MATTER_TOOLS.quarkRestart, { quark: "notes" })).toEqual({
    status: "ready",
  });
  expect(world.startedAgain).toEqual(["notes", "notes", "notes"]);
  expect(world.cards).toEqual([]);
});
