// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent, AgentRequest } from "../src/agent/bridge.ts";
import type { AgentAccess } from "../src/agent/engines.ts";
import type { PersonAct } from "../src/agent/protocol.ts";
import type { AgentView, EngineView, SessionView } from "../src/agent/view.ts";
import type { Entry } from "../src/home/transcript.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { FIRST_OPEN, type Onboarding } from "../src/sdk/onboarding.ts";
import type { Person } from "../src/sdk/person.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { agentBridge, desktopBridge, matterConversation } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";

/** The test quark's defineUi, for the parts its manifest names. */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
// jsdom has no canvas: the backdrops and the galaxy paint nothing here, and
// there is no WebGL, so the first open starts at its look cards.
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];
HTMLCanvasElement.prototype.toDataURL = () => "";

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete window.matterAgent;
  forgetConversations();
  vi.restoreAllMocks();
});

/** Claude as the window sees it once chosen: its setup, and the conversation on it. */
type Chosen = EngineView & Omit<SessionView, "engine">;
const engine = (partial: Partial<Chosen>): Chosen => ({
  program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
  get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
  install: { state: "installed", version: "1" },
  auth: { state: "unknown" },
  signIn: { state: "idle" },
  connection: { state: "stopped" },
  options: [],
  running: false,
  queued: [],
  approvals: [],
  questions: [],
  commands: [],
  ...partial,
});

/** Matter at a first open, with what it saves and what its agent is asked. */
async function firstOpen(
  onboarding: Onboarding = FIRST_OPEN,
  {
    personSaved,
  }: {
    /** Each save of who the person is waits for it. */
    personSaved?: Promise<void>;
  } = {},
) {
  const saved = { onboarding: [] as Onboarding[] };
  const people: Person[] = [];
  const asked: AgentRequest[] = [];
  /** The person's acts, and the conversation each named. */
  const acts: { owner: ConversationAddress; act: PersonAct }[] = [];
  let listener: ((event: AgentEvent) => void) | undefined;
  const desktop: DesktopBridge = desktopBridge({
    platform: "darwin",
    state: async () => ({
      quarks: [],
      hostStatus: "ready",
      permissions: { installations: {}, seeWindows: true },
    }),
    appearance: { snapshot: appearanceSnapshot() },
    onboarding: {
      snapshot: onboarding,
      save: async (next) => void saved.onboarding.push(next),
    },
    person: {
      snapshot: {},
      save: async (next) => {
        await personSaved;
        people.push(next);
        return next;
      },
    },
  });
  const conversation = matterConversation();
  const agent = agentBridge({
    conversation: conversation.group,
    request: async (request) => {
      asked.push(request);
      // A pick is answered once the conversation is on it, as main answers.
      return request.type === "choose" ? { ok: true, picked: "applied" } : { ok: true };
    },
    act: async (owner, done) => {
      acts.push({ owner, act: done });
      return { ok: true };
    },
    subscribe(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  });
  window.matterAgent = agent;
  await act(async () => root.render(<MatterApp bridge={desktop} agentBridge={agent} />));
  await act(async () => {});
  return {
    saved,
    people,
    asked,
    acts,
    /** What Claude's conversation holds now. */
    write: (entries: Entry[]) => act(async () => conversation.entries(entries)),
    /** What the conversation's window, or the first ask, asked of it. */
    window: conversation.asked,
    /** The agent reports Claude chosen and where it is, or nothing chosen
     * (Claude then as `unchosen` says, on this computer by default), and how
     * the person chose it works. */
    report: (
      claude: Chosen | null,
      access?: AgentAccess,
      unchosen?: Chosen,
      {
        engineChoice,
        readLags = false,
      }: {
        engineChoice?: AgentView["engineChoice"];
        /** The conversation is still read as it was, as just after a choice. */
        readLags?: boolean;
      } = {},
    ) => {
      const { program, get, install, signIn, firstUse, ...session } =
        claude ?? unchosen ?? engine({});
      const installed = {
        program,
        get,
        install: engine({}).install,
        signIn: engine({}).signIn,
      };
      return act(async () => {
        const view: AgentView = {
          engines: {
            opencode: {
              program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
              get: {
                by: "installer",
                command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
              },
              install: { state: "absent" },
              signIn: { state: "idle" },
            },
            pi: {
              program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
              get: {
                by: "installer",
                command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
              },
              install: { state: "absent" },
              signIn: { state: "idle" },
            },
            antigravity: {
              program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
              get: {
                by: "installer",
                command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash",
              },
              install: { state: "absent" },
              signIn: { state: "idle" },
            },
            claude: { program, get, install, signIn, ...(firstUse ? { firstUse } : {}) },
            codex: installed,
          },
          session: claude ? { engine: "claude", ...session } : null,
          ...(access ? { access } : {}),
          ...(engineChoice ? { engineChoice } : {}),
        };
        if (!readLags) conversation.view(view);
        listener?.({ type: "view", view });
      });
    },
  };
}

const heading = () => container.querySelector("h2")?.textContent ?? null;
/** Whether a card of the first open shows. */
const card = () => container.querySelector(".onboarding-card");
/** Matter's conversation, open where the first open ends. */
const matterWindow = () => container.querySelector('[role="dialog"][aria-label="Matter"]');
function button(name: string) {
  const found = [...container.querySelectorAll("button")].find(
    (item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}
const click = (name: string) => act(async () => button(name).click());
/** Types into Settings → You, in the field named `label`. */
async function word(label: string, text: string) {
  const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!input) throw new Error(`No word ${label}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
/** Leaves that word, which saves it. */
const leave = (label: string) =>
  act(async () =>
    container
      .querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)
      ?.dispatchEvent(new FocusEvent("focusout", { bubbles: true })),
  );

describe("the first open", () => {
  it("has the screen to itself: the search box's keys and a press on the mark open nothing over its cards", async () => {
    const { report } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    await report(null);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));
    });
    expect(container.querySelector('[role="dialog"][aria-label="Search Matter"]')).toBeNull();
    await click("Matter");
    expect(container.querySelector('[role="menuitem"]')).toBeNull();
    expect(heading()).toBe("Choose your agent");
  });

  it("puts the focus on the agent card's choice: the engines, then when it asks", async () => {
    const { report } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    await report(null);
    // None chosen yet: Claude, the first on this computer, is proposed, and Next has the focus.
    expect(document.activeElement).toBe(button("Next"));
    // A press focuses Claude; off while its pick is sent, it lets go of the focus.
    await act(async () => button("Claude").focus());
    await click("Claude");
    await act(async () => (document.activeElement as HTMLElement | null)?.blur());
    await report(
      engine({
        auth: { state: "signedIn", label: "Claude Max" },
        connection: { state: "needsAccess" },
      }),
    );
    // Chosen: when it asks, on the way pressed for it.
    expect(document.activeElement).toBe(button("Decides when to ask"));
    await click("Change");
    expect(document.activeElement).toBe(button("Claude"));
  });

  it("sets up the agent one step at a time, as the engine reports", async () => {
    const { asked, report, saved } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    expect(container.querySelector('[role="status"][aria-label="Starting"]')).not.toBeNull();
    expect(asked).toContainEqual({ type: "open" });
    const absent = engine({ install: { state: "absent" } });
    await report(null, undefined, absent);
    // Each engine says the account it signs in with, which is how a person knows it.
    const account = (name: string) =>
      document.getElementById(button(name).getAttribute("aria-describedby") ?? "")?.textContent;
    expect(account("Codex")).toBeTruthy();
    expect(account("Codex")).not.toBe(account("Claude"));
    await click("Claude");
    expect(asked).toContainEqual({ type: "choose", engine: "claude" });
    // Choosing one that isn't on this computer installs it, at once, once.
    await report(absent);
    expect(asked.filter((request) => request.type === "install")).toEqual([
      { type: "install", engine: "claude" },
    ]);
    await report(engine({ install: { state: "installing", line: "Downloading 40%" } }));
    expect(container.querySelector('[role="status"][aria-label="Claude setup"]')?.textContent).toBe(
      "Downloading 40%",
    );
    await report(engine({ auth: { state: "signedOut" } }));
    await click("Sign in to Claude");
    expect(asked).toContainEqual({ type: "sign-in", engine: "claude" });
    // What it downloads before its first use, in the download's own words.
    await report(
      engine({
        auth: { state: "signedIn", label: "Claude Max" },
        connection: { state: "connecting" },
        firstUse: { state: "downloading", doing: "Downloading Claude's SDK from npm" },
      }),
    );
    expect(container.querySelector('[role="status"][aria-label="Claude setup"]')?.textContent).toBe(
      "Getting Claude ready…",
    );
    // Signed in, it waits for how it works before it connects.
    await report(
      engine({
        auth: { state: "signedIn", label: "Claude Max" },
        connection: { state: "needsAccess" },
      }),
    );
    expect(container.textContent).toContain("Claude Max");
    // How it works went with the pick, as proposed, and shows pressed until it is kept.
    expect(asked.filter((request) => request.type === "set-access")).toEqual([
      { type: "set-access", access: "decides" },
    ]);
    const ways = ["Works on its own", "Decides when to ask", "Asks before each change"];
    expect(ways.map((way) => button(way).getAttribute("aria-pressed"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    await click("Next");
    // On to Matter's conversation: nothing about the person, and no look, on the way.
    expect(saved.onboarding.at(-1)?.step).toBe("done");
    expect(card()).toBeNull();
    expect(matterWindow()).not.toBeNull();
  });

  it("with an engine on this computer, one press goes from the agent card to Matter's conversation, which greets once connected", async () => {
    const { asked, report, saved } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    // Nothing chosen; Claude and Codex are on this computer: Claude comes first.
    await report(null);
    expect(button("Claude").getAttribute("aria-pressed")).toBe("true");
    expect(button("Decides when to ask").getAttribute("aria-pressed")).toBe("true");
    await click("Next");
    expect(
      asked.filter((request) => request.type === "choose" || request.type === "set-access"),
    ).toEqual([
      { type: "set-access", access: "decides" },
      { type: "choose", engine: "claude" },
    ]);
    // On once the agent answered the choice, which it does here at once.
    expect(saved.onboarding.at(-1)?.step).toBe("done");
    await report(engine({ connection: { state: "connecting" } }), "decides");
    expect(card()).toBeNull();
    expect(matterWindow()).not.toBeNull();
    await report(engine({ connection: { state: "ready" } }), "decides");
    expect(asked.filter((request) => request.type === "greet")).toEqual([{ type: "greet" }]);
  });

  it("opened again on a chosen engine that isn't on this computer, installs nothing until the person presses Install", async () => {
    // Chosen, its install cancelled, Matter quit: the card opens on that choice.
    const { asked, report } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    await report(engine({ install: { state: "absent" } }));
    expect(asked.filter((request) => request.type === "install")).toEqual([]);
    await click("Install Claude");
    expect(asked.filter((request) => request.type === "install")).toEqual([
      { type: "install", engine: "claude" },
    ]);
  });

  it("asks for another choice where the one saved is no longer offered", async () => {
    const { window: asked, report, write } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    await report(
      engine({
        auth: { state: "signedIn", label: "Claude Max" },
        connection: { state: "needsChoice", option: "model", saved: "opus-3" },
        options: [
          {
            id: "model",
            name: "Model",
            current: "opus-3",
            values: [
              { value: "opus-5", name: "Opus 5" },
              { value: "sonnet-5", name: "Sonnet 5" },
            ],
          },
        ],
      }),
    );
    await click("Model");
    await act(async () =>
      [...container.querySelectorAll('[role="menuitemradio"]')]
        .find((item) => item.textContent?.includes("Opus 5"))
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    expect(asked).toContainEqual({
      op: "set-option",
      option: "model",
      value: "opus-5",
    });
    // The engine refused it: the card says why, beside the picker.
    await write([
      {
        kind: "note",
        id: "n1",
        at: 1,
        text: "Claude didn't take that model: not on your plan",
        tone: "problem",
      },
    ]);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Claude didn't take that model: not on your plan",
    );
  });

  it("asks for another mode where the engine won't take the one for how it works", async () => {
    const { acts, report } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    await report(
      engine({
        auth: { state: "signedIn", label: "Claude Max" },
        connection: { state: "needsChoice", option: "mode", saved: "auto" },
        mode: {
          current: "default",
          values: [
            { value: "default", name: "Ask" },
            { value: "acceptEdits", name: "Accept edits" },
          ],
        },
      }),
    );
    await click("When it asks");
    await act(async () =>
      [...container.querySelectorAll('[role="menuitemradio"]')]
        .find((item) => item.textContent?.includes("Accept edits"))
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    expect(acts).toContainEqual({
      owner: { kind: "matter" },
      act: { op: "set-mode", mode: "acceptEdits" },
    });
  });

  it("says what an agent is for where it is chosen: on the agent card, and in the window of someone who skipped it", async () => {
    const sentence = "Your agent builds quarks, small apps you can change by asking.";
    const { report } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    await report(null);
    expect(container.textContent).toContain(sentence);
    // Later: Matter's window, with no agent chosen, says it too.
    await click("Later");
    expect(card()).toBeNull();
    expect(matterWindow()?.textContent).toContain(sentence);
  });

  it("Matter's conversation waits for an engine on its way, offering no engines meanwhile", async () => {
    const { report } = await firstOpen({ ...FIRST_OPEN, step: "agent", greeted: true });
    await report(null);
    await click("Later");
    await report(null, "decides", undefined, {
      engineChoice: { state: "applying", value: "claude" },
    });
    expect(matterWindow()?.textContent).toContain("Starting Claude");
    expect(matterWindow()?.querySelector('fieldset[aria-label="Agent"]')).toBeNull();
    // Nothing on its way: the engines to choose from.
    await report(null, "decides");
    expect(matterWindow()?.querySelector('fieldset[aria-label="Agent"]')).not.toBeNull();
  });

  it("after Next, Matter's conversation says it starts the engine until it is read on it, never offering the engines", async () => {
    const { report } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    await report(null);
    await click("Next");
    // As Next hands over: the agent says Claude is chosen and connecting while
    // the conversation is still read as it was before, with no engine.
    await report(engine({ connection: { state: "connecting" } }), "decides", undefined, {
      readLags: true,
    });
    expect(card()).toBeNull();
    expect(matterWindow()?.textContent).toContain("Starting Claude");
    expect(matterWindow()?.querySelector('fieldset[aria-label="Agent"]')).toBeNull();
    // Read on it, the conversation itself.
    await report(engine({ connection: { state: "connecting" } }), "decides");
    expect(matterWindow()?.textContent).not.toContain("Starting Claude");
    expect(matterWindow()?.querySelector('fieldset[aria-label="Agent"]')).toBeNull();
  });

  it("goes on to the workspace when the agent is left for later, choosing nothing", async () => {
    const { asked, saved, report } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    // As main reports it: nothing chosen is a session of null; Claude is on this computer.
    await report(null);
    await click("Later");
    expect(saved.onboarding.at(-1)?.step).toBe("done");
    expect(card()).toBeNull();
    expect(matterWindow()).not.toBeNull();
    // What was only pressed for them is not kept.
    expect(
      asked.filter((request) => request.type === "choose" || request.type === "set-access"),
    ).toEqual([]);
  });

  it("keeps the greeting given in the workspace through a replay", async () => {
    // Later on the agent card.
    const { asked, report, saved } = await firstOpen({ ...FIRST_OPEN, step: "agent" });
    await report(null);
    await click("Later");
    expect(card()).toBeNull();
    // The agent chosen in the workspace greets the person there.
    await report(engine({ connection: { state: "ready" } }));
    expect(asked.filter((request) => request.type === "greet")).toEqual([{ type: "greet" }]);
    expect(saved.onboarding.at(-1)).toMatchObject({ step: "done", greeted: true });
    // Settings → Appearance → Welcome → Replay, then on to the agent card.
    await act(async () =>
      container
        .querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-label^="Matter"]')
        ?.click(),
    );
    await click("Settings");
    await click("Appearance");
    await click("Replay");
    expect(saved.onboarding.at(-1)).toMatchObject({ step: "intro", greeted: true });
    await click("Next");
    // Settings' page waits behind the welcome: the card's own heading.
    expect(card()?.querySelector("h2")?.textContent).toBe("Choose your agent");
    await click("Next");
    expect(saved.onboarding.at(-1)).toMatchObject({ step: "done", greeted: true });
    // Nor is the greeting asked again.
    expect(asked.filter((request) => request.type === "greet")).toHaveLength(1);
  });

  it("shows the intro's still card where the intro can't play, and goes on from it", async () => {
    const { saved } = await firstOpen();
    // the word, the line under it, and the way on: nothing more
    expect(card()?.textContent).toBe("MatterYours to shapeNext");
    await click("Next");
    // The agent card comes next, whatever the sign-in.
    expect(saved.onboarding.at(-1)?.step).toBe("agent");
  });

  it("asks the agent once, after the first open, to greet the person", async () => {
    const { asked, report, saved } = await firstOpen({ ...FIRST_OPEN, step: "done" });
    // Not before the agent is connected.
    await report(engine({ connection: { state: "connecting" } }));
    expect(asked.filter((request) => request.type === "greet")).toEqual([]);
    await report(engine({ connection: { state: "ready" } }));
    expect(asked.filter((request) => request.type === "greet")).toEqual([{ type: "greet" }]);
    expect(saved.onboarding.at(-1)).toMatchObject({ step: "done", greeted: true });
    // Connected again later, it isn't asked again.
    await report(engine({ connection: { state: "connecting" } }));
    await report(engine({ connection: { state: "ready" } }));
    expect(asked.filter((request) => request.type === "greet")).toHaveLength(1);
  });

  it("doesn't greet a home that has greeted already", async () => {
    const { asked, report } = await firstOpen({ ...FIRST_OPEN, step: "done", greeted: true });
    await report(engine({ connection: { state: "ready" } }));
    expect(asked.filter((request) => request.type === "greet")).toEqual([]);
  });

  it("keeps what the person says about themselves in Settings → You, as each answer is complete", async () => {
    const { people } = await firstOpen({ ...FIRST_OPEN, step: "done", greeted: true });
    await act(async () =>
      container
        .querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-expanded="false"]')
        ?.click(),
    );
    await click("Settings");
    // Settings opens on You.
    expect(container.querySelector(".settings-pane-title")?.textContent).toBe("You");
    await word("Name", "Ada");
    expect(people).toEqual([]);
    await leave("Name");
    expect(people).toEqual([{ name: "Ada" }]);
    await click("I write code");
    expect(people.at(-1)).toEqual({ name: "Ada", codes: true });
  });

  it("Settings → You opened again while a save is out shows that answer, so a change after it doesn't undo it", async () => {
    let release = () => {};
    const personSaved = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { people } = await firstOpen(
      { ...FIRST_OPEN, step: "done", greeted: true },
      { personSaved },
    );
    await act(async () =>
      container
        .querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-expanded="false"]')
        ?.click(),
    );
    await click("Settings");
    await click("You");
    await word("Name", "Ada");
    await leave("Name");
    // Away and back while that save is out.
    await click("General");
    await click("You");
    expect(container.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe(
      "Ada",
    );
    await word("What you do", "Engineer");
    await leave("What you do");
    await act(async () => {
      release();
      await vi.waitFor(() =>
        expect(people).toEqual([{ name: "Ada" }, { name: "Ada", work: "Engineer" }]),
      );
    });
  });

  it("plays again from Settings, from its start", async () => {
    const { saved } = await firstOpen({ ...FIRST_OPEN, step: "done" });
    await act(async () =>
      container
        .querySelector<HTMLElement>('button[aria-haspopup="menu"][aria-expanded="false"]')
        ?.click(),
    );
    await click("Settings");
    await click("Appearance");
    await click("Replay");
    expect(saved.onboarding).toContainEqual(FIRST_OPEN);
    // the windows wait, and the tray with them, so it has the whole sky
    expect(container.querySelector('nav[aria-label="Minimized windows"]')).toBeNull();
    // jsdom has no WebGL, so it begins at the intro's still card
    expect(container.textContent).toContain("Yours to shape");
    // Through to its end, it gives back the windows it sent away: Settings,
    // where Replay was pressed, in front.
    await click("Next");
    await click("Later");
    expect(saved.onboarding.at(-1)?.step).toBe("done");
    const settings = container.querySelector<HTMLElement>('[role="dialog"][aria-label="Settings"]');
    expect(settings?.hidden).toBe(false);
    expect(settings?.getAttribute("aria-current")).toBe("true");
    expect(container.querySelector('nav[aria-label="Minimized windows"]')).toBeNull();
  });

  it("shows nothing of itself once over", async () => {
    await firstOpen({ ...FIRST_OPEN, step: "done" });
    expect(heading()).toBeNull();
    expect(card()).toBeNull();
  });
});
