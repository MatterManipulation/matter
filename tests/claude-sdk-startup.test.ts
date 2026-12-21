import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import type { FromAgent, ToAgent } from "../src/agent/protocol.ts";
import type { AgentView } from "../src/agent/view.ts";
import { saveAgentSettings } from "../src/home/agent-settings.ts";
import { matterConversation, saveEngine } from "../src/home/conversation-files.ts";
import { saveEngineOptions } from "../src/home/engine-options.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { inHome } from "./home.ts";

// Matter's real agent service, booted as its process boots it, with Claude
// installed as a stand-in program of the test's, Claude chosen for Matter's
// agent, nothing in its SDK's folder, and every request the service makes
// answered by the test's own `fetch`, which counts those to npm's registry
// and reaches no network. Nothing in that start, nor a listing of Claude, a
// Check again, an install finishing or a sign-in finishing, downloads; the
// person's first Send does, once Claude says someone is signed in.

const wire = vi.hoisted(() => ({ sent: [] as unknown[] }));
vi.mock("../src/agent/agent-wire.ts", () => ({
  send: (message: unknown) => wire.sent.push(message),
  log: { write: () => {} },
}));

const REGISTRY = "https://registry.npmjs.org/";
/** Claude's choices as a catalogue read for the installed program kept them. */
const HELD = {
  options: [
    {
      id: "model",
      name: "Model",
      current: "default",
      values: [{ value: "opus", name: "Opus" }],
    },
  ],
};
const INSTALLER = "https://claude.ai/install.sh";
// On Windows, ownProgram("claude", true) requires a real claude.exe spawned
// directly without a shell (src/agent/engines.ts, src/agent/engine-program.ts),
// so a script stand-in cannot run there.
const posix = process.platform !== "win32";

let root: string;
let user: string;
let standIn: string;
/** What happened, in order: each run of the stand-in Claude, and each request. */
let events: string[];
let restoreEnv: () => void;

/** The stand-in Claude Code: its version, who it says is signed in (as
 * `signed-in` beside it says), and its sign-in, which signs in. Each run is
 * written in `calls`, and lives a moment, as a real one does, so Matter
 * records its process before it ends. */
const CLAUDE = `#!/bin/sh
echo "claude $*" >> "$MATTER_TEST_ROOT/calls"
[ "$1" = "--version" ] || sleep 0.3
case "$1" in
  --version) echo "2.1.331 (Claude Code)" ;;
  auth)
    if [ "$2" = "status" ]; then
      if [ -f "$MATTER_TEST_ROOT/signed-in" ]; then echo '{"loggedIn":true,"email":"sam@example.com"}'
      else echo '{"loggedIn":false}'; fi
    elif [ "$2" = "login" ]; then touch "$MATTER_TEST_ROOT/signed-in"
    else exit 1; fi ;;
  *) exit 1 ;;
esac
`;

beforeAll(() => {
  if (!posix) return;
  root = realpathSync(mkdtempSync(join(tmpdir(), "matter-sdk-startup-")));
  user = join(root, "user");
  standIn = join(root, "claude");
  writeFileSync(standIn, CLAUDE);
  chmodSync(standIn, 0o755);
  const before = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    ROOT: process.env.MATTER_TEST_ROOT,
  };
  // Read as the agent's modules load: the person's PATH holds no engine,
  // and their home is the test's.
  process.env.PATH = "/usr/bin:/bin";
  process.env.HOME = user;
  process.env.MATTER_TEST_ROOT = root;
  restoreEnv = () => {
    for (const [name, value] of [
      ["PATH", before.PATH],
      ["HOME", before.HOME],
      ["MATTER_TEST_ROOT", before.ROOT],
    ] as const)
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  };
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    // A public CLI version read never downloads the SDK.
    if (url === "https://registry.npmjs.org/@anthropic-ai/claude-code/latest")
      return Response.json({ name: "@anthropic-ai/claude-code", version: "2.1.331" });
    // The stand-in's runs before it, then it.
    happened().push(url.startsWith(REGISTRY) ? "registry" : `fetch ${url}`);
    // The installer's script installs the stand-in where Claude's own puts it.
    if (url === INSTALLER)
      return new Response(
        `mkdir -p "$HOME/.local/bin" && cp "${standIn}" "$HOME/.local/bin/claude"\n`,
        { status: 200 },
      );
    throw new TypeError("fetch failed");
  });
});
afterAll(() => {
  if (!posix) return;
  vi.unstubAllGlobals();
  restoreEnv();
  rmSync(root, { recursive: true, force: true });
});

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Claude installed where its installer puts it, and who is signed in. */
function claude(options: { signedIn: boolean }) {
  mkdirSync(join(user, ".local", "bin"), { recursive: true });
  writeFileSync(join(user, ".local", "bin", "claude"), CLAUDE);
  chmodSync(join(user, ".local", "bin", "claude"), 0o755);
  const marker = join(root, "signed-in");
  if (options.signedIn) writeFileSync(marker, "");
  else rmSync(marker, { force: true });
}

/** What happened: the stand-in's runs, by their arguments, and the
 * requests, in the order they came (each run is written as it starts). */
function happened() {
  const calls = join(root, "calls");
  if (existsSync(calls)) {
    for (const line of readFileSync(calls, "utf8").split("\n").filter(Boolean)) events.push(line);
    rmSync(calls);
  }
  return events;
}
const registryAsked = () => happened().filter((event) => event === "registry").length;

/** Matter's agent service on a home of its own where Claude was chosen. */
async function boot(options: { held?: boolean } = {}) {
  events = [];
  wire.sent.length = 0;
  const home = join(mkdtempSync(join(root, "home-")));
  await inHome(
    home,
    Effect.gen(function* () {
      yield* saveAgentSettings(home, { access: "asks" });
      yield* saveEngine(matterConversation(home), "claude");
      // Claude's choices as an earlier read, with an SDK before this pin, kept them.
      if (options.held)
        yield* saveEngineOptions(home, "claude", { version: "2.1.331", advertised: HELD });
    }),
  );
  const { makeAgent } = await import("../src/agent/agent-service.ts");
  const scope = await Effect.runPromise(Scope.make());
  const files = await Effect.runPromise(
    Layer.buildWithScope(HomeFiles.layer.pipe(Layer.provide(Home.opened(home))), scope),
  );
  const start: Extract<ToAgent, { type: "start" }> = {
    type: "start",
    home,
    mcp: { url: "http://127.0.0.1:9/mcp", token: "test" },
    person: {},
  };
  const agent = await Effect.runPromise(
    makeAgent(start, () => Effect.void).pipe(Effect.provide(files), Scope.provide(scope)),
  );
  cleanups.push(async () => {
    await Effect.runPromise(agent.quit().pipe(Effect.ensuring(Scope.close(scope, Exit.void))));
  });
  let asked = 0;
  return {
    home,
    /** One of main's messages, answered as main's request is. */
    handle: (message: ToAgent) => Effect.runPromiseExit(agent.handle(message)),
    /** An engine's choices as Matter's window asks for them: `chosen`, as
     * a box whose person chose it. */
    options: (engine: "claude", chosen = false) =>
      Effect.runPromiseExit(
        agent.handle({
          type: "engine-options",
          id: `options-${++asked}`,
          engine,
          ...(chosen ? { chosen: true as const } : {}),
        }),
      ),
  };
}

/** The agent's view as it last sent it. */
const viewNow = () =>
  (
    wire.sent.findLast((message) => (message as FromAgent).type === "view") as
      | { view: AgentView }
      | undefined
  )?.view;
/** Waits until the view says `ready`, then lets the agent settle. */
async function until(ready: (view: AgentView) => boolean) {
  await expect
    .poll(() => (viewNow() ? ready(viewNow() as AgentView) : false), { timeout: 30_000 })
    .toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 300));
}
const resting = (view: AgentView) =>
  view.engines.claude.install.state === "installed" &&
  view.session?.engine === "claude" &&
  view.session.connection.state !== "connecting";

test.runIf(posix)(
  "from Matter's start to the person's first Send, nothing downloads Claude's SDK but that Send, after Claude says who is signed in",
  {
    timeout: 120_000,
  },
  async () => {
    claude({ signedIn: true });
    const agent = await boot();
    // Started, with Claude restored as Matter's agent: it rests, saying its
    // SDK isn't here, and its warm-up listed Claude.
    await until((view) => resting(view) && view.engines.claude.firstUse?.state === "needed");
    expect(viewNow()?.session?.connection.state).toBe("stopped");
    expect(registryAsked()).toBe(0);
    expect(existsSync(join(agent.home, "claude-sdk"))).toBe(false);

    // A listing of Claude, as Settings and a picker ask: its choices come with use.
    const listed = await agent.options("claude");
    expect(Exit.isFailure(listed) && JSON.stringify(listed.cause)).toContain(
      "ENGINE_OPTIONS_UNTIL_USED",
    );
    expect(registryAsked()).toBe(0);

    // Check again, with Claude gone, then installed by its installer here.
    rmSync(join(user, ".local", "bin", "claude"));
    await agent.handle({ type: "look-again", engine: "claude" });
    await until((view) => view.engines.claude.install.state === "absent");
    expect(Exit.isSuccess(await agent.handle({ type: "install", engine: "claude" }))).toBe(true);
    await until(resting);
    expect(happened()).toContain(`fetch ${INSTALLER}`);
    expect(registryAsked()).toBe(0);

    // A sign-in finishing (signed in again, as after a login expired)
    // restarts the conversation on whoever signed in: a start nobody used,
    // so it rests.
    expect(Exit.isSuccess(await agent.handle({ type: "sign-in", engine: "claude" }))).toBe(true);
    await until((view) => resting(view) && view.engines.claude.identity?.signedIn === true);
    expect(happened()).toContain("claude auth login --claudeai");
    expect(registryAsked()).toBe(0);
    expect(viewNow()?.session?.connection.state).toBe("stopped");
    // Listed again after it: its choices still come with use.
    const signedIn = await agent.options("claude");
    expect(Exit.isFailure(signedIn) && JSON.stringify(signedIn.cause)).toContain(
      "ENGINE_OPTIONS_UNTIL_USED",
    );
    expect(registryAsked()).toBe(0);

    // The person's first Send is the use: Claude is asked who is signed in,
    // then the one request, whose failure is the conversation's to say.
    happened().splice(0);
    const sent = await agent.handle({
      type: "conversation",
      id: "send-1",
      to: { kind: "matter" },
      item: { kind: "window", request: { op: "send", id: "m1", text: "Hello" } },
    });
    expect(Exit.isSuccess(sent)).toBe(true);
    await until((view) => view.session?.connection.state === "failed");
    const order = happened();
    expect(order.filter((event) => event === "registry")).toHaveLength(1);
    expect(order.lastIndexOf("claude auth status --json")).toBeGreaterThan(-1);
    expect(order.lastIndexOf("claude auth status --json")).toBeLessThan(order.indexOf("registry"));
    expect(viewNow()?.session?.connection).toMatchObject({
      state: "failed",
      problem: {
        message: "Claude needs one download, and Matter couldn't connect to registry.npmjs.org",
      },
    });
    expect(viewNow()?.engines.claude.firstUse).toMatchObject({ state: "failed" });
  },
);

test.runIf(posix)(
  "with nobody signed in to Claude, the person's Send downloads nothing: Claude asks them to sign in",
  {
    timeout: 120_000,
  },
  async () => {
    claude({ signedIn: false });
    const agent = await boot();
    await until((view) => resting(view) && view.engines.claude.firstUse?.state === "needed");
    happened().splice(0);
    await agent.handle({
      type: "conversation",
      id: "send-1",
      to: { kind: "matter" },
      item: { kind: "window", request: { op: "send", id: "m1", text: "Hello" } },
    });
    await until((view) => view.session?.connection.state === "needsSignIn");
    expect(happened()).toContain("claude auth status --json");
    expect(registryAsked()).toBe(0);
    expect(existsSync(join(agent.home, "claude-sdk"))).toBe(false);
  },
);

test.runIf(posix)(
  "Claude's choices held for its program are no sign its SDK is here: a listing answers them with no request, and choosing Claude downloads first",
  {
    timeout: 120_000,
  },
  async () => {
    claude({ signedIn: true });
    const agent = await boot({ held: true });
    await until((view) => resting(view) && view.engines.claude.firstUse?.state === "needed");
    const listed = await agent.options("claude");
    expect(Exit.isSuccess(listed) && JSON.stringify(listed.value)).toContain("opus");
    expect(registryAsked()).toBe(0);
    // Chosen, it readies first: who is signed in, then the one request,
    // whose failure is the answer, not the models held.
    happened().splice(0);
    const chosen = await agent.options("claude", true);
    expect(Exit.isFailure(chosen) && JSON.stringify(chosen.cause)).toContain(
      "ENGINE_OPTIONS_NOT_READIED",
    );
    const order = happened();
    expect(order.filter((event) => event === "registry")).toHaveLength(1);
    expect(order.lastIndexOf("claude auth status --json")).toBeLessThan(order.indexOf("registry"));
    expect(existsSync(join(agent.home, "claude-sdk", "0.3.319"))).toBe(false);
  },
);
