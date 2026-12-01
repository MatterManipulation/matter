// @vitest-environment jsdom

import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AgentReply } from "../src/agent/bridge.ts";
import type { AgentView, SessionView } from "../src/agent/view.ts";
import { EngineCards } from "../src/renderer/EngineCards.tsx";
import {
  AgentCard as AgentCardReader,
  CHOICE_SLOW_MS,
} from "../src/renderer/onboarding/AgentCard.tsx";
import { useAgent } from "../src/renderer/shell/agent.ts";
import {
  ABSENT,
  act,
  fakeAgent,
  INSTALLED,
  onPage,
  sessionOn,
  viewOf,
} from "./agent-store-fixture.tsx";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const buttons = () => [...document.querySelectorAll("button")];
const button = (name: string) => {
  const found = buttons().find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
};
const has = (name: string) =>
  buttons().some((each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name);
const click = (name: string) => act(async () => button(name).click());
/** Which of a set of choices is pressed, by its name. */
const pressed = (set: "Agent" | "Permissions") =>
  buttons()
    .filter(
      (each) =>
        each.closest(`fieldset[aria-label="${set}"]`) &&
        each.getAttribute("aria-pressed") === "true",
    )
    .map((each) => each.getAttribute("aria-label"));
/** The engines offered to choose from, each by its name and the account under it. */
const engines = () =>
  buttons()
    .filter(
      (each) => each.closest('fieldset[aria-label="Agent"]') && each.hasAttribute("aria-pressed"),
    )
    .map(
      (each) =>
        `${each.getAttribute("aria-label")}: ${document.getElementById(each.getAttribute("aria-describedby") ?? "")?.textContent}`,
    );

const AgentCard = onPage(AgentCardReader, "store");
/** Matter's conversation's engines, before one is chosen. */
function CardsOf({ agent }: { agent: ReturnType<typeof useAgent> }) {
  return <EngineCards agent={agent} />;
}
const Cards = onPage(() => <CardsOf agent={useAgent()} />, "store");

/** The first open's agent card on an agent reporting `view`. */
async function card(view: AgentView) {
  const agent = fakeAgent(view);
  // Each engine whose choices the page read.
  const reads: string[] = [];
  agent.store.models = async (engine) => {
    reads.push(engine);
    return { ok: true, models: [] };
  };
  const went = { on: 0, later: 0 };
  await act(async () =>
    root.render(
      <AgentCard
        store={agent.store}
        openExternal={() => {}}
        onPreparing={() => {}}
        onNext={() => {
          went.on += 1;
        }}
        onLater={() => {
          went.later += 1;
        }}
      />,
    ),
  );
  return { ...agent, went, reads };
}

/** What the card asked of the agent to choose with: engines and ways of working. */
const choices = (asked: readonly { type: string }[]) =>
  asked.filter((request) => request.type === "choose" || request.type === "set-access");

/** OpenCode chosen: downloaded, and running with nobody signed in. */
const openCodeReady = (partial: Partial<AgentView> = {}) =>
  viewOf({
    engines: {
      ...viewOf().engines,
      opencode: { ...INSTALLED, identity: { signedIn: true } },
    },
    session: sessionOn("opencode", { connection: { state: "needsAccess" } }),
    ...partial,
  });

/** The page's focus, by what a person reads there. */
const focused = () => {
  const now = document.activeElement;
  return now?.getAttribute("aria-label") ?? now?.textContent?.trim() ?? null;
};
const one = () => viewOf({ engines: { ...viewOf().engines, codex: INSTALLED } });

test("with no engine on this computer it is Matter's five engines, each with its account, nothing pressed or ringed, and Next waits for a pick", async () => {
  await card(viewOf());
  expect(engines()).toEqual([
    "Claude: With a Claude account",
    "Codex: With a ChatGPT account",
    "OpenCode: With your OpenCode providers",
    "Pi: With your Pi providers",
    "Antigravity: With a Google account",
  ]);
  expect(pressed("Agent")).toEqual([]);
  // Nothing else to explain: no way of asking is offered before an engine is.
  expect(has("Works on its own")).toBe(false);
  expect(button("Next").disabled).toBe(true);
  // The focus is on the card's title, which wears no ring: Tab goes on into the engines.
  expect(document.activeElement?.tagName).toBe("H2");
  expect(focused()).toBe("Choose your agent");
});

test("the one engine on this computer is pressed, with Decides when to ask, Next has the focus, and nothing is asked but to open", async () => {
  const agent = await card(one());
  expect(pressed("Agent")).toEqual(["Codex"]);
  expect(pressed("Permissions")).toEqual(["Decides when to ask"]);
  // Enter goes on: the focus is on Next.
  expect(focused()).toBe("Next");
  expect(button("Next").disabled).toBe(false);
  // Shown is not chosen: before Next the agent is asked to open, and nothing else is asked or read.
  expect(agent.asked).toEqual([{ type: "open" }]);
  expect(agent.reads).toEqual([]);
});

/** The agent answers each `choose` only when the test answers it, with what
 * the test says; everything else at once. */
function holdChoices(agent: ReturnType<typeof fakeAgent>) {
  const waiting: ((reply: AgentReply) => void)[] = [];
  agent.answers((request) =>
    request.type === "choose"
      ? new Promise<AgentReply>((answer) => waiting.push(answer))
      : { ok: true },
  );
  return (reply: AgentReply = { ok: true, picked: "applied" }) =>
    act(async () => {
      waiting.shift()?.(reply);
    });
}
const status = () => container.querySelector('[role="status"].onboarding-sending')?.textContent;
const alert = () => container.querySelector('[role="alert"]')?.textContent ?? null;

test("Next sends how it works, then the engine, once each, and goes on only when the choice is answered", async () => {
  const agent = await card(one());
  const answer = holdChoices(agent);
  await click("Next");
  expect(agent.asked).toEqual([
    { type: "open" },
    { type: "set-access", access: "decides" },
    { type: "choose", engine: "codex" },
  ]);
  expect(status()).toContain("Choosing Codex");
  expect(button("Next").getAttribute("aria-busy")).toBe("true");
  // Applying is not taken: the save may still fail.
  await agent.show({
    ...one(),
    access: "decides",
    engineChoice: { state: "applying", value: "codex" },
  });
  expect(agent.went.on).toBe(0);
  await answer();
  expect(agent.went.on).toBe(1);
  expect(agent.asked).toHaveLength(3);
});

test("while a choice is answered nothing on the card can be pressed: Later, the engines, the ways and Next send nothing", async () => {
  const agent = await card(one());
  const answer = holdChoices(agent);
  await click("Next");
  // Off in themselves or with the choices that hold them.
  for (const name of ["Later", "Claude", "Works on its own", "Change"].filter(has))
    expect(button(name).matches(":disabled"), name).toBe(true);
  await click("Later");
  await click("Claude");
  await click("Works on its own");
  await click("Next");
  expect(agent.went.later).toBe(0);
  expect(choices(agent.asked)).toEqual([
    { type: "set-access", access: "decides" },
    { type: "choose", engine: "codex" },
  ]);
  // What shows as pressed is what is being sent.
  expect(pressed("Agent")).toEqual(["Codex"]);
  expect(pressed("Permissions")).toEqual(["Decides when to ask"]);
  await answer();
  expect(agent.went.on).toBe(1);
});

test("a choice that was applying and then failed leaves the person on the card, saying why, every control live and their choices as they were", async () => {
  const agent = await card(one());
  await click("Asks before each change");
  const answer = holdChoices(agent);
  await click("Next");
  await agent.show({
    ...one(),
    access: "asks",
    engineChoice: { state: "applying", value: "codex" },
  });
  await answer({
    ok: false,
    problem: { code: "AGENT_ENGINE_NOT_SAVED", message: "The disk is full" },
  });
  expect(agent.went.on).toBe(0);
  expect(alert()).toBe("The disk is full");
  expect(status()).toBeUndefined();
  for (const name of ["Later", "Claude", "Works on its own", "Next"])
    expect(button(name).matches(":disabled"), name).toBe(false);
  expect(pressed("Agent")).toEqual(["Codex"]);
  expect(pressed("Permissions")).toEqual(["Asks before each change"]);
});

test("after Change, Next waits for the engine pressed to be answered", async () => {
  const agent = await card(openCodeReady({ access: "decides" }));
  const answer = holdChoices(agent);
  await click("Change");
  await click("Claude");
  // How it works is saved and untouched: only the engine pressed is sent.
  expect(choices(agent.asked)).toEqual([{ type: "choose", engine: "claude" }]);
  await click("Next");
  expect(agent.went.on).toBe(0);
  expect(choices(agent.asked)).toHaveLength(1);
  await answer();
  expect(agent.went.on).toBe(0);
});

test("a Next whose way of working isn't taken stays on the card, saying why, and sends nothing after it", async () => {
  const agent = await card(one());
  agent.answers((request) =>
    request.type === "set-access"
      ? {
          ok: false,
          problem: { code: "AGENT_NOT_RUNNING", message: "Matter's agent isn't running" },
        }
      : { ok: true },
  );
  await click("Next");
  expect(alert()).toBe("Matter's agent isn't running");
  expect(choices(agent.asked)).toEqual([{ type: "set-access", access: "decides" }]);
  expect(agent.went.on).toBe(0);
  expect(button("Next").getAttribute("aria-busy")).toBeNull();
});

test("of several engines on this computer, the first in Matter's order is pressed, and another is one press away, taking when it asks with it", async () => {
  const several = viewOf({
    engines: { ...viewOf().engines, pi: INSTALLED, codex: INSTALLED, opencode: INSTALLED },
  });
  const agent = await card(several);
  expect(pressed("Agent")).toEqual(["Codex"]);
  await click("Asks before each change");
  await click("OpenCode");
  expect(choices(agent.asked)).toEqual([
    { type: "set-access", access: "asks" },
    { type: "choose", engine: "opencode" },
  ]);
});

test("a way of working pressed before Next is the card's alone: Later sends nothing, and Next sends it once", async () => {
  const agent = await card(one());
  // A press focuses what it presses, then presses it.
  await act(async () => button("Works on its own").focus());
  await click("Works on its own");
  expect(pressed("Permissions")).toEqual(["Works on its own"]);
  // Its press keeps the focus where it is.
  expect(focused()).toBe("Works on its own");
  await click("Later");
  expect(agent.went.later).toBe(1);
  expect(agent.asked).toEqual([{ type: "open" }]);
  await click("Next");
  expect(choices(agent.asked)).toEqual([
    { type: "set-access", access: "own" },
    { type: "choose", engine: "codex" },
  ]);
});

test("a pick the agent didn't take stays pressed, saying why, and Next sends it again", async () => {
  const agent = await card(one());
  agent.answers((request) =>
    request.type === "choose"
      ? { ok: false, problem: { code: "AGENT_ENGINE_NOT_SAVED", message: "The disk is full" } }
      : { ok: true },
  );
  await click("Claude");
  expect(alert()).toBe("The disk is full");
  expect(pressed("Agent")).toEqual(["Claude"]);
  agent.answers((request) =>
    request.type === "choose" ? { ok: true, picked: "applied" } : { ok: true },
  );
  await click("Next");
  expect(choices(agent.asked).at(-1)).toEqual({ type: "choose", engine: "claude" });
  expect(agent.went.on).toBe(1);
});

test("Claude's card says it gets ready with a one-time download while its SDK isn't here, and nothing of it once it is", async () => {
  await card(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: { ...INSTALLED, firstUse: { state: "needed" } },
        codex: INSTALLED,
      },
    }),
  );
  expect(button("Claude").textContent).toContain("Gets ready with a one-time download");
  expect(button("Codex").textContent).not.toContain("download");
  await card(viewOf({ engines: { ...viewOf().engines, claude: INSTALLED } }));
  expect(button("Claude").textContent).not.toContain("download");
});

test("an engine this system has no way to get says where Matter runs it, on its card, before it is chosen", async () => {
  const engines = viewOf().engines;
  await card(viewOf({ engines: { ...engines, pi: { ...engines.pi, get: { by: "none" } } } }));
  expect(button("Pi").textContent).toContain("On macOS and Linux for now");
  expect(button("Codex").textContent).not.toContain("macOS");
});

test("an engine on this computer known to be signed out says so on its card", async () => {
  await card(
    viewOf({
      engines: { ...viewOf().engines, claude: { ...INSTALLED, identity: { signedIn: false } } },
    }),
  );
  expect(engines()[0]).toBe("Claude: With a Claude account");
  expect(button("Claude").textContent).toContain("Needs sign-in");
  expect(button("Claude").textContent).not.toContain("On this computer");
  expect(pressed("Agent")).toEqual(["Claude"]);
});

test("a pick folds the engines to the chosen one, with where it stands and when it asks", async () => {
  const agent = await card(viewOf());
  await click("OpenCode");
  expect(agent.asked).toContainEqual({ type: "choose", engine: "opencode" });
  await agent.show(openCodeReady({ access: "decides" }));
  // Signed out, OpenCode runs on its free models: ready, never "Signed in".
  expect(container.textContent).toContain("Ready");
  expect(container.textContent).not.toContain("Signed in");
  expect(engines()).toEqual([]);
  expect(pressed("Permissions")).toEqual(["Decides when to ask"]);
  expect(button("Next").disabled).toBe(false);
  // Chosen, with when it asks kept: Next keeps nothing more.
  const before = agent.asked.length;
  await click("Next");
  expect(agent.asked).toHaveLength(before);
  expect(agent.went.on).toBe(1);
});

test("the engine chosen shows its wait while its conversation connects, not that it is on this computer", async () => {
  const claude = (connection: SessionView["connection"]) =>
    viewOf({
      engines: { ...viewOf().engines, claude: INSTALLED },
      session: sessionOn("claude", { connection }),
      access: "asks",
    });
  const agent = await card(claude({ state: "connecting" }));
  expect(container.querySelector('[aria-label="Claude setup"]')?.textContent).toBe("Connecting…");
  expect(container.textContent).not.toContain("On this computer");
  // Stopped with nobody heard of, it is on this computer, and that is all.
  await agent.show(claude({ state: "stopped" }));
  expect(container.textContent).toContain("On this computer");
});

test("Next waits for an engine and when it asks, not for its install", async () => {
  await card(
    viewOf({
      engines: {
        ...viewOf().engines,
        claude: {
          program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
          get: {
            by: "installer",
            command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
          },
          install: { state: "installing", line: "Downloading 40%" },
          signIn: { state: "idle" },
        },
      },
      session: sessionOn("claude"),
      access: "asks",
    }),
  );
  expect(container.textContent).toContain("Downloading 40%");
  expect(button("Next").disabled).toBe(false);
  // The engine can't change under its install: Cancel ends it first.
  expect(button("Change").disabled).toBe(true);
  expect(has("Cancel installing Claude")).toBe(true);
});

test("Change shows the engines again, and pressing the one the view names chooses it, since only an answer says it is taken", async () => {
  const agent = await card(openCodeReady({ access: "decides" }));
  await click("Change");
  expect(button("OpenCode").getAttribute("aria-pressed")).toBe("true");
  await click("OpenCode");
  expect(choices(agent.asked)).toEqual([{ type: "choose", engine: "opencode" }]);
  expect(container.textContent).toContain("Ready");
  // Taken now by its answer: pressed again after Change, it asks nothing more.
  await click("Change");
  await click("OpenCode");
  expect(choices(agent.asked)).toHaveLength(1);
});

test("an engine that asks at every change says so in place of the card's own line", async () => {
  await card(
    viewOf({
      engines: { ...viewOf().engines, pi: { ...INSTALLED, identity: { signedIn: true } } },
      session: sessionOn("pi", { connection: { state: "needsAccess" } }),
    }),
  );
  const line = (name: string) =>
    document.getElementById(button(name).getAttribute("aria-describedby") ?? "")?.textContent;
  // The whole line: the card doesn't also say it asks only about risky steps.
  expect(line("Decides when to ask")).toBe("Pi asks before every command and edit.");
  expect(line("Asks before each change")).toBe(
    "Reads on its own, and asks before it changes anything.",
  );
  expect(button("Decides when to ask").disabled).toBe(false);
});

test("the chosen engine replaces its one status with progress, ready and failure", async () => {
  const on = (install: AgentView["engines"]["claude"]["install"]) =>
    viewOf({
      engines: { ...viewOf().engines, claude: { ...ABSENT, install } },
      session: sessionOn("claude"),
      access: "asks",
    });
  const agent = await card(on({ state: "installing", line: "Downloading 13%" }));
  const status = () => container.querySelector('[aria-label="Claude setup"]');
  expect(status()?.textContent).toBe("Downloading 13%");
  await agent.show(on({ state: "installed", version: "2.1.325" }));
  expect(status()?.textContent).toContain("On this computer");
  await agent.show(
    on({
      state: "failed",
      problem: {
        code: "ENGINE_INSTALL_FAILED",
        message: "Couldn't reach claude.ai. Check your connection, then Try again.",
      },
    }),
  );
  expect(status()?.textContent).toBe(
    "Couldn't reach claude.ai. Check your connection, then Try again.",
  );
  expect(container.textContent).not.toContain("curl");
  expect(has("Try Claude again")).toBe(true);
});

test("a Copy that can't copy says so beside it, in the first open where no notice shows", async () => {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  await card(
    viewOf({
      engines: {
        ...viewOf().engines,
        pi: {
          ...ABSENT,
          get: { by: "hand", command: "curl -fsSL https://pi.dev/install.sh | sh" },
        },
      },
      session: sessionOn("pi"),
      access: "asks",
    }),
  );
  await click("Copy the command that installs Pi");
  expect(container.textContent).toContain("Matter couldn't copy the command.");
});

test("a pick that failed is sent again by Next, even where the view still shows that engine, and the card goes on only once it is on it", async () => {
  const agent = await card(one());
  agent.answers((request) =>
    request.type === "choose"
      ? {
          ok: false,
          problem: { code: "AGENT_ENGINE_REFUSED", message: "Couldn't switch to Codex" },
        }
      : { ok: true },
  );
  await click("Next");
  expect(alert()).toBe("Couldn't switch to Codex");
  // As the view may still say while the failed move was under way.
  await agent.show({ ...one(), access: "decides", session: sessionOn("codex") });
  const answer = holdChoices(agent);
  await click("Next");
  expect(choices(agent.asked).filter((each) => each.type === "choose")).toHaveLength(2);
  expect(agent.went.on).toBe(0);
  await answer();
  expect(agent.went.on).toBe(1);
});

test("a Next whose pick a later one replaced stays, says so, and shows the engine that won", async () => {
  const agent = await card(one());
  const answer = holdChoices(agent);
  await click("Next");
  // Another pick (the conversation's own picker, another device) won meanwhile.
  await agent.show({ ...one(), access: "decides", session: sessionOn("claude") });
  await answer({ ok: true, picked: "superseded" });
  expect(agent.went.on).toBe(0);
  expect(status()).toBe("A later choice replaced Codex.");
  expect(container.textContent).toContain("Claude");
  expect(engines()).toEqual([]);
});

test("a Next whose pick waits for a running turn stays, saying so, and the next Next goes on without sending it again", async () => {
  const agent = await card(one());
  const answer = holdChoices(agent);
  await click("Next");
  await answer({ ok: true, picked: "queued" });
  expect(agent.went.on).toBe(0);
  expect(status()).toContain("takes over once Matter's agent finishes its turn");
  await click("Next");
  expect(agent.went.on).toBe(1);
  expect(choices(agent.asked).filter((each) => each.type === "choose")).toHaveLength(1);
});

test("two presses on Next before the card draws again send one choice", async () => {
  const agent = await card(one());
  const answer = holdChoices(agent);
  await act(async () => {
    button("Next").click();
    button("Next").click();
  });
  expect(choices(agent.asked)).toEqual([
    { type: "set-access", access: "decides" },
    { type: "choose", engine: "codex" },
  ]);
  await answer();
  expect(agent.went.on).toBe(1);
});

test("an engine's setup step can't be pressed while a choice is on its way", async () => {
  const signedOut = viewOf({
    engines: { ...viewOf().engines, claude: { ...INSTALLED, identity: { signedIn: false } } },
    session: sessionOn("claude", { auth: { state: "signedOut" } }),
  });
  const agent = await card(signedOut);
  let kept = () => {};
  agent.answers((request) =>
    request.type === "set-access"
      ? new Promise<AgentReply>((answer) => {
          kept = () => answer({ ok: true });
        })
      : { ok: true },
  );
  await click("Next");
  expect(button("Sign in to Claude").matches(":disabled")).toBe(true);
  await click("Sign in to Claude");
  expect(agent.asked.filter((request) => request.type === "sign-in")).toEqual([]);
  await act(async () => kept());
});

test("an engine not on this computer is installed once chosen, by a press or by Next after a pick that failed", async () => {
  const agent = await card(viewOf());
  agent.answers((request) =>
    request.type === "choose"
      ? { ok: false, problem: { code: "AGENT_ENGINE_NOT_SAVED", message: "The disk is full" } }
      : { ok: true },
  );
  await click("Claude");
  expect(agent.asked.filter((request) => request.type === "install")).toEqual([]);
  agent.answers((request) =>
    request.type === "choose" ? { ok: true, picked: "applied" } : { ok: true },
  );
  await click("Next");
  expect(agent.asked.filter((request) => request.type === "install")).toEqual([
    { type: "install", engine: "claude" },
  ]);
});

test("Matter's conversation lets go of a pick a later one replaced, showing where the agent's went", async () => {
  const agent = fakeAgent(viewOf());
  agent.answers((request) =>
    request.type === "choose" ? { ok: true, picked: "superseded" } : { ok: true },
  );
  await act(async () => root.render(<Cards store={agent.store} />));
  await click("Codex");
  await agent.show(viewOf({ engineChoice: undefined }));
  expect(container.textContent).not.toMatch(/Switching|applying/i);
  expect(pressed("Agent")).toEqual([]);
  expect(container.querySelector('[role="status"]')).toBeNull();
});

/** A Welcome replay: Claude chosen and its way of working saved, as Settings → Replay finds them. */
const replayed = (partial: Partial<AgentView> = {}) =>
  viewOf({
    engines: { ...viewOf().engines, claude: INSTALLED, codex: INSTALLED },
    session: sessionOn("claude", { connection: { state: "ready" } }),
    access: "asks",
    ...partial,
  });

test("on a replay, Next with nothing touched sends nothing, how it works and the engine included", async () => {
  const agent = await card(replayed());
  await click("Next");
  expect(agent.asked).toEqual([{ type: "open" }]);
  expect(agent.went.on).toBe(1);
  // Later neither.
  const again = await card(replayed());
  await click("Later");
  expect(choices(again.asked)).toEqual([]);
});

test("on a replay, a way of working the person pressed is the one thing Next sends", async () => {
  const agent = await card(replayed());
  await click("Works on its own");
  await click("Next");
  expect(choices(agent.asked)).toEqual([{ type: "set-access", access: "own" }]);
  expect(agent.went.on).toBe(1);
});

test("on a replay, a pick held for a running turn stays the card's engine, whatever the view names, and Next sends it no more", async () => {
  const agent = await card(replayed());
  agent.answers((request) =>
    request.type === "choose" ? { ok: true, picked: "queued" } : { ok: true },
  );
  await click("Change");
  await click("Codex");
  // The view still names Claude: the turn holds the move.
  await agent.show(replayed());
  expect(pressed("Agent")).toEqual(["Codex"]);
  await click("Next");
  expect(choices(agent.asked)).toEqual([{ type: "choose", engine: "codex" }]);
  expect(agent.went.on).toBe(1);
});

test("after Change, a press on the engine whose pick failed sends it again, though the view names it", async () => {
  const agent = await card(replayed());
  agent.answers((request) =>
    request.type === "choose"
      ? {
          ok: false,
          problem: { code: "AGENT_ENGINE_REFUSED", message: "Couldn't switch to Codex" },
        }
      : { ok: true },
  );
  await click("Change");
  await click("Codex");
  // As the view may say while the failed move was under way.
  await agent.show(replayed({ session: sessionOn("codex", { connection: { state: "ready" } }) }));
  // The engines are still shown, the failed one pressed: a press sends it again.
  expect(pressed("Agent")).toEqual(["Codex"]);
  await click("Codex");
  expect(choices(agent.asked)).toEqual([
    { type: "choose", engine: "codex" },
    { type: "choose", engine: "codex" },
  ]);
});

test("a way of working taken shows as taken while the view still names the one before", async () => {
  const agent = await card(replayed());
  await click("Change");
  await click("Works on its own");
  await click("Codex");
  expect(choices(agent.asked)).toEqual([
    { type: "set-access", access: "own" },
    { type: "choose", engine: "codex" },
  ]);
  // The view lags: it still says "asks".
  await agent.show(replayed({ session: sessionOn("codex", { connection: { state: "ready" } }) }));
  expect(pressed("Permissions")).toEqual(["Works on its own"]);
});

test("a send not answered for a while says so and lets Later go on, without taking the choice back", async () => {
  const agent = await card(one());
  const answer = holdChoices(agent);
  // The card's clock, faked from the press on: nothing waits on real time.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await click("Next");
    expect(button("Later").matches(":disabled")).toBe(true);
    await act(async () => vi.advanceTimersByTime(CHOICE_SLOW_MS - 1));
    expect(status()).toContain("Choosing Codex");
    await act(async () => vi.advanceTimersByTime(1));
  } finally {
    vi.useRealTimers();
  }
  expect(status()).toContain("This is taking long");
  expect(button("Later").matches(":disabled")).toBe(false);
  expect(button("Next").getAttribute("aria-busy")).toBe("true");
  await click("Later");
  expect(agent.went.later).toBe(1);
  // Its answer, when it comes, takes nobody anywhere: they went on.
  await answer();
  expect(agent.went.on).toBe(0);
  expect(choices(agent.asked).filter((each) => each.type === "choose")).toHaveLength(1);
});

test("an engine and a way an answer took stay the card's, while the view still says nothing is chosen: Next sends no proposal over them", async () => {
  // Claude proposed; nothing chosen or saved, as the view says until it catches up.
  const fresh = viewOf({ engines: { ...viewOf().engines, claude: INSTALLED, codex: INSTALLED } });
  const agent = await card(fresh);
  expect(pressed("Agent")).toEqual(["Claude"]);
  await click("Works on its own");
  await click("Codex");
  expect(choices(agent.asked)).toEqual([
    { type: "set-access", access: "own" },
    { type: "choose", engine: "codex" },
  ]);
  // Taken by their answers; the view lags.
  await agent.show(fresh);
  expect(pressed("Agent")).toEqual(["Codex"]);
  expect(pressed("Permissions")).toEqual(["Works on its own"]);
  await click("Next");
  expect(choices(agent.asked)).toHaveLength(2);
  expect(agent.went.on).toBe(1);
});

test("decided: on a replay where nothing was ever saved, the proposal is drawn selected as a press is, and Next keeps it", async () => {
  // The person pressed Later at their first open: no engine chosen, no way saved.
  const never = viewOf({ engines: { ...viewOf().engines, claude: INSTALLED } });
  const agent = await card(never);
  // Selected as a pressed choice is: the same control, pressed.
  expect(button("Claude").getAttribute("aria-pressed")).toBe("true");
  expect(button("Decides when to ask").getAttribute("aria-pressed")).toBe("true");
  await click("Next");
  expect(choices(agent.asked)).toEqual([
    { type: "set-access", access: "decides" },
    { type: "choose", engine: "claude" },
  ]);
  expect(agent.went.on).toBe(1);
});

test("a pick an older computer answers with a bare success is read as applied: the card goes on", async () => {
  const agent = await card(one());
  agent.answers(() => ({ ok: true }));
  await click("Next");
  expect(agent.went.on).toBe(1);
});
