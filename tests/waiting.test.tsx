// @vitest-environment jsdom
import { act, StrictMode, useContext, useEffect, useState } from "react";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type { AgentBridge, AgentEvent, QuarkAgentWaiting } from "../src/agent/bridge.ts";
import type { ApprovalView } from "../src/agent/view.ts";
import { saveArea } from "../src/home/window-area.ts";
import { MatterApp } from "../src/renderer/App.tsx";
import { started } from "../src/renderer/window-area.ts";
import {
  type ConfirmationRequest,
  type ConfirmationResolution,
  MATTER_REQUESTER,
} from "../src/sdk/confirmations.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { secretCard } from "../src/server/agent-secrets.ts";
import { testFrame } from "../src/testing/test-frame.ts";
import { ConfirmationForm } from "../src/ui/conversation/ConfirmationForm.tsx";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { QuestionForm } from "../src/ui/conversation/QuestionForm.tsx";
import { PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import { ModalBackdrop, ModalPanel } from "../src/ui/index.tsx";
import { WindowRouteContext } from "../src/ui/location.tsx";
import { installedView, runningSession } from "./agent-store-fixture.tsx";
import { agentBridge, desktopBridge, matterConversation } from "./bridge-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";
import { buttonIn, press, pressKey, typeInto } from "./page-controls.ts";
import { container, root, rootPerTest } from "./page-root.ts";
import { quarkOf, quarkWindow, WITH_WINDOW } from "./window-fixture.ts";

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
        const view = installedView(runningSession({ approvals }));
        conversation.view(view);
        listener?.({ type: "view", view });
      }),
  };
}

/** Matter with one quark, Board, whose agent asks what the test says. */
function quarkAgents() {
  let listener: ((waiting: QuarkAgentWaiting[]) => void) | undefined;
  const bridge: AgentBridge = {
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
  return {
    bridge,
    ask: (questions: QuarkAgentWaiting["questions"]) =>
      act(async () =>
        listener?.([
          {
            owner: { kind: "quark", installation: "board", key: "builder", record: "life-1" },
            quark: { id: "board", title: "Board" },
            name: "Builder",
            approvals: [],
            questions,
          },
        ]),
      ),
  };
}

beforeEach(() => {
  localStorage.clear();
  // Only the waits: dates stay real.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  delete window.matterAgent;
  forgetConversations();
  vi.useRealTimers();
});
rootPerTest();

const start = async (bridge: DesktopBridge, agentBridge?: AgentBridge) => {
  await act(async () =>
    root.render(<MatterApp bridge={bridge} {...(agentBridge ? { agentBridge } : {})} />),
  );
  await act(async () => {});
};
/** The dialog is portaled to the body, over the windows. */
const dialog = () =>
  document.querySelector<HTMLElement>('[role="dialog"][aria-label="Waiting for you"]');
/** How many more the card says wait; none when the item shown waits alone. */
const more = () =>
  [...(dialog()?.querySelectorAll("button") ?? [])]
    .map((button) => button.textContent ?? "")
    .find((words) => words.endsWith(" more")) ?? null;
/** The item itself, which holds the focus as the card opens. */
const item = () => dialog()?.querySelector<HTMLElement>(".waiting-detail") ?? null;
/** The rows of what waits, in Matter's menu. */
const needsYou = () => [
  ...document.querySelectorAll('fieldset[aria-label="Needs you"] [role="menuitem"]'),
];
const heading = () => dialog()?.querySelector("h2")?.textContent;
const who = () => dialog()?.querySelector(".mark-card-who")?.textContent;
/** The moment an item's answers wait after it shows unpicked. */
const armed = () => act(async () => vi.advanceTimersByTime(700));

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
  expect(more()).toBe("1 more");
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
  // nothing more waits: the focus is on the item, not on an answer.
  expect(heading()).toBe("Remove Notes?");
  expect(more()).toBeNull();
  expect(buttonIn(dialog(), "Decline")?.disabled).toBe(true);
  expect(document.activeElement).toBe(item());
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
  await typeInto(field, "production ");
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(true);
  await typeInto(field, "production");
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
  expect(buttonIn(card, "Put away")).not.toBeNull();
  expect(buttonIn(card, "Save")?.disabled).toBe(true);
  await typeInto(field, " ghp_typed ");
  await press(buttonIn(card, "Save"));
  // Exactly as typed, spaces and all.
  expect(answers).toEqual([{ id: "secret", decision: "confirmed", inputValue: " ghp_typed " }]);
});

test("in the hand a request the person started is the one sheet, and a drag cancels it as Escape does; an agent's stays the card", async () => {
  const { bridge, answers, push } = desktop();
  vi.stubGlobal("innerWidth", 360);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: coarse)",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  onTestFinished(() => void vi.unstubAllGlobals());
  await start(bridge);
  const card = () => document.querySelector(".hand-card-layer:not([data-leaving]) > .hand-card");
  await push([request("theirs", "Deploy the board?", 2)]);
  expect(card()).not.toBeNull();
  await push([
    request("theirs", "Deploy the board?", 2),
    request("mine", "Delete Alpha?", 0, { caller: { kind: "person" }, confirmLabel: "Delete" }),
  ]);
  const own = () => document.querySelector<HTMLElement>(".matter-modal-content");
  expect(card()).toBeNull();
  expect(own()?.querySelector(".hand-card-name")?.textContent).toBe("Delete Alpha?");
  expect(own()?.querySelector(".hand-card-says")?.textContent).toBe("Board");
  expect(buttonIn(own(), "Later")).toBeNull();
  const handle = own()?.querySelector(".matter-sheet-handle") as Element;
  for (const [type, y, at] of [
    ["touchstart", 0, 0],
    ["touchmove", 1, 16],
    ["touchmove", 60, 32],
    ["touchend", 60, 48],
  ] as const) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: at });
    const touches = type === "touchend" ? [] : [{ clientX: 9, clientY: y }];
    Object.defineProperty(event, "touches", { value: touches });
    Object.defineProperty(event, "changedTouches", { value: [{ clientX: 9, clientY: y }] });
    await act(async () => void handle.dispatchEvent(event));
  }
  expect(answers).toEqual([{ id: "mine", decision: "cancelled" }]);
  // Gone while its cancel is on the way, not back for a moment.
  expect(own()).toBeNull();
  await push([request("theirs", "Deploy the board?", 2)]);
  expect(card()).not.toBeNull();
});

test("a request the person started can't be put away and has no note, and Escape cancels it", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  await push([
    request("mine", "Generate read-only credentials for zones?", 0, { caller: { kind: "person" } }),
  ]);
  await armed();
  expect(buttonIn(dialog(), "Put away")).toBeNull();
  expect(buttonIn(dialog(), "Cancel")).not.toBeNull();
  expect(buttonIn(dialog(), "Add a note for the agent")).toBeNull();
  await pressKey("Escape", dialog());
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
  await pressKey("ArrowRight", item());
  expect(heading()).toBe("Remove Notes?");
  await armed();
  await pressKey("Enter", item());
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
  expect(more()).toBeNull();
  // Covered, the conversation can't be answered: the card holds it too.
  await act(async () => root.render(<Page covered />));
  expect(heading()).toBe("Add a schedule?");
  expect(more()).toBe("1 more");
  await act(async () => root.render(<Page covered={false} />));
  await armed();
  await press(buttonIn(inConversation()[0] ?? null, "Add"));
  expect(answers).toEqual([{ id: "schedule", decision: "confirmed" }]);
});

test("a quark agent's question its window draws waits there while the person can answer it there, and on the card otherwise", async () => {
  const { bridge } = desktop();
  const quarks = quarkAgents();
  const question = (id: string, message: string) => ({
    id,
    kind: "form" as const,
    askedAt: asked(1),
    message,
    fields: [{ key: "pick", kind: "text" as const, title: "Pick", required: false }],
  });
  const theme = question("theme", "Which theme?");
  const palette = question("palette", "Which palette?");
  const board = quarkOf(
    "board",
    { ...WITH_WINDOW, title: "Board", views: ONE_SCREEN_VIEWS },
    { run: 1, rendererUrl: "app://matter/quarks/board/ui.js" },
  );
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
        agentBridge={quarks.bridge}
        loadQuark={async () => ({
          default: oneScreen({ View: Conversation }),
        })}
      />,
    ),
  );
  await act(async () => {});
  await quarks.ask([theme, palette]);
  // The one the window draws waits there; the other, on the card.
  expect(document.querySelector('[aria-label="Waiting for your answer"]')).not.toBeNull();
  expect(dialog()?.textContent).toContain("Which palette?");
  expect(dialog()?.textContent).not.toContain("Which theme?");
  // Under the window's dialog it can't be answered there: the card has it too.
  const rename = buttonIn(container, "Rename");
  rename?.focus();
  await press(rename);
  expect(dialog()?.textContent).toContain("Which theme?");
  await typeInto(dialog()?.querySelector("input"), "Retro 82");
  // The dialog closes: it is answerable in its window again, with what the
  // person had typed on the card.
  await press(buttonIn(container, "Done"));
  expect(dialog()?.textContent).not.toContain("Which theme?");
  const panel = document.querySelector('[aria-label="Waiting for your answer"]');
  expect(panel?.querySelector("input")?.value).toBe("Retro 82");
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
  const details = buttonIn(dialog(), "Details");
  expect(details?.getAttribute("aria-expanded")).toBe("false");
  await press(details);
  expect(dialog()?.textContent).toContain("token••••••");
  const stays = [...(dialog()?.querySelectorAll("li") ?? [])].map((each) => each.textContent);
  expect(stays).toEqual(["Add a note", "Publish a noteasks first"]);
  // Two answers, no third: putting it away is no answer, as on every card.
  const buttons = [...(dialog()?.querySelectorAll(".confirm-answers button") ?? [])];
  expect(buttons.map((each) => each.textContent)).toEqual(["Keep off", "Turn on and do this"]);
  expect(buttonIn(dialog(), "Put away")).not.toBeNull();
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
  await press(buttonIn(dialog(), "Details"));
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
  expect(buttonIn(dialog(), "Details")?.getAttribute("aria-expanded")).toBe("false");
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
  for (const name of ["Enter", " "]) await pressKey(name, field);
  expect(answers).toEqual([]);
});

test("N more puts the card away and opens the bar, which lists each thing that waits in no conversation; a press on one brings its card back", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  await push([
    request("web", "Deploy?", 2, { rows: [{ label: "App", value: "web-app" }] }),
    request("site", "Deploy?", 1, { rows: [{ label: "App", value: "the site" }] }),
  ]);
  await press(buttonIn(dialog(), "1 more waiting"));
  expect(dialog()).toBeNull();
  // Two alike are told apart by the first thing each states.
  expect(needsYou().map((row) => row.getAttribute("title"))).toEqual([
    "Deploy? web-app",
    "Deploy? the site",
  ]);
  await press(needsYou()[1]);
  expect(dialog()?.textContent).toContain("the site");
  // Picked, it takes the focus and its answers take a press at once.
  expect(document.activeElement).toBe(item());
  expect(buttonIn(dialog(), "Decline")?.disabled).toBe(false);
  expect(answers).toEqual([]);
});

test("a lone request put away waits as a row under Needs you, which brings its card back", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  await push([request("deploy", "Deploy web-app?", 2)]);
  await press(buttonIn(dialog(), "Put away"));
  expect(dialog()).toBeNull();
  // With no window open, the menu is there under it.
  expect(needsYou()).toHaveLength(1);
  expect(buttonIn(container, "Answer what waits for you")).toBeNull();
  await press(needsYou()[0]);
  expect(heading()).toBe("Deploy web-app?");
});

test("what the person filled in for a question put away is there when it is back, and gone once it is answered", async () => {
  const { bridge } = desktop();
  const quarks = quarkAgents();
  await start(bridge, quarks.bridge);
  const question = {
    id: "theme",
    kind: "form" as const,
    askedAt: asked(1),
    message: "Which theme?",
    fields: [{ key: "pick", kind: "text" as const, title: "Pick", required: false }],
  };
  const field = () => dialog()?.querySelector<HTMLInputElement>("input") ?? null;
  await quarks.ask([question]);
  await typeInto(field(), "Retro 82");
  await press(buttonIn(dialog(), "Put away"));
  expect(dialog()).toBeNull();
  // Something else arrives, which brings the card back.
  await quarks.ask([question, { ...question, id: "palette", message: "Which palette?" }]);
  expect(heading()).toBe("Which theme?");
  expect(field()?.value).toBe("Retro 82");
  await armed();
  await press(buttonIn(dialog(), "Send"));
  // Its answer taken, the form shows it until the question goes; asked anew, it starts empty.
  expect(field()?.value).toBe("Retro 82");
  await quarks.ask([]);
  await quarks.ask([question]);
  expect(field()?.value).toBe("");
});

test("what an agent asks out of sight is answered on the card, and takes no key from where the person is", async () => {
  const { bridge } = desktop();
  const matterAgent = agent();
  await start(bridge, matterAgent.bridge);
  const field = document.createElement("button");
  document.body.append(field);
  onTestFinished(() => field.remove());
  field.focus();
  await matterAgent.approvals([
    {
      id: "a1",
      title: "Run a command",
      toolKind: "execute",
      input: "pnpm build --sign",
      askedAt: asked(1),
      options: [
        { id: "yes", name: "Allow once", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    } as ApprovalView,
  ]);
  expect(heading()).toBe("Run this command?");
  expect(who()).toBe("Matter's agent");
  expect(dialog()?.querySelector("pre")?.textContent).toBe("pnpm build --sign");
  expect(document.activeElement).toBe(field);
  await armed();
  expect(document.activeElement).toBe(field);
  expect(buttonIn(dialog(), "Open")).not.toBeNull();
  await press(buttonIn(dialog(), "Put away"));
  expect(dialog()).toBeNull();
});

test("one picked, put away, then followed by another leaves the person typing and the answers held", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  const deploy = request("deploy", "Deploy web-app?", 2);
  const remove = request("remove", "Remove Notes?", 1, { requester: MATTER_REQUESTER });
  await push([deploy, remove]);
  await press(buttonIn(dialog(), "1 more waiting"));
  await press(needsYou()[0]);
  await press(buttonIn(dialog(), "Put away"));
  const field = document.createElement("textarea");
  document.body.append(field);
  onTestFinished(() => field.remove());
  field.focus();
  await push([deploy, remove, request("publish", "Publish the notes?", 0)]);
  expect(heading()).toBe("Deploy web-app?");
  expect(document.activeElement).toBe(field);
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(true);
});

test("a quark's question has Open unless a window in sight shows the conversation that asks it", async () => {
  for (const [key, opens] of [
    ["another", true],
    ["builder", false],
  ] as const) {
    localStorage.clear();
    const { bridge } = desktop();
    const quarks = quarkAgents();
    const board = quarkOf(
      "board",
      { ...WITH_WINDOW, title: "Board", views: ONE_SCREEN_VIEWS },
      { run: 1, rendererUrl: "app://matter/quarks/board/ui.js" },
    );
    // Its window draws one conversation, as `AgentConversation` says it does.
    const View = () => {
      const drawn = useContext(WindowRouteContext)?.drawn;
      useEffect(() => drawn?.({ kind: "quark", installation: "board", key }), [drawn]);
      return <p>{key} thread</p>;
    };
    saveArea(started([quarkWindow("board")]));
    await act(async () =>
      root.render(
        <MatterApp
          key={key}
          bridge={{
            ...bridge,
            state: async () => ({
              quarks: [board],
              permissions: { installations: {}, seeWindows: true },
              hostStatus: "ready",
            }),
          }}
          agentBridge={quarks.bridge}
          loadQuark={async () => ({ default: oneScreen({ View }) })}
        />,
      ),
    );
    await act(async () => {});
    await quarks.ask([
      {
        id: "theme",
        kind: "form",
        askedAt: asked(1),
        message: "Which theme?",
        fields: [{ key: "pick", kind: "text", title: "Pick", required: false }],
      },
    ]);
    expect(container.textContent).toContain(`${key} thread`);
    expect(heading()).toBe("Which theme?");
    expect([key, buttonIn(dialog(), "Open") !== null]).toEqual([key, opens]);
  }
});

test("a card that arrives while Matter's bar is open takes neither its focus nor its Escape", async () => {
  const { bridge, push } = desktop();
  let pick: ((id: string | null) => void) | undefined;
  saveArea(started(["conversation"]));
  await start({
    ...bridge,
    onShowWaiting(next) {
      pick = next;
      return () => {};
    },
  });
  const bar = () => document.querySelector<HTMLElement>("[data-matter-bar]");
  await press(document.querySelector<HTMLElement>(".nucleus-mark"));
  const button = bar()?.querySelector<HTMLElement>(".nucleus-menu button") as HTMLElement;
  button.focus();
  await push([request("deploy", "Deploy web-app?", 1)]);
  expect(heading()).toBe("Deploy web-app?");
  expect(document.activeElement).toBe(button);
  // Nor when a clicked notification names it.
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(true);
  await act(async () => pick?.("deploy"));
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(false);
  expect(document.activeElement).toBe(button);
  await pressKey("Escape", button);
  expect(bar()).toBeNull();
  expect(dialog()).not.toBeNull();
  // The bar gone, Escape is the card's.
  await pressKey("Escape", document.body);
  expect(dialog()).toBeNull();
});

test("one picked, then left unanswered where it is asked, comes back as one that wasn't: the person's keys stay theirs", async () => {
  const { bridge } = desktop();
  const matterAgent = agent();
  let pick: ((id: string | null) => void) | undefined;
  await start(
    {
      ...bridge,
      onShowWaiting(next) {
        pick = next;
        return () => {};
      },
    },
    matterAgent.bridge,
  );
  await matterAgent.approvals([
    {
      id: "a1",
      title: "Run a command",
      toolKind: "execute",
      input: "pnpm build",
      askedAt: asked(1),
      options: [
        { id: "yes", name: "Allow once", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    } as ApprovalView,
  ]);
  await act(async () => pick?.(null));
  await act(async () => pick?.("a1"));
  await press(buttonIn(dialog(), "Open"));
  expect(dialog()).toBeNull();
  await act(async () => vi.advanceTimersByTime(3_000));
  const field = document.createElement("textarea");
  document.body.append(field);
  onTestFinished(() => field.remove());
  field.focus();
  const close = container.querySelector<HTMLElement>(
    '[data-window-id="conversation"] [aria-label^="Close"]',
  );
  expect(close).not.toBeNull();
  await act(async () => close?.click());
  expect(heading()).toBe("Run this command?");
  expect(document.activeElement).toBe(field);
  expect(buttonIn(dialog(), "Allow")?.disabled).toBe(true);
});

test("a clicked notification of a question its conversation shows picks nothing for later", async () => {
  // Alone, and with another request keeping the card there meanwhile.
  for (const others of [[], [request("deploy", "Deploy web-app?", 5)]]) {
    const { bridge, push } = desktop();
    const matterAgent = agent();
    let pick: ((id: string | null) => void) | undefined;
    await act(async () => root.render(null));
    localStorage.clear();
    forgetConversations();
    saveArea(started(["conversation"]));
    await start(
      {
        ...bridge,
        onShowWaiting(next) {
          pick = next;
          return () => {};
        },
      },
      matterAgent.bridge,
    );
    await matterAgent.approvals([
      {
        id: "a1",
        title: "Run a command",
        toolKind: "execute",
        input: "pnpm build",
        askedAt: asked(1),
        options: [
          { id: "yes", name: "Allow once", kind: "allow_once" },
          { id: "no", name: "Decline", kind: "reject_once" },
        ],
      } as ApprovalView,
    ]);
    await push(others);
    const before = heading();
    expect(before).toBe(others[0]?.title);
    await act(async () => pick?.("a1"));
    expect(heading()).toBe(before);
    // The person reads it there a while, then closes the window without answering.
    await act(async () => vi.advanceTimersByTime(3_000));
    const field = document.createElement("textarea");
    document.body.append(field);
    onTestFinished(() => field.remove());
    field.focus();
    const close = container.querySelector<HTMLElement>(
      '[data-window-id="conversation"] [aria-label^="Close"]',
    );
    expect(close).not.toBeNull();
    await act(async () => close?.click());
    expect(document.activeElement).toBe(field);
    // The one on the card stays; once it is gone, the other comes as any does.
    expect(heading()).toBe(before ?? "Run this command?");
    await push([]);
    expect(heading()).toBe("Run this command?");
    expect(document.activeElement).toBe(field);
    expect(buttonIn(dialog(), "Allow")?.disabled).toBe(true);
    field.remove();
  }
});

test("one picked that leaves the card while another waits comes back as one that wasn't", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  const deploy = request("deploy", "Deploy web-app?", 2);
  const remove = request("remove", "Remove Notes?", 1);
  await push([deploy, remove]);
  await press(buttonIn(dialog(), "1 more waiting"));
  await press(needsYou()[1]);
  expect(heading()).toBe("Remove Notes?");
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(false);
  await act(async () => vi.advanceTimersByTime(3_000));
  // Drawn in its conversation meanwhile, or the person's own confirmation first.
  await push([deploy]);
  expect(heading()).toBe("Deploy web-app?");
  const field = document.createElement("textarea");
  document.body.append(field);
  onTestFinished(() => field.remove());
  field.focus();
  await push([deploy, remove]);
  expect(heading()).toBe("Deploy web-app?");
  await push([remove]);
  expect(heading()).toBe("Remove Notes?");
  expect(buttonIn(dialog(), "Deploy")?.disabled).toBe(true);
  expect(document.activeElement).toBe(field);
});

test("the person answering on the card stays on it for the next question from out of sight", async () => {
  const { bridge } = desktop();
  const matterAgent = agent();
  await start(bridge, matterAgent.bridge);
  const ask = (id: string, minutes: number) =>
    ({
      id,
      title: "Run a command",
      toolKind: "execute",
      input: `pnpm ${id}`,
      askedAt: asked(minutes),
      options: [
        { id: "yes", name: "Allow once", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    }) as ApprovalView;
  await matterAgent.approvals([ask("build", 2), ask("test", 1)]);
  await armed();
  const allow = buttonIn(dialog(), "Allow");
  allow?.focus();
  await press(allow);
  // Waiting for its answer to be taken, the button can't hold the focus.
  expect(allow?.disabled).toBe(true);
  await act(async () => allow?.blur());
  expect(document.activeElement).toBe(document.body);
  await matterAgent.approvals([ask("test", 1), ask("lint", 0)]);
  expect(dialog()?.querySelector("pre")?.textContent).toBe("pnpm test");
  expect(document.activeElement).toBe(item());
  // Gone elsewhere while an answer is on its way, they stay there.
  await armed();
  const next = buttonIn(dialog(), "Allow");
  next?.focus();
  await press(next);
  await act(async () => next?.blur());
  const other = document.createElement("button");
  document.body.append(other);
  onTestFinished(() => other.remove());
  other.focus();
  await matterAgent.approvals([ask("lint", 0)]);
  expect(dialog()?.querySelector("pre")?.textContent).toBe("pnpm lint");
  expect(document.activeElement).toBe(other);
});

test("a question drawn twice at once has one secret, whichever form it was typed in last", async () => {
  const question = {
    id: "keys",
    kind: "form" as const,
    askedAt: asked(1),
    message: "Sign in where?",
    fields: [
      { key: "site", kind: "text" as const, title: "Site", required: false },
      {
        key: "token",
        kind: "text" as const,
        title: "Token",
        required: false,
        secret: true as const,
      },
    ],
  };
  const owner = { kind: "quark", installation: "board", key: "builder", record: "life-1" } as const;
  const Form = ({ id }: { id: string }) => (
    <div id={id}>
      <QuestionForm question={question} conversation={owner} reply={async () => true} />
    </div>
  );
  const values = (id: string) =>
    [...document.querySelectorAll<HTMLInputElement>(`#${id} input`)].map(({ value }) => value);
  const type = (id: string, at: number, words: string) =>
    typeInto(document.querySelectorAll<HTMLInputElement>(`#${id} input`)[at], words);
  await act(async () =>
    root.render(
      <>
        <Form id="panel" />
        <Form id="card" />
      </>,
    ),
  );
  await type("panel", 0, "old.example");
  await type("panel", 1, "old-password");
  expect(values("card")).toEqual(["old.example", "old-password"]);
  await type("card", 1, "");
  await type("card", 1, "new-password");
  expect(values("panel")).toEqual(values("card"));
  // The card gone, the panel still has it; both gone, no one has.
  await act(async () => root.render(<Form id="panel" />));
  expect(values("panel")[1]).toBe("new-password");
  await act(async () => root.render(null));
  await act(async () => root.render(<Form id="card" />));
  expect(values("card")).toEqual(["old.example", ""]);
});

test("in the hand a form on a page left behind keeps no secret, typed there or on the card; in another app it does", async () => {
  const question = {
    id: "keys",
    kind: "form" as const,
    askedAt: asked(1),
    message: "Sign in where?",
    fields: [
      { key: "site", kind: "text" as const, title: "Site", required: false },
      {
        key: "token",
        kind: "text" as const,
        title: "Token",
        required: false,
        secret: true as const,
      },
    ],
  };
  const owner = { kind: "quark", installation: "board", key: "builder", record: "life-1" } as const;
  const form = <QuestionForm question={question} conversation={owner} reply={async () => true} />;
  const { wrap, ...frame } = testFrame({ hand: true });
  const draw = (card: boolean) =>
    act(async () =>
      root.render(
        <>
          <div id="panel">{wrap(form)}</div>
          {card && <div id="card">{form}</div>}
        </>,
      ),
    );
  const inputs = (id: string) => document.querySelectorAll<HTMLInputElement>(`#${id} input`);
  const values = (id: string) => [...inputs(id)].map(({ value }) => value);
  const sees = (inSight: boolean) => act(async () => frame.setInSight(inSight));
  // Back at the list, it is typed on the card, which is then put away.
  await draw(false);
  await sees(false);
  await draw(true);
  await typeInto(inputs("card")[0], "example.com");
  await typeInto(inputs("card")[1], "hunter22");
  await draw(false);
  expect(values("panel")).toEqual(["example.com", ""]);
  await sees(true);
  expect(values("panel")).toEqual(["example.com", ""]);
  // Copied from another app, half of it typed: that is no leaving.
  await typeInto(inputs("panel")[1], "hunter22");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await sees(false);
  hidden.mockRestore();
  await sees(true);
  expect(values("panel")).toEqual(["example.com", "hunter22"]);
  // Typed there and left for the list, it goes too.
  await sees(false);
  await sees(true);
  expect(values("panel")).toEqual(["example.com", ""]);
});

test("in the hand a note typed on the card shows in the conversation's form too, which would send it", async () => {
  const sent: ConfirmationResolution[] = [];
  const form = (
    <ConfirmationForm
      request={request("note", "Deploy?", 1, { caller: { kind: "matter-agent" } })}
      answer={async (resolution) => {
        sent.push(resolution);
        return { ok: true };
      }}
      armed
      openLink={() => {}}
    />
  );
  const { wrap } = testFrame({ hand: true });
  const draw = (card: boolean) =>
    act(async () =>
      root.render(
        <>
          <div id="panel">{wrap(form)}</div>
          {card && <div id="card">{wrap(form)}</div>}
        </>,
      ),
    );
  const part = (id: string) => document.querySelector<HTMLElement>(`#${id}`);
  const note = (id: string) => part(id)?.querySelector("textarea");
  await draw(true);
  expect(note("panel")).toBeNull();
  await press(buttonIn(part("card"), "Add a note for the agent"));
  await typeInto(note("card"), "Only staging");
  await draw(false);
  expect(note("panel")?.value).toBe("Only staging");
  // It raises no keyboard there, and stays a field as its words are taken out.
  expect(document.activeElement).not.toBe(note("panel"));
  await typeInto(note("panel"), "");
  expect(note("panel")?.value).toBe("");
  await typeInto(note("panel"), "Only tests");
  await press(buttonIn(part("panel"), "Decline with note") ?? buttonIn(part("panel"), "Decline"));
  expect(sent).toMatchObject([{ decision: "cancelled", note: "Only tests" }]);
});

test("a secret typed for an agent's question goes with its card", async () => {
  const { bridge } = desktop();
  const quarks = quarkAgents();
  await start(bridge, quarks.bridge);
  const question = {
    id: "keys",
    kind: "form" as const,
    askedAt: asked(1),
    message: "Sign in where?",
    fields: [
      { key: "site", kind: "text" as const, title: "Site", required: false },
      {
        key: "token",
        kind: "text" as const,
        title: "Token",
        required: false,
        secret: true as const,
      },
    ],
  };
  const fields = () => [...(dialog()?.querySelectorAll("input") ?? [])];
  await quarks.ask([question]);
  await typeInto(fields()[0], "example.com");
  await typeInto(fields()[1], "hunter22");
  expect(fields().map(({ value }) => value)).toEqual(["example.com", "hunter22"]);
  await press(buttonIn(dialog(), "Put away"));
  await quarks.ask([question, { ...question, id: "other", message: "Which one?" }]);
  expect(heading()).toBe("Sign in where?");
  expect(fields().map(({ value }) => value)).toEqual(["example.com", ""]);
});
