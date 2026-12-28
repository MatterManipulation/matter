// @vitest-environment jsdom
import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentBridge, AgentEvent, QuarkAgentWaiting } from "../src/agent/bridge.ts";
import type { AgentView, ApprovalView, EngineView, SessionView } from "../src/agent/view.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { started } from "../src/renderer/window-area.ts";
import {
  type ConfirmationRequest,
  type ConfirmationResolution,
  MATTER_REQUESTER,
} from "../src/sdk/confirmations.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { secretCard } from "../src/server/agent-secrets.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import { ModalBackdrop, ModalPanel } from "../src/ui/index.tsx";
import { agentBridge, desktopBridge, matterConversation } from "./bridge-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";
import { quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];
HTMLCanvasElement.prototype.toDataURL = () => "";

const NOW = Date.now();
const asked = (minutesAgo: number) => NOW - minutesAgo * 60_000;

function request(
  id: string,
  title: string,
  minutesAgo: number,
  extra: Partial<ConfirmationRequest> = {},
): ConfirmationRequest {
  return {
    id,
    title,
    rows: [{ label: "Env", value: "production", warn: true }],
    confirmLabel: "Deploy",
    requester: { id: "board", installation: "board", title: "Board" },
    askedAt: asked(minutesAgo),
    ...extra,
  };
}

/** Main's queue as the window hears it: what the test pushes, and the answers given. */
function desktop() {
  const answers: ConfirmationResolution[] = [];
  // Every conversation and the waiting card hear them.
  const listeners = new Set<(requests: ConfirmationRequest[]) => void>();
  const bridge = desktopBridge({
    platform: "darwin",
    confirmations: {
      snapshot: async () => [],
      subscribe(next) {
        listeners.add(next);
        return () => listeners.delete(next);
      },
      resolve: async (answer) => {
        answers.push(answer);
        return { ok: true };
      },
    },
  });
  return {
    bridge,
    answers,
    push: (requests: ConfirmationRequest[]) =>
      act(async () => {
        for (const listener of listeners) listener(requests);
      }),
  };
}

const installed: EngineView = {
  program: { by: "person", version: "1", path: "/usr/local/bin/agent" },
  get: { by: "installer", command: "curl -fsSL https://chatgpt.com/codex/install.sh | bash" },
  install: { state: "installed", version: "1" },
  signIn: { state: "idle" },
};
const session: SessionView = {
  engine: "claude",
  auth: { state: "signedIn", label: "Claude Max" },
  connection: { state: "ready" },
  options: [],
  running: true,
  queued: [],
  approvals: [],
  questions: [],
  commands: [],
};

/** Matter's agent as the window hears it. */
function agent() {
  let listener: ((event: AgentEvent) => void) | undefined;
  const conversation = matterConversation();
  const bridge = agentBridge({
    conversation: conversation.group,
    subscribe(next) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  });
  window.matterAgent = bridge;
  return {
    bridge,
    approvals: (approvals: ApprovalView[]) =>
      act(async () => {
        const view: AgentView = {
          engines: {
            claude: installed,
            codex: installed,
            opencode: installed,
            pi: installed,
            antigravity: installed,
          },
          session: { ...session, approvals },
        };
        conversation.view(view);
        listener?.({ type: "view", view });
      }),
  };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  // Only the waits: dates stay real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  delete window.matterAgent;
  forgetConversations();
  vi.useRealTimers();
});

const start = async (bridge: DesktopBridge, agentBridge?: AgentBridge) => {
  await act(async () =>
    root.render(<MatterApp bridge={bridge} {...(agentBridge ? { agentBridge } : {})} />),
  );
  await act(async () => {});
};
/** The dialog is portaled to the body, over the windows. */
const dialog = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Waiting for you"]');
/** Where the item shown is among those waiting ("1 of 2"); none when it waits alone. */
const position = () => dialog()?.querySelector('[role="status"]')?.textContent ?? null;
/** The item itself, which holds the focus as the card opens. */
const item = () => dialog()?.querySelector<HTMLElement>(".waiting-detail") ?? null;
const heading = () => dialog()?.querySelector("h2")?.textContent;
const who = () => dialog()?.querySelector(".waiting-who")?.textContent;
const buttonIn = (scope: ParentNode | null, label: string) =>
  [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent === label,
  ) ?? null;
const press = async (element: HTMLElement | null) => {
  if (!element) throw new Error("Nothing to press");
  await act(async () => element.click());
};
/** The moment an item's answers wait after it shows unpicked. */
const armed = () => act(async () => vi.advanceTimersByTime(700));
const key = (target: Element | null, name: string) =>
  act(async () => {
    target?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  });

test("everything waiting shows on one card, oldest first, and answering one moves to the next", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  expect(dialog()).toBeNull();
  const deploy = request("deploy", "Deploy web-app to production?", 4);
  const remove = request("remove", "Remove Notes?", 1, {
    requester: MATTER_REQUESTER,
    confirmLabel: "Remove",
    danger: true,
  });
  await push([deploy, remove]);
  expect(position()).toBe("1 of 2");
  expect(heading()).toBe("Deploy web-app to production?");
  // The item has the focus, and the answers wait a moment: nothing typed or
  // clicked for something else lands on an answer.
  expect(document.activeElement).toBe(item());
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(true);
  await armed();

  await press(buttonIn(dialog(), "Deploy"));
  expect(answers).toEqual([{ id: "deploy", decision: "confirmed" }]);
  await push([remove]);
  // The next shows in its place, its answers waiting again. Alone, it says
  // no position: the focus is on the item, not on an answer.
  expect(heading()).toBe("Remove Notes?");
  expect(position()).toBeNull();
  expect(buttonIn(dialog(), "Decline")?.disabled).toBe(true);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Remove Notes?");
  await armed();
  await press(buttonIn(dialog(), "Decline"));
  expect(answers.at(-1)).toEqual({ id: "remove", decision: "cancelled" });
  await push([]);
  expect(dialog()).toBeNull();
});

test("a request with a second way to confirm and its own decline says which the person chose, and Enter never answers it", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  await push([
    request("site", "Let the agent work on shop.example?", 1, {
      caller: { kind: "outside" },
      confirmLabel: "Allow once",
      alternative: { label: "Always allow" },
      declineLabel: "Deny",
      deliberate: true,
    }),
  ]);
  await armed();
  const form = dialog()?.querySelector("form");
  await act(async () => {
    form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(answers).toEqual([]);
  expect(buttonIn(dialog(), "Deny")).not.toBeNull();
  await press(buttonIn(dialog(), "Always allow"));
  expect(answers).toEqual([{ id: "site", decision: "confirmed", alternative: true }]);
});

test("a name to type confirms only as written, character for character", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  await push([request("deploy", "Deploy web-app?", 1, { typeToConfirm: "production" })]);
  await armed();
  const field = [...(dialog()?.querySelectorAll("label") ?? [])]
    .find((label) => label.textContent?.startsWith("Type production to confirm"))
    ?.querySelector("input");
  const type = (text: string) =>
    act(async () => {
      if (!field) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await type("production ");
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(true);
  await type("production");
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(false);
});

test("a quark's secret an agent asks for shows under the quark's name, and Save sends what was typed into its hidden field", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  const description = "A token with repo scope, from your account's settings.";
  await push([
    {
      ...secretCard({ key: "token", title: "GitHub token", description }, "token"),
      id: "secret",
      requester: { id: "code-host", installation: "code-host", title: "Code host" },
      askedAt: asked(1),
    },
  ]);
  await armed();
  const card = dialog();
  expect(card?.textContent).toContain("Code host");
  expect(heading()).toContain("GitHub token");
  expect(card?.textContent).toContain(description);
  const field =
    [...(card?.querySelectorAll("label") ?? [])].find(
      (label) => label.textContent === "GitHub token",
    )?.control ?? null;
  if (!(field instanceof HTMLInputElement)) throw new Error("No field labelled by the secret");
  expect(field.type).toBe("password");
  // No note goes with a decline: it would reach the agent as text, the secret maybe in it.
  expect(buttonIn(card, "Add a note for the agent")).toBeNull();
  // It can still wait: the agent asked, and the person may answer later.
  expect(buttonIn(card, "Later")).not.toBeNull();
  expect(buttonIn(card, "Save")?.disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      " ghp_typed ",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(buttonIn(card, "Save"));
  // Exactly as typed, spaces and all.
  expect(answers).toEqual([{ id: "secret", decision: "confirmed", inputValue: " ghp_typed " }]);
});

test("a request the person started has no Later and no note, and Escape cancels it", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  await push([
    request("mine", "Generate read-only credentials for zones?", 0, { caller: { kind: "person" } }),
  ]);
  await armed();
  expect(buttonIn(dialog(), "Later")).toBeNull();
  expect(buttonIn(dialog(), "Cancel")).not.toBeNull();
  expect(buttonIn(dialog(), "Add a note for the agent")).toBeNull();
  await key(dialog(), "Escape");
  expect(answers).toEqual([{ id: "mine", decision: "cancelled" }]);
});

test("Enter on a dangerous request's item answers nothing and leaves the focus on the item", async () => {
  const { bridge, push, answers } = desktop();
  await start(bridge);
  await push([
    request("deploy", "Deploy web-app?", 2),
    request("remove", "Remove Notes?", 1, {
      requester: MATTER_REQUESTER,
      confirmLabel: "Remove",
      danger: true,
    }),
  ]);
  await key(item(), "ArrowRight");
  expect(heading()).toBe("Remove Notes?");
  await armed();
  await key(item(), "Enter");
  expect(answers).toEqual([]);
  expect(document.activeElement).toBe(item());
});

test("a request Matter's agent's call raised waits in its conversation while that shows, answered there, and on the card while a dialog covers it", async () => {
  saveArea(started(["conversation"]));
  const { bridge, answers, push } = desktop();
  // The conversation answers through the bridge Matter's page is given, as the waiting card does.
  const globals = globalThis as { matter?: unknown };
  globals.matter = bridge;
  onTestFinished(() => {
    delete globals.matter;
  });
  const matterAgent = agent();
  const Page = ({ covered }: { covered: boolean }) => (
    <>
      <MatterApp bridge={bridge} agentBridge={matterAgent.bridge} />
      {covered && (
        <ModalBackdrop onClose={() => {}}>
          <ModalPanel width="narrow" aria-label="Add marketplace">
            <p>Adding</p>
          </ModalPanel>
        </ModalBackdrop>
      )}
    </>
  );
  await act(async () => root.render(<Page covered={false} />));
  await act(async () => {});
  await matterAgent.approvals([]);
  const schedule = request("schedule", "Add a schedule?", 1, {
    requester: MATTER_REQUESTER,
    caller: { kind: "matter-agent" },
    confirmLabel: "Add",
  });
  // An outside agent's has no conversation in Matter: it waits on the card.
  await push([schedule, request("deploy", "Deploy web-app?", 0, { caller: { kind: "outside" } })]);
  const inConversation = () =>
    [...container.querySelectorAll('[aria-label="Waiting for your answer"]')].filter(
      (panel) => !dialog()?.contains(panel) && panel.textContent?.includes("Add a schedule?"),
    );
  expect(inConversation()).toHaveLength(1);
  expect(heading()).toBe("Deploy web-app?");
  expect(position()).toBeNull();
  // Covered, the conversation can't be answered: the card holds it too.
  await act(async () => root.render(<Page covered />));
  expect(heading()).toBe("Add a schedule?");
  expect(position()).toBe("1 of 2");
  await act(async () => root.render(<Page covered={false} />));
  await armed();
  await press(buttonIn(inConversation()[0] ?? null, "Add"));
  expect(answers).toEqual([{ id: "schedule", decision: "confirmed" }]);
});

test("a quark agent's question its window draws waits there while the person can answer it there, and on the card otherwise", async () => {
  const { bridge } = desktop();
  let listener: ((waiting: QuarkAgentWaiting[]) => void) | undefined;
  const withQuarks: AgentBridge = {
    ...agent().bridge,
    quarkAgents: {
      snapshot: async () => [],
      subscribe(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    },
  };
  const question = (id: string, message: string) => ({
    id,
    kind: "form" as const,
    askedAt: asked(1),
    message,
    fields: [{ key: "pick", kind: "text" as const, title: "Pick", required: false }],
  });
  const theme = question("theme", "Which theme?");
  const palette = question("palette", "Which palette?");
  const board: QuarkDescriptor = {
    manifest: {
      id: "board",
      title: "Board",
      version: "0.1.0",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: "Board.",
      renderer: "ui.js",
      window: { width: 600, height: 400 },
      views: ONE_SCREEN_VIEWS,
      operations: [],
    },
    installation: "board",
    revision: "r1",
    enabled: true,
    status: "ready",
    run: 1,
    source: { kind: "folder", path: "/quarks/board" },
    rendererUrl: "app://matter/quarks/board/ui.js",
  };
  // Board's window draws its agent's conversation with one of its questions,
  // and a dialog that covers it.
  const Conversation = () => {
    const [covered, setCovered] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setCovered(true)}>
          Rename
        </button>
        <PendingPanel
          onOpenLink={() => {}}
          asks={[
            {
              request: {
                owner: { kind: "quark", installation: "board", key: "builder", record: "life-1" },
                kind: "question",
                question: theme,
              },
            },
          ]}
          calls={new Map()}
        />
        {covered && (
          <ModalBackdrop onClose={() => {}} dismissible={false}>
            <ModalPanel width="narrow" aria-label="Rename">
              <p>Board renames.</p>
              <button type="button" onClick={() => setCovered(false)}>
                Done
              </button>
            </ModalPanel>
          </ModalBackdrop>
        )}
      </>
    );
  };
  saveArea(started([quarkWindow("board")]));
  await act(async () =>
    root.render(
      <MatterApp
        bridge={{
          ...bridge,
          state: async () => ({
            quarks: [board],
            permissions: { installations: {}, seeWindows: true },
            hostStatus: "ready",
          }),
        }}
        agentBridge={withQuarks}
        loadQuark={async () => ({
          default: oneScreen({ View: Conversation }),
        })}
      />,
    ),
  );
  await act(async () => {});
  await act(async () =>
    listener?.([
      {
        owner: { kind: "quark", installation: "board", key: "builder", record: "life-1" },
        quark: { id: "board", title: "Board" },
        name: "Builder",
        approvals: [],
        questions: [theme, palette],
      },
    ]),
  );
  // The one the window draws waits there; the other, on the card.
  expect(document.querySelector('[aria-label="Waiting for your answer"]')).not.toBeNull();
  expect(dialog()?.textContent).toContain("Which palette?");
  expect(dialog()?.textContent).not.toContain("Which theme?");
  // Under the window's dialog it can't be answered there: the card has it too.
  const rename = buttonIn(container, "Rename");
  rename?.focus();
  await press(rename);
  expect(dialog()?.textContent).toContain("Which theme?");
  // The dialog closes: it is answerable in its window again.
  await press(buttonIn(container, "Done"));
  expect(dialog()?.textContent).not.toContain("Which theme?");
});

test("an answer Matter didn't take says so, development's double effects included", async () => {
  const { bridge, push } = desktop();
  if (bridge.confirmations) bridge.confirmations.resolve = async () => ({ ok: false });
  await act(async () =>
    root.render(
      <StrictMode>
        <MatterApp bridge={bridge} />
      </StrictMode>,
    ),
  );
  await act(async () => {});
  await push([request("deploy", "Deploy web-app?", 1)]);
  await armed();
  const before = dialog()?.textContent;
  await press(buttonIn(dialog(), "Deploy"));
  // The request stays, and the card says something more.
  expect(heading()).toBe("Deploy web-app?");
  expect(dialog()?.textContent).not.toBe(before);
});

/** Matter's card turning "Change your notes" on for Notes, as main stamps it. */
const permissionCard = (asks = false) =>
  request("turn-on", "Turn on “Change your notes” for Notes?", 1, {
    requester: { id: "notes", installation: "notes", title: "Notes" },
    caller: { kind: "outside", name: "Cursor" },
    rows: [],
    confirmLabel: asks ? "Turn on" : "Turn on and do this",
    declineLabel: "Keep off",
    deliberate: true,
    permission: {
      quark: "Notes",
      action: "Change your notes",
      asks,
      askedBy: "Cursor, outside Matter",
      call: {
        title: asks ? "Publish a note" : "Add a note",
        fields: [
          { name: "title", value: "Launch" },
          { name: "token", value: "••••••", masked: true },
        ],
      },
      covers: [
        { title: "Add a note", asks: false },
        { title: "Publish a note", asks: true },
      ],
    },
  });

test("Matter's card turning an allowed action on: who asks once, the call in one line, what stays on, and two answers", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  await push([permissionCard()]);
  await armed();
  expect(heading()).toBe("Turn on “Change your notes” for Notes?");
  // Who asks, said once, as the card's own line.
  expect(who()).toContain("Cursor, outside Matter");
  expect(dialog()?.textContent?.match(/Cursor, outside Matter/g)).toHaveLength(1);
  const text = dialog()?.textContent ?? "";
  for (const said of [
    "Add a note · title: Launch",
    "Until you turn it off in Settings, agents can use these without asking:",
    "Keep off is remembered: agents can't ask for this again.",
  ])
    expect(text).toContain(said);
  // Its input is under Details, closed; the secret masked when it opens.
  expect(text).not.toContain("••••••");
  const details = buttonIn(dialog(), "Details ");
  expect(details?.getAttribute("aria-expanded")).toBe("false");
  await press(details);
  expect(dialog()?.textContent).toContain("token••••••");
  const stays = [...(dialog()?.querySelectorAll("li") ?? [])].map((each) => each.textContent);
  expect(stays).toEqual(["Add a note", "Publish a noteasks first"]);
  // Two answers, no third: putting it aside is Escape's, as on every card.
  const buttons = [...(dialog()?.querySelectorAll(".confirm-answers button") ?? [])];
  expect(buttons.map((each) => each.textContent)).toEqual(["Keep off", "Turn on and do this"]);
  expect(buttonIn(dialog(), "Later")).toBeNull();
  expect(buttonIn(dialog(), "Add a note for the agent")).toBeNull();
  // Each answer is described by what it does.
  const described = (label: string) =>
    document.getElementById(buttonIn(dialog(), label)?.getAttribute("aria-describedby") ?? "")
      ?.textContent;
  expect(described("Keep off")).toBe("Keep off is remembered: agents can't ask for this again.");
  expect(described("Turn on and do this")).toBe(
    "Until you turn it off in Settings, agents can use these without asking:",
  );
  // Heard as it arrives, by its title.
  expect(dialog()?.querySelector('[aria-live="polite"]')?.textContent).toBe(
    "Turn on “Change your notes” for Notes?",
  );
  await press(buttonIn(dialog(), "Keep off"));
  expect(answers).toEqual([{ id: "turn-on", decision: "cancelled" }]);
});

test("Matter's card shows a path its call is given whole, in a line of its own, and the call's line the rest", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  const path = "/home/ada/Projects/launch/exports/2026/december/square-edition-final.svg";
  const card = permissionCard();
  if (!card.permission) throw new Error("Missing fixture");
  await push([
    {
      ...card,
      permission: {
        ...card.permission,
        call: {
          title: "Export a document",
          // Where it goes first, as Matter lists it, whatever order the agent sent.
          fields: [
            { name: "path", value: path, path: true },
            { name: "document", value: "Launch" },
            { name: "version", value: "7f7a7300" },
          ],
        },
      },
    },
  ]);
  await armed();
  const said = [...(dialog()?.querySelectorAll("*") ?? [])].map((each) => each.textContent);
  // The call's one line by keys, the path left out of it, and the path whole.
  expect(said).toContain("Export a document · document: Launch · version: 7f7a7300");
  expect(said).toContain(`path: ${path}`);
  // Under Details too, each value by its key.
  await press(buttonIn(dialog(), "Details "));
  const named = [...(dialog()?.querySelectorAll("dt") ?? [])].map((each) => each.textContent);
  expect(named).toEqual(["path", "document", "version"]);
});

test("Matter's card that leaves values out says so in a line of its own, ahead of every path and with Details closed", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  const card = permissionCard();
  if (!card.permission) throw new Error("Missing fixture");
  const summary = "101 of its values aren't listed here. The call uses them too.";
  await push([
    {
      ...card,
      summary,
      permission: {
        ...card.permission,
        call: { title: "Export files", fields: [{ name: "path", value: "/p0", path: true }] },
      },
    },
  ]);
  await armed();
  expect(buttonIn(dialog(), "Details ")?.getAttribute("aria-expanded")).toBe("false");
  const lines = [...(dialog()?.querySelectorAll("p") ?? [])].map((each) => each.textContent);
  expect(lines).toContain(summary);
  expect(lines.indexOf(summary)).toBeLessThan(lines.indexOf("path: /p0"));
});

test("on Matter's card turning an action on, focus starts on Keep off, Enter and Space answer whichever answer has it, and a held key never does", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  await push([permissionCard()]);
  // On the card as it shows, then on Keep off once its answers take a press.
  expect(document.activeElement).toBe(item());
  await armed();
  expect(document.activeElement).toBe(buttonIn(dialog(), "Keep off"));
  // The same rule for both keys on both answers: a focused answer takes a
  // fresh press of either, and never a key held since before it got there.
  for (const label of ["Keep off", "Turn on and do this"])
    for (const name of ["Enter", " "])
      for (const repeat of [false, true]) {
        const pressed = new KeyboardEvent("keydown", {
          key: name,
          repeat,
          bubbles: true,
          cancelable: true,
        });
        buttonIn(dialog(), label)?.dispatchEvent(pressed);
        expect([label, name, repeat, pressed.defaultPrevented]).toEqual([
          label,
          name,
          repeat,
          repeat,
        ]);
      }
  expect(answers).toEqual([]);
});

test("Matter's card for a tool that asks itself only turns it on, and says the quark still asks first", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  await push([permissionCard(true)]);
  await armed();
  expect(dialog()?.textContent).toContain("Notes still asks you first.");
  expect(buttonIn(dialog(), "Turn on and do this")).toBeNull();
  await press(buttonIn(dialog(), "Turn on"));
  expect(answers).toEqual([{ id: "turn-on", decision: "confirmed" }]);
});

test("Matter's card turning an action on that arrives while the person types leaves their keys where they are", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  const field = document.createElement("textarea");
  document.body.append(field);
  onTestFinished(() => field.remove());
  field.focus();
  await push([permissionCard()]);
  await armed();
  expect(document.activeElement).toBe(field);
  for (const name of ["Enter", " "]) await key(field, name);
  expect(answers).toEqual([]);
});
