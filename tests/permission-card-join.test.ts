// Matter's card turning an undecided allowed action on, in main's real graph
// on Node (`owners`) with the fixture quark in a real process: each kind of
// agent that meets it, what the queue holds of it, the person's answer from
// Matter's window through the real door, what that writes to
// `permissions.json`, and who else can't answer it. Each waits on events alone.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { afterEach, expect, test } from "vitest";
import { COMPUTER_TOOL_PATH } from "../src/contract/computer-agents.ts";
import { Connections } from "../src/door/connections.ts";
import { Devices } from "../src/door/devices.ts";
import type { Answer } from "../src/door/dispatch.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { saveAgentSettings } from "../src/home/agent-settings.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { saveDescriptor } from "../src/home/quark-agents.ts";
import { AgentTools } from "../src/quark-host/agent-tools.ts";
import {
  type Caller,
  MATTER_AGENT,
  outsideCaller,
  quarkCaller,
} from "../src/quark-host/callers.ts";
import { quarkDataDir } from "../src/quark-host/data-folder.ts";
import { EndpointAccess } from "../src/quark-host/endpoint-access.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Scripts } from "../src/quark-host/scripts.ts";
import { Tasks } from "../src/quark-host/tasks.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { failureContent } from "../src/sdk/mcp-results.ts";
import { Confirmations } from "../src/server/confirmations.ts";
import { WindowDoor } from "../src/server/window-door.ts";
import { fixture } from "./fixture.ts";
import { installQuark } from "./home.ts";
import { owners } from "./main-owners.ts";
import { outsideSession } from "./outside-session.ts";
import { editPackage } from "./package-fixture.ts";
import { CODE } from "./pairing-fixture.ts";
import { tailscaleIn } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

type Runtime = ManagedRuntime.ManagedRuntime<unknown, unknown>;
const running: Runtime[] = [];
afterEach(async () => {
  for (const runtime of running.splice(0)) await runtime.dispose();
});

const TITLE = "Turn on “Act as the person” for Notes?";

/** The fixture quark "Notes", under "Act as the person": `get` alone, or
 * also `record`, and `record_asking`, which asks the person itself. */
async function notes(several: boolean, before?: (home: string) => Promise<void>) {
  const root = await tempFolder("join-permission-card");
  const { home, source, installed } = await fixture(root, {
    title: "Notes",
    thisRuntime: true,
    permission: "act",
  });
  const manifest = installed[0]?.manifest;
  if (!manifest) throw new Error("The fixture installs");
  const [get] = manifest.operations;
  const declared = manifest.services?.["fixture.agent"] as Record<string, { input: unknown }>;
  const tool = (name: string, title: string, member: string, extra = {}) => ({
    ...get,
    name: `matter_fixture_${name}`,
    title,
    description: title,
    effect: "write",
    member,
    permission: "act",
    annotations: {},
    inputSchema: declared[member]?.input,
    ...extra,
  });
  const recordInput = declared.record?.input as {
    properties: Record<string, Record<string, unknown>>;
  };
  await editPackage(source, (written) => ({
    ...written,
    operations: [
      { ...get, permission: "act" },
      ...(several
        ? [
            tool("record", "Record a name", "record", {
              inputSchema: {
                ...recordInput,
                properties: {
                  ...recordInput.properties,
                  token: { ...recordInput.properties.token, writeOnly: true },
                },
              },
            }),
            tool("record_asking", "Record after asking", "recordAsking", {
              _meta: { "matter/asksThePerson": true },
            }),
            // Marked as reading alone, though its handler asks the person.
            tool("read_asking", "Read after asking", "recordAsking", { effect: "read" }),
            // Seen and called only by the quark's own agents.
            tool("record_own", "Record for its own agents", "record", { ownAgents: true }),
          ]
        : []),
    ],
  }));
  await installQuark(home, source);
  await before?.(home);
  return { home, ...(await matter(home)) };
}

/** Main's owners over `home`, with Matter's window connected: `ask` sends
 * what its page would, on its connection. */
async function matter(home: string) {
  const { server } = await owners(home, {});
  const runtime = ManagedRuntime.make(server);
  running.push(runtime as Runtime);
  await runtime.context();
  const scope = Effect.runSync(Scope.make());
  const connection = runtime.runSync(
    Connections.use((connections) => connections.open("window", testSides().sides)).pipe(
      Scope.provide(scope),
    ),
  );
  const read = (answer: Answer) => (answer.ok ? answer.value : answer.failure);
  const ask = (channel: string, ...args: unknown[]): Promise<unknown> =>
    runtime
      .runPromise(WindowDoor.use(({ door }) => door.dispatch(connection, channel, args)))
      .then(read);
  const quarks = await runtime.runPromise(
    QuarkStates.use((states) =>
      SubscriptionRef.changes(states.state).pipe(
        Stream.filter((state) => state.quarks.every((quark) => quark.status === "ready")),
        Stream.runHead,
      ),
    ),
  );
  const quark = Option.getOrThrow(quarks).quarks[0] as QuarkDescriptor;
  /** The cards waiting, once `count` do. */
  const cards = (count: number) =>
    runtime.runPromise(
      Confirmations.use((confirmations) =>
        confirmations.changes.pipe(
          Stream.filter((waiting) => waiting.length === count),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        ),
      ),
    ) as Promise<readonly ConfirmationRequest[]>;
  /** An agent's direct call of the tool `name`, as `caller`: its fiber, to
   * join or stop as its turn does. */
  const call = (caller: Caller, name: string, input: unknown = {}, turns?: string[]) =>
    runtime.runFork(
      AgentTools.use((tools) =>
        tools.runTool(
          quark.manifest.id,
          name,
          input,
          turns && ((turn) => void turns.push(turn)),
          caller,
        ),
      ),
    );
  const outcome = (fiber: Fiber.Fiber<unknown, unknown>) =>
    runtime
      .runPromise(Fiber.await(fiber))
      .then((exit) =>
        Exit.isSuccess(exit)
          ? { value: exit.value }
          : { error: Option.getOrUndefined(Exit.findErrorOption(exit)) },
      );
  const grants = async () =>
    JSON.parse(await readFile(join(home, "permissions.json"), "utf8").catch(() => "{}"))
      .installations?.[quark.installation] as Record<string, boolean> | undefined;
  const ran = () =>
    readFile(join(quarkDataDir(home, "fixture"), "calls.txt"), "utf8").catch(() => "");
  return { runtime, ask, quark, cards, call, outcome, grants, ran };
}

test("each kind of agent's direct call raises Matter's card, named for who asked; one whose turn stops writes nothing and runs nothing", async () => {
  const world = await notes(true, async (home) => {
    await mkdir(join(home, "agent"), { recursive: true });
    await writeFile(join(home, "agent", "engine.json"), JSON.stringify({ engine: "claude" }));
  });
  const { runtime, quark, cards, call, grants, ran } = world;
  const record = "a".repeat(32);
  await runtime.runPromise(
    saveDescriptor(
      world.home,
      quark.installation,
      "writer",
      { name: "Fix login", engine: "codex", folder: world.home },
      record,
    ) as Effect.Effect<void, unknown>,
  );
  const callers: [Caller, string][] = [
    [MATTER_AGENT, "Claude, in “Matter's agent”"],
    [
      quarkCaller({ installation: quark.installation, key: "writer" }, record),
      "Codex, in “Fix login”",
    ],
    [outsideCaller("s1", "Cursor"), "Cursor, outside Matter"],
    [{ kind: "computer", device: "d1", name: "Studio" }, "An agent on Studio"],
  ];
  for (const [caller, asker] of callers) {
    const asking = call(caller, "matter_fixture_record", { name: "Ada" });
    const [card] = await cards(1);
    expect(card).toMatchObject({
      title: TITLE,
      rows: [],
      confirmLabel: "Turn on and do this",
      declineLabel: "Keep off",
      permission: {
        askedBy: asker,
        call: { title: "Record a name", fields: [{ name: "name", value: "Ada" }] },
      },
    });
    // The agent's turn stops, or its client goes: the card goes, unanswered.
    await runtime.runPromise(Fiber.interrupt(asking));
    await cards(0);
    expect((await grants())?.act).toBeUndefined();
  }
  expect(await ran()).toBe("");
});

test("What stays on is every tool the switch covers in the installed package, by the manifest", async () => {
  const one = await notes(false);
  const lone = one.call(MATTER_AGENT, "matter_fixture_get");
  expect((await one.cards(1))[0]?.permission).toMatchObject({
    quark: "Notes",
    action: "Act as the person",
    asks: false,
    covers: [{ title: "Read fixture", asks: false }],
  });
  await one.runtime.runPromise(Fiber.interrupt(lone));
  const several = await notes(true);
  const asking = several.call(MATTER_AGENT, "matter_fixture_record_asking", { name: "Ada" });
  const [card] = await several.cards(1);
  expect(card).toMatchObject({ confirmLabel: "Turn on" });
  expect(card?.permission).toMatchObject({
    quark: "Notes",
    action: "Act as the person",
    asks: true,
    call: { title: "Record after asking" },
    covers: [
      { title: "Read fixture", asks: false },
      { title: "Record a name", asks: false },
      { title: "Record after asking", asks: true },
      { title: "Read after asking", asks: false },
      { title: "Record for its own agents", asks: false },
    ],
  });
  await several.runtime.runPromise(Fiber.interrupt(asking));
});

test("the person's yes from Matter's window writes true, then runs this exact call once, with the input as it was asked", async () => {
  const { ask, cards, call, outcome, grants, ran } = await notes(true);
  const input = { name: "Ada", token: "s3cret" };
  const turns: string[] = [];
  const asking = call(MATTER_AGENT, "matter_fixture_record", input, turns);
  const [card] = await cards(1);
  // The secret the call carries is masked where the person reads it.
  expect(card?.permission?.call.fields).toEqual([
    { name: "name", value: "Ada" },
    { name: "token", value: "••••••", masked: true },
  ]);
  // The caller's object changes after the card was raised: the call runs as asked.
  input.name = "Eve";
  expect(await grants()).toBeUndefined();
  expect(
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }),
  ).toEqual({ ok: true });
  expect(await outcome(asking)).toMatchObject({
    value: { content: [{ text: "Ada" }] },
  });
  expect((await grants())?.act).toBe(true);
  expect(await ran()).toBe('ran {"name":"Ada","token":"s3cret"}\n');
  // The agent's turn heard that it waited on the person, and their yes.
  expect(turns).toEqual(["asking", "confirmed"]);
  // On for every tool it covers: the next call asks nothing.
  expect(await outcome(call(MATTER_AGENT, "matter_fixture_record", { name: "Bo" }))).toMatchObject({
    value: { content: [{ text: "Bo" }] },
  });
  expect(
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }),
  ).toEqual({ ok: false });
});

test("for a tool that asks itself, its handler starts only after the yes that turns it on, then asks", async () => {
  const { ask, cards, call, outcome, grants, ran } = await notes(true);
  const asking = call(MATTER_AGENT, "matter_fixture_record_asking", { name: "Ada" });
  const [card] = await cards(1);
  expect(await ran()).toBe("");
  await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" });
  expect((await grants())?.act).toBe(true);
  const [own] = await cards(1).then((all) =>
    all[0]?.id === card?.id ? cards(1) : (all as readonly ConfirmationRequest[]),
  );
  expect(own).toMatchObject({ title: "Record Ada?", confirmLabel: "Record" });
  expect(own?.permission).toBeUndefined();
  expect(await ran()).toBe("started Ada\n");
  await ask("matter.confirmations.resolve", { id: own?.id, decision: "confirmed" });
  expect(await outcome(asking)).toMatchObject({ value: { content: [{ text: "Ada" }] } });
  expect(await ran()).toBe('started Ada\nran {"name":"Ada"}\n');
});

test("a script's call is refused while its action isn't on, and no card asks for it", async () => {
  const { runtime, ask, cards, call, grants } = await notes(true);
  const run = (tool: string, input = "{}") =>
    runtime.runPromise(
      Effect.flip(
        Scripts.use((scripts) =>
          scripts.run(`return await call("${tool}", ${input})`, null, MATTER_AGENT),
        ),
      ),
    );
  expect(await run("matter_fixture_get")).toMatchObject({
    problem: expect.stringContaining("PERMISSION_OFF"),
  });
  expect(await run("matter_fixture_record")).toMatchObject({
    problem: expect.stringContaining("SCRIPT_TOOL_WRITES"),
  });
  expect(await cards(0)).toEqual([]);
  expect(await grants()).toBeUndefined();
  // A handler that asks anyway ends the call, before anyone is asked.
  call(MATTER_AGENT, "matter_fixture_record", { name: "Ada" });
  const [card] = await cards(1);
  await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" });
  expect(await run("matter_fixture_read_asking", '{ name: "Ada" }')).toMatchObject({
    problem: expect.stringContaining("SCRIPT_TOOL_ASKS"),
  });
  expect(await cards(0)).toEqual([]);
});

test("Keep off writes false and runs nothing; no card asks again, after a restart too", async () => {
  const world = await notes(true);
  const { ask, cards, call, outcome, grants, ran } = world;
  const asking = call(MATTER_AGENT, "matter_fixture_record", { name: "Ada" });
  const [card] = await cards(1);
  expect(
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "cancelled" }),
  ).toEqual({ ok: true });
  const { error } = await outcome(asking);
  expect(error).toMatchObject({ _tag: "PERMISSION_OFF" });
  // What the agent reads: only the person turns it on.
  const [said] = failureContent(error).content;
  expect(JSON.parse(said?.type === "text" ? said.text : "{}")).toMatchObject({
    code: "PERMISSION_OFF",
    guidance: `The person kept "Act as the person" off. Don't ask again: only they turn it on.`,
  });
  expect((await grants())?.act).toBe(false);
  const refusedNow = async (again: typeof world) => {
    const refused = await again.outcome(again.call(MATTER_AGENT, "matter_fixture_get"));
    expect(refused).toMatchObject({ error: { _tag: "PERMISSION_OFF" } });
    expect(
      await again.runtime.runPromise(Confirmations.use((confirmations) => confirmations.snapshot)),
    ).toEqual([]);
  };
  await refusedNow(world);
  await world.runtime.dispose();
  running.splice(running.indexOf(world.runtime as Runtime), 1);
  await refusedNow({ ...world, ...(await matter(world.home)) });
  expect(await ran()).toBe("");
});

for (const change of ["removed", "turned off"] as const)
  test(`the quark ${change} while its card waits grants nothing and runs nothing`, async () => {
    const { ask, quark, cards, call, outcome, grants, ran } = await notes(true);
    const asking = call(MATTER_AGENT, "matter_fixture_record", { name: "Ada" });
    const [card] = await cards(1);
    if (change === "removed")
      expect(
        await ask(
          "matter.quarks.remove",
          { id: quark.manifest.id, installation: quark.installation, revision: quark.revision },
          { data: "keep" },
        ),
      ).toMatchObject({ ok: true });
    else await ask("matter.quarks.setEnabled", quark.manifest.id, false);
    expect(await outcome(asking)).toMatchObject({ error: { _tag: "QUARK_CHANGED" } });
    expect(
      await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }),
    ).toEqual({ ok: false });
    expect((await grants())?.act).toBeUndefined();
    expect(await ran()).toBe("");
  });

for (const on of [true, false] as const)
  test(`turned ${on ? "on" : "off"} in Settings while its card waits, the parked call ends without running`, async () => {
    const { ask, quark, cards, call, outcome, grants, ran } = await notes(true);
    const asking = call(MATTER_AGENT, "matter_fixture_record", { name: "Ada" });
    const [card] = await cards(1);
    await ask("matter.setPermission", quark.installation, quark.revision, "act", on);
    await cards(0);
    const { error } = await outcome(asking);
    expect(error).toMatchObject({ _tag: "PERMISSION_CHANGED" });
    const [said] = failureContent(error).content;
    expect(JSON.parse(said?.type === "text" ? said.text : "{}")).toMatchObject({
      guidance: `The person changed "Act as the person" in Settings while you waited. Call again if you still need it.`,
    });
    // A late answer to the card is no answer, and writes nothing over Settings.
    expect(
      await ask("matter.confirmations.resolve", {
        id: card?.id,
        decision: on ? "cancelled" : "confirmed",
      }),
    ).toEqual({ ok: false });
    expect((await grants())?.act).toBe(on);
    expect(await ran()).toBe("");
  });

test("an agent and an outside client at Matter's endpoint can't answer it: only Matter's window does", async () => {
  const { runtime, home, ask, cards, call, outcome, grants, ran } = await notes(true);
  const asking = call(outsideCaller("s1", "Cursor"), "matter_fixture_record", { name: "Ada" });
  const [card] = await cards(1);
  const { url, agentToken } = await runtime.runPromise(
    EndpointAccess.use((access) => access.address),
  );
  const outsideToken = (await readFile(join(home, "mcp-token"), "utf8")).trim();
  const session = await outsideSession(url, outsideToken);
  for (const [token, headers] of [
    [agentToken, {}],
    [outsideToken, session],
  ] as const)
    for (const [name, args] of [
      ["matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }],
      ["matter_subagent_answer", { question: card?.id, answer: "Turn on and do this" }],
    ] as const) {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      // Refused: no tool of Matter's answers a card.
      const answer = await response.text();
      expect(answer).toContain('\\"ok\\":false');
      // A client without a session is refused before any tool is looked up.
      expect(answer).not.toContain("MATTER_UPDATED");
    }
  // The card still waits, its switch undecided, and nothing ran.
  expect((await cards(1))[0]?.id).toBe(card?.id);
  expect(await grants()).toBeUndefined();
  expect(await ran()).toBe("");
  expect(
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }),
  ).toEqual({ ok: true });
  expect(await outcome(asking)).toMatchObject({ value: { content: [{ text: "Ada" }] } });
});

test("an unreadable permissions file: every action off, and no card asks to turn one on", async () => {
  const { cards, call, outcome, ran, runtime } = await notes(true, (home) =>
    writeFile(join(home, "permissions.json"), "{ not json"),
  );
  expect(await outcome(call(MATTER_AGENT, "matter_fixture_record", { name: "Ada" }))).toMatchObject(
    { error: { _tag: "PERMISSION_OFF" } },
  );
  expect(
    await runtime.runPromise(Confirmations.use((confirmations) => confirmations.snapshot)),
  ).toEqual([]);
  expect(await cards(0)).toEqual([]);
  expect(await ran()).toBe("");
});

// tailscaleIn writes a #!/bin/sh stand-in; tailnet.ts looks for tailscale.exe on Windows.
test.skipIf(process.platform === "win32")(
  "a paired computer's agents, through the door's tool route, can't answer it either",
  async () => {
    const { runtime, ask, cards, call, outcome, grants, ran } = await notes(true, async (home) => {
      await tailscaleIn(home);
      await writeFile(
        join(home, "computer.json"),
        JSON.stringify({ id: "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b", name: "mac" }),
      );
    });
    const asking = call(MATTER_AGENT, "matter_fixture_record", { name: "Ada" });
    const [card] = await cards(1);
    const { port } = await runtime.runPromise(Effect.service(WindowDoor));
    const origin = `https://computer.example.ts.net:${ADDRESS_PORT}`;
    const paired = await runtime.runPromise(
      Effect.gen(function* () {
        const devices = yield* Devices;
        yield* devices.listening({ address: ADDRESS_PORT, door: port });
        yield* devices.serve(true);
        const link = new URL(yield* devices.link("terminal", () => Effect.succeed(true)));
        return yield* devices.redeem({
          token: link.hash.slice(1),
          origin,
          name: "Matter on studio",
          code: CODE,
        });
      }),
    );
    const asked = (tool: string, input: unknown) =>
      fetch(`http://127.0.0.1:${port}${COMPUTER_TOOL_PATH}`, {
        method: "POST",
        headers: {
          cookie: `${sessionCookieName(ADDRESS_PORT)}=${paired.token}`,
          origin,
          "content-type": "application/json",
        },
        body: JSON.stringify({ build: __MATTER_BUILD__, tool, input }),
      });
    // Its session is let in: a tool of the route's answers it.
    expect((await asked("matter_quarks", {})).status).toBe(200);
    // Neither the page's own answer nor a helper's question's is the route's to give.
    for (const [tool, input] of [
      ["matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }],
      ["matter_subagent_answer", { question: card?.id, answer: "Turn on and do this" }],
    ] as const)
      expect((await asked(tool, input)).status).toBe(400);
    expect((await cards(1))[0]?.id).toBe(card?.id);
    expect(await grants()).toBeUndefined();
    expect(await ran()).toBe("");
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "cancelled" });
    expect(await outcome(asking)).toMatchObject({ error: { _tag: "PERMISSION_OFF" } });
  },
);

test("a yes after the asking agent became another life of itself turns nothing on and runs nothing", async () => {
  const world = await notes(true);
  const { runtime, ask, quark, cards, call, outcome, grants, ran } = world;
  const writer = (record: string) =>
    runtime.runPromise(
      saveDescriptor(
        world.home,
        quark.installation,
        "writer",
        { name: "Fix login", engine: "codex", folder: world.home },
        record,
      ) as Effect.Effect<void, unknown>,
    );
  await writer("a".repeat(32));
  const asking = call(
    quarkCaller({ installation: quark.installation, key: "writer" }, "a".repeat(32)),
    "matter_fixture_record",
    { name: "Ada" },
  );
  const [card] = await cards(1);
  // Its quark made the agent again under the key: the one that asked is gone.
  await writer("b".repeat(32));
  // The person reads why on the card.
  expect(
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }),
  ).toMatchObject({
    ok: false,
    problem: {
      code: "AGENT_CHANGED",
      message: "The agent changed before you answered, so nothing turned on or ran.",
    },
  });
  expect(await outcome(asking)).toMatchObject({ error: { _tag: "AGENT_CHANGED" } });
  expect(await grants()).toBeUndefined();
  expect(await ran()).toBe("");
});

test("a yes stands only for the mode the agent asked in; a Keep off is always taken", async () => {
  const { runtime, home, ask, cards, call, outcome, grants, ran } = await notes(true);
  const outside = outsideCaller("s1", "Cursor");
  /** How the person lets agents outside Matter work, as Settings → Providers saves it. */
  const mode = (access: "asks" | "own") =>
    runtime.runPromise(saveAgentSettings(home, { access }) as Effect.Effect<void, unknown>);
  await mode("asks");
  const first = call(outside, "matter_fixture_record", { name: "Ada" });
  const [card] = await cards(1);
  await mode("own");
  expect(
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }),
  ).toMatchObject({ ok: false, problem: { code: "AGENT_CHANGED" } });
  expect(await outcome(first)).toMatchObject({ error: { _tag: "AGENT_CHANGED" } });
  expect(await grants()).toBeUndefined();
  // Asked again, and the mode changes again: the person's no still holds.
  const second = call(outside, "matter_fixture_record", { name: "Ada" });
  const [again] = await cards(1);
  await mode("asks");
  expect(
    await ask("matter.confirmations.resolve", { id: again?.id, decision: "cancelled" }),
  ).toEqual({ ok: true });
  expect(await outcome(second)).toMatchObject({ error: { _tag: "PERMISSION_OFF" } });
  expect((await grants())?.act).toBe(false);
  expect(await ran()).toBe("");
});

test("a stopped turn ends what it put to the person, Matter's card and a quark's own alike, as cancelling its task does", async () => {
  const { runtime, ask, quark, cards, grants, ran } = await notes(true);
  /** An agent's call as Matter's agent makes it, in the conversation's turn `turn`. */
  const task = (turn: string, name: string, input: unknown) =>
    runtime.runPromise(
      Tasks.use((tasks) =>
        tasks.answer(
          {
            owner: { id: quark.manifest.id, title: quark.manifest.title },
            tool: name,
            caller: MATTER_AGENT,
            turn: Effect.succeed(turn),
          },
          (turns) =>
            AgentTools.use((tools) =>
              tools.runTool(
                quark.manifest.id,
                name,
                input,
                turns,
                MATTER_AGENT,
                undefined,
                undefined,
                undefined,
                (line) => Effect.sync(() => void told.push(line)),
              ),
            ),
          60_000,
        ),
      ),
    );
  /** What the calls' steps were told under them. */
  const told: string[] = [];
  const stop = (turn: string) =>
    runtime.runPromise(
      Tasks.use((tasks) =>
        tasks.cancelWaiting((caller, raised) => raised === turn && caller.kind === "agent"),
      ),
    );
  // Matter's card, raised in turn 1: stopping turn 1 takes it away, unanswered.
  expect(await task("turn-1", "matter_fixture_record", { name: "Ada" })).toMatchObject({
    kind: "task",
    task: { status: "waiting" },
  });
  const [card] = await cards(1);
  await stop("turn-2");
  expect((await cards(1))[0]?.id).toBe(card?.id);
  await stop("turn-1");
  await cards(0);
  // Stopped, the step says nothing of an answer: the person pressed Stop.
  expect(told).toEqual([]);
  expect(
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }),
  ).toEqual({ ok: false });
  expect(await grants()).toBeUndefined();
  // A quark's own card, the action on: the stopped turn's goes, another turn's stays.
  await ask("matter.setPermission", quark.installation, quark.revision, "act", true);
  await task("turn-3", "matter_fixture_record_asking", { name: "Ada" });
  await cards(1);
  const bo = await task("turn-4", "matter_fixture_record_asking", { name: "Bo" });
  const both = await cards(2);
  await stop("turn-3");
  const [left] = await cards(1);
  expect(left?.title).toBe("Record Bo?");
  await ask("matter.confirmations.resolve", { id: left?.id, decision: "confirmed" });
  if (bo.kind === "task") await runtime.runPromise(Tasks.use((tasks) => tasks.ended(bo.task.id)));
  expect(both.map(({ title }) => title)).toEqual(["Record Ada?", "Record Bo?"]);
  expect(await ran()).toBe('started Ada\nstarted Bo\nran {"name":"Bo"}\n');
});

test("a tool only the quark's own agents see raises no card for any other caller", async () => {
  const { cards, call, outcome, runtime, grants } = await notes(true);
  for (const caller of [MATTER_AGENT, outsideCaller("s1", "Cursor")])
    expect(await outcome(call(caller, "matter_fixture_record_own", { name: "Ada" }))).toMatchObject(
      {
        error: { _tag: "UNKNOWN_OPERATION" },
      },
    );
  expect(
    await runtime.runPromise(Confirmations.use((confirmations) => confirmations.snapshot)),
  ).toEqual([]);
  expect(await cards(0)).toEqual([]);
  expect(await grants()).toBeUndefined();
});

test("restarting the asking conversation's engine ends what it put to the person, whatever turn raised it", async () => {
  const { runtime, ask, quark, cards, grants, ran } = await notes(true);
  // Raised in a turn that has ended since, as a call that went on as a task.
  const raised = await runtime.runPromise(
    Tasks.use((tasks) =>
      tasks.answer(
        {
          owner: { id: quark.manifest.id, title: quark.manifest.title },
          tool: "matter_fixture_record",
          caller: MATTER_AGENT,
          turn: Effect.succeed("turn-1"),
        },
        (turns) =>
          AgentTools.use((tools) =>
            tools.runTool(
              quark.manifest.id,
              "matter_fixture_record",
              { name: "Ada" },
              turns,
              MATTER_AGENT,
            ),
          ),
        60_000,
      ),
    ),
  );
  expect(raised).toMatchObject({ kind: "task", task: { status: "waiting" } });
  const [card] = await cards(1);
  // The person restarts Matter's agent's engine, at the same mode.
  await ask("matterAgent.conversation.request", { kind: "matter" }, { op: "reconnect" });
  await cards(0);
  expect(
    await ask("matter.confirmations.resolve", { id: card?.id, decision: "confirmed" }),
  ).toEqual({ ok: false });
  expect(await grants()).toBeUndefined();
  expect(await ran()).toBe("");
});
