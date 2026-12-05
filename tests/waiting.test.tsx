// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import { act, StrictMode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type {
  AgentBridge,
  AgentEvent,
  AgentRequest,
  QuarkAgentWaiting,
} from "../src/agent/bridge.ts";
import type { PersonAct } from "../src/agent/protocol.ts";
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
import type { ConversationAddress } from "../src/sdk/conversations.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { UnseenNotification } from "../src/sdk/notifications.ts";
import { ONBOARDED } from "../src/sdk/onboarding.ts";
import { secretCard } from "../src/server/agent-secrets.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { PendingPanel } from "../src/ui/conversation/RequestCards.tsx";
import { ModalBackdrop, ModalPanel } from "../src/ui/index.tsx";
import { agentBridge, desktopBridge, matterConversation } from "./bridge-fixture.ts";
import { ONE_SCREEN_VIEWS, oneScreen } from "./one-screen.ts";
import { quarkWindow } from "./window-fixture.ts";

/** The test quark's defineUi, for the parts its manifest names. */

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
  let shown: ((id: string | null) => void) | undefined;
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
    onShowWaiting(next) {
      shown = next;
      return () => {
        shown = undefined;
      };
    },
  });
  return {
    bridge,
    answers,
    push: (requests: ConfirmationRequest[]) =>
      act(async () => {
        for (const listener of listeners) listener(requests);
      }),
    /** Main brought the window forward from a notification. */
    notified: (id: string | null) => act(async () => shown?.(id)),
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

/** Matter's agent as the window hears it, and what the window asked of it. */
function agent() {
  const requests: AgentRequest[] = [];
  /** The person's acts, and the conversation each named. */
  const acts: { owner: ConversationAddress; act: PersonAct }[] = [];
  let listener: ((event: AgentEvent) => void) | undefined;
  const conversation = matterConversation();
  const bridge = agentBridge({
    conversation: conversation.group,
    request: async (next) => {
      requests.push(next);
      return { ok: true };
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
  window.matterAgent = bridge;
  return {
    bridge,
    requests,
    acts,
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
/** What a conversation out of sight asks: the chip beside the mark. */
const line = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-label]')].find((each) =>
    each.getAttribute("aria-label")?.includes(" asks: "),
  ) ?? null;
/** The line that says who asks and when. */
const who = () => dialog()?.querySelector(".waiting-who")?.textContent;
const arrow = (label: "Previous request" | "Next request") =>
  dialog()?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ?? null;
/** The item itself, which holds the focus as the card opens. */
const item = () => dialog()?.querySelector<HTMLElement>(".waiting-detail") ?? null;
const heading = () => dialog()?.querySelector("h2")?.textContent;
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

test("a request names the agent behind it, and one with none names only who asks", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  await push([
    request("deploy", "Deploy web-app to production?", 2, {
      caller: {
        kind: "quark-agent",
        quark: "Projects",
        name: "Release captain",
        conversation: {
          kind: "quark",
          installation: "projects",
          key: "rc",
          record: "1".repeat(32),
        },
      },
    }),
    request("export", "Export the board?", 1),
  ]);
  // Asked in a conversation out of sight: its line names the agent and its quark.
  expect(line()?.getAttribute("aria-label")).toContain("Release captain");
  expect(line()?.getAttribute("aria-label")).toContain("Projects");
  await press(
    line()?.querySelector<HTMLButtonElement>('button[aria-label="Next request"]') ?? null,
  );
  expect(who()).not.toContain("Release captain");
  expect(who()).toContain("Board");
});

test("an agent's request can wait, and a note for the agent goes with a decline", async () => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  await push([request("deploy", "Deploy web-app?", 1, { caller: { kind: "outside" } })]);
  await armed();
  expect(buttonIn(dialog(), "Later")).not.toBeNull();
  expect(dialog()?.querySelector("textarea")).toBeNull();
  await press(buttonIn(dialog(), "Add a note for the agent"));
  const field = dialog()?.querySelector("textarea") ?? null;
  expect(document.activeElement).toBe(field);
  await act(async () => {
    if (!field) return;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
      field,
      "Deploy to staging first",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(buttonIn(dialog(), "Decline with note"));
  expect(answers).toEqual([
    { id: "deploy", decision: "cancelled", note: "Deploy to staging first" },
  ]);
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

test("a request draws the change it confirms, line by line", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  await push([
    request("save", "Save the note?", 1, {
      diffs: [{ path: "notes/today.md", before: "milk\neggs", after: "milk\nbread" }],
    }),
  ]);
  await armed();
  const shown = dialog()?.textContent ?? "";
  for (const line of ["notes/today.md", " milk", "-eggs", "+bread"]) expect(shown).toContain(line);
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

test("the window stays usable while the card waits", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  await push([request("deploy", "Deploy web-app?", 1)]);
  const mark = container.querySelector<HTMLElement>('button[aria-haspopup="menu"]');
  if (mark?.getAttribute("aria-expanded") !== "true") await press(mark);
  expect(container.querySelector('[role="menu"][aria-label="Matter"]')).not.toBeNull();
  expect(heading()).toBe("Deploy web-app?");
});

/** Board's window, whose Connect opens a dialog that waits on its backend: it can't be closed. */
const startConnecting = async (bridge: DesktopBridge) => {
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
  const Connecting = () => {
    const [connecting, setConnecting] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setConnecting(true)}>
          Connect
        </button>
        {connecting && (
          <ModalBackdrop onClose={() => {}} dismissible={false}>
            <ModalPanel width="narrow" aria-label="Connecting…">
              <p>Board signs in.</p>
              <button type="button">Show progress</button>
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
        loadQuark={async () => ({
          default: oneScreen({ View: Connecting }),
        })}
      />,
    ),
  );
  await act(async () => {});
  return {
    connect: async () => {
      // Clicking a button in Matter's window focuses it first, which jsdom's click doesn't:
      // a quark's dialog takes the focus only from its own window.
      const button = buttonIn(container, "Connect");
      button?.focus();
      await press(button);
      expect(modal()?.textContent).toContain("Board signs in.");
    },
  };
};
const modal = () => document.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
/** Tab, or Shift+Tab, where the focus is. */
const tab = (backwards = false) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: backwards, bubbles: true }),
    );
  });

test("a quark's dialog leaves the card usable: it stays live, and Tab goes between the two", async () => {
  const { bridge, answers, push } = desktop();
  const { connect } = await startConnecting(bridge);
  await push([
    request("assume", "Assume a role?", 1, {
      input: { label: "MFA code", pattern: "^\\d{6}$" },
      confirmLabel: "Assume",
    }),
  ]);
  await connect();
  // The card was there before the dialog: it stays live.
  expect(dialog()?.closest("[inert]")).toBeNull();
  const progress = buttonIn(modal(), "Show progress");
  expect(document.activeElement).toBe(progress);
  // Past the dialog's last stop, Tab goes on to the card, and the focus stays there.
  await tab();
  const field = dialog()?.querySelector("input") ?? null;
  if (!field) throw new Error("No code field");
  expect(document.activeElement).toBe(field);
  // Back before the card's first stop is the dialog again, and on round to the card.
  await tab(true);
  expect(document.activeElement).toBe(progress);
  await tab(true);
  expect(dialog()?.contains(document.activeElement)).toBe(true);
  await tab();
  expect(document.activeElement).toBe(progress);
  await tab();
  expect(document.activeElement).toBe(field);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "123456",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await armed();
  await press(buttonIn(dialog(), "Assume"));
  expect(answers).toEqual([{ id: "assume", decision: "confirmed", inputValue: "123456" }]);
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

test("a quark's dialog opening while the person answers the card leaves them in the card", async () => {
  const { bridge, push } = desktop();
  await startConnecting(bridge);
  await push([
    request("assume", "Assume a role?", 1, {
      input: { label: "MFA code", pattern: "^\\d{6}$" },
      confirmLabel: "Assume",
    }),
  ]);
  const field = dialog()?.querySelector("input") ?? null;
  if (!field) throw new Error("No code field");
  await act(async () => field.focus());
  // The quark opens its dialog on its own, the person still typing in the card.
  await press(buttonIn(container, "Connect"));
  expect(modal()?.textContent).toContain("Board signs in.");
  expect(document.activeElement).toBe(field);
});

test("a quark's dialog leaves a notification's card usable too", async () => {
  const { bridge } = desktop();
  const unseen: UnseenNotification = {
    id: "n1",
    quark: { id: "board", title: "Board", installation: "board" },
    notification: { title: "Deploy finished" },
    at: 1,
  };
  const seen: string[] = [];
  let show: (unseen: UnseenNotification) => void = () => {};
  bridge.notifications = {
    ...bridge.notifications,
    snapshot: async () => ({ unseen: [unseen], allowed: { board: true } }),
    seen: async (id) => void seen.push(id),
    onShow: (listener) => {
      show = listener;
      return () => {};
    },
  };
  const { connect } = await startConnecting(bridge);
  await act(async () => show(unseen));
  const card = () => document.querySelector<HTMLElement>('[role="status"][aria-label^="Board:"]');
  await connect();
  expect(card()?.closest("[inert]")).toBeNull();
  await tab();
  expect(document.activeElement).toBe(buttonIn(card(), "Open"));
  const dismiss = buttonIn(card(), "Dismiss");
  await act(async () => dismiss?.focus());
  await press(dismiss);
  expect(seen).toEqual(["n1"]);
});

test("Later puts it away until something new arrives, and the nucleus's menu brings it back", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  const first = request("first", "Deploy web-app?", 2);
  await push([first]);
  await press(buttonIn(dialog(), "Later"));
  expect(dialog()).toBeNull();
  // The same request again is no reason to open.
  await push([first]);
  expect(dialog()).toBeNull();

  const mark = container.querySelector<HTMLElement>('button[aria-haspopup="menu"]');
  if (mark?.getAttribute("aria-expanded") !== "true") await press(mark);
  await press(buttonIn(container.querySelector('[role="menu"]'), "Answer"));
  expect(heading()).toBe("Deploy web-app?");
  await key(dialog(), "Escape");
  expect(dialog()).toBeNull();

  await push([first, request("second", "Assume admin in integration?", 0)]);
  expect(heading()).toBe("Deploy web-app?");
  expect(position()).toBe("1 of 2");
  // Shown again for everything waiting: the new one going leaves it open.
  await push([first]);
  expect(heading()).toBe("Deploy web-app?");
});

test("put away or answered while a quark's page had the focus, the card leaves Matter's page whole", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  // A page's webview, which throws on focus while it isn't attached, as Electron's does.
  const page = document.createElement("webview");
  page.tabIndex = 0;
  container.append(page);
  page.focus();
  page.focus = () => {
    throw new TypeError("Cannot read properties of null (reading 'focus')");
  };
  await push([request("first", "Deploy web-app?", 2)]);
  await press(buttonIn(dialog(), "Later"));
  expect(dialog()).toBeNull();
  expect(container.querySelector('button[aria-haspopup="menu"]')).not.toBeNull();
  // Answered last, the same.
  HTMLElement.prototype.focus.call(page);
  await push([request("second", "Deploy web-app again?", 1)]);
  await armed();
  await press(buttonIn(dialog(), "Deploy"));
  await push([]);
  expect(dialog()).toBeNull();
  expect(container.querySelector('button[aria-haspopup="menu"]')).not.toBeNull();
  page.remove();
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

test.each([
  ["Matter's own question", undefined],
  ["Another quark's request, on its own", { kind: "quark", quark: "Projects" } as const],
])("%s takes no note, and Later or Escape puts it away", async (_, caller) => {
  const { bridge, answers, push } = desktop();
  await start(bridge);
  const question = request("notify", "Let Board notify you?", 0, caller ? { caller } : {});
  await push([question]);
  await armed();
  expect(buttonIn(dialog(), "Add a note for the agent")).toBeNull();
  expect(buttonIn(dialog(), "Decline")).not.toBeNull();
  await key(dialog(), "Escape");
  expect(dialog()).toBeNull();
  await push([question, request("deploy", "Deploy web-app?", 0)]);
  await press(buttonIn(dialog(), "Later"));
  expect(dialog()).toBeNull();
  expect(answers).toEqual([]);
});

test("a clicked notification brings the queue back, on the request it named", async () => {
  const { bridge, push, notified } = desktop();
  await start(bridge);
  await push([
    request("first", "Deploy web-app?", 2),
    request("second", "Assume admin in integration?", 0),
  ]);
  await press(buttonIn(dialog(), "Later"));
  expect(dialog()).toBeNull();
  await notified("second");
  expect(heading()).toBe("Assume admin in integration?");
  // One notification for several opens on the oldest.
  await press(buttonIn(dialog(), "Later"));
  await notified(null);
  expect(heading()).toBe("Deploy web-app?");
});

test("Left and Right on the item step between requests, stopping at the ends, and Enter moves into its field", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  await push([
    request("one", "Deploy web-app?", 3),
    request("two", "Assume a role?", 1, {
      input: { label: "MFA code", pattern: "^\\d{6}$" },
      confirmLabel: "Assume",
    }),
  ]);
  expect(document.activeElement).toBe(item());
  await key(item(), "ArrowLeft");
  expect(heading()).toBe("Deploy web-app?");
  await key(item(), "ArrowRight");
  expect(heading()).toBe("Assume a role?");
  expect(position()).toBe("2 of 2");
  await key(item(), "ArrowRight");
  expect(heading()).toBe("Assume a role?");
  await key(item(), "Enter");
  const field = document.activeElement as HTMLInputElement | null;
  expect(field?.type).toBe("text");
  expect(field?.labels?.[0]?.textContent).toBe("MFA code");
  // In the field, its keys are its own: Left moves its caret, not the card.
  await key(field, "ArrowLeft");
  expect(heading()).toBe("Assume a role?");
  // The code it needs isn't there yet: the request can't be approved.
  expect(buttonIn(dialog(), "Assume")?.disabled).toBe(true);
  await key(item(), "ArrowLeft");
  expect(heading()).toBe("Deploy web-app?");
});

test("five waiting step both ways with the arrows, stop at the ends, and answering the middle one shows the oldest", async () => {
  const { bridge, push, answers } = desktop();
  await start(bridge);
  const five = [5, 4, 3, 2, 1].map((age, at) => request(`r${at + 1}`, `Request ${at + 1}?`, age));
  await push(five);
  expect(position()).toBe("1 of 5");
  expect(arrow("Previous request")?.getAttribute("aria-disabled")).toBe("true");
  await press(arrow("Previous request"));
  expect(heading()).toBe("Request 1?");
  for (const at of [2, 3, 4, 5]) {
    await press(arrow("Next request"));
    expect(position()).toBe(`${at} of 5`);
  }
  expect(arrow("Next request")?.getAttribute("aria-disabled")).toBe("true");
  await press(arrow("Next request"));
  expect(heading()).toBe("Request 5?");
  // The arrow keeps the focus, and its keys step too.
  arrow("Next request")?.focus();
  await key(arrow("Next request"), "ArrowLeft");
  await key(arrow("Next request"), "ArrowLeft");
  expect(heading()).toBe("Request 3?");
  expect(document.activeElement).toBe(arrow("Next request"));
  // Picked by the person, its answers take a click at once.
  await press(buttonIn(dialog(), "Deploy"));
  expect(answers).toEqual([{ id: "r3", decision: "confirmed" }]);
  await push(five.filter((each) => each.id !== "r3"));
  expect(heading()).toBe("Request 1?");
  expect(position()).toBe("1 of 4");
});

test("a request arriving while one is open leaves it where it is, and the count says there is one more", async () => {
  const { bridge, push } = desktop();
  await start(bridge);
  const first = request("first", "Deploy web-app?", 3);
  const second = request("second", "Export the board?", 2);
  await push([first, second]);
  await press(arrow("Next request"));
  expect(heading()).toBe("Export the board?");
  await push([first, second, request("third", "Assume a role?", 0)]);
  expect(heading()).toBe("Export the board?");
  expect(position()).toBe("2 of 3");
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

test("a command waiting outside its conversation names the command itself", async () => {
  const { bridge } = desktop();
  const matterAgent = agent();
  await start(bridge, matterAgent.bridge);
  await matterAgent.approvals([
    {
      id: "command",
      askedAt: asked(1),
      title: "Run a command",
      toolKind: "execute",
      input: "date --utc",
      options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
    },
  ]);
  expect(line()?.getAttribute("aria-label")).toBe("Matter's agent asks: date --utc");
});

test("Matter's agent's approval, its conversation out of sight, is a line that goes there, where it is answered through the agent", async () => {
  const { bridge, push, answers } = desktop();
  const matterAgent = agent();
  await start(bridge, matterAgent.bridge);
  await push([request("deploy", "Deploy web-app?", 1)]);
  await matterAgent.approvals([
    {
      id: "edit",
      askedAt: asked(5),
      title: "Edit note.txt",
      toolKind: "edit",
      diffs: [{ path: "note.txt", before: "helo", after: "hello" }],
      options: [
        { id: "yes", name: "Allow", kind: "allow_once" },
        { id: "no", name: "Reject", kind: "reject_once" },
      ],
    },
  ]);
  // Its conversation out of sight, it is a line that goes there, with no answers of its own.
  expect(line()?.getAttribute("aria-label")).toBe("Matter's agent asks: note.txt");
  expect(buttonIn(line(), "Allow")).toBeNull();
  await press(line()?.querySelector<HTMLButtonElement>('button[aria-label="Open"]') ?? null);
  await act(async () => {});
  // There its panel answers it, and the card keeps the rest.
  const panel = [...container.querySelectorAll('[aria-label="Waiting for your answer"]')].find(
    (each) => each.textContent?.includes("note.txt"),
  );
  expect(panel).toBeDefined();
  expect(heading()).toBe("Deploy web-app?");
  await armed();
  await press(buttonIn(panel ?? null, "Allow"));
  expect(matterAgent.acts).toContainEqual({
    owner: { kind: "matter" },
    act: { op: "answer", approval: "edit", option: "yes" },
  });
  expect(answers).toEqual([]);
});

test("a full command card names its action once, and its command wraps and scrolls", async () => {
  const style = document.createElement("style");
  style.textContent = await readFile("src/renderer/styles/conversation.css", "utf8");
  document.head.append(style);
  try {
    // The conversation shows but a dialog covers it: the card holds the approval in full.
    saveArea(started(["conversation"]));
    const { bridge } = desktop();
    const matterAgent = agent();
    await act(async () =>
      root.render(
        <>
          <MatterApp bridge={bridge} agentBridge={matterAgent.bridge} />
          <ModalBackdrop onClose={() => {}}>
            <ModalPanel width="narrow" aria-label="Add marketplace">
              <p>Adding</p>
            </ModalPanel>
          </ModalBackdrop>
        </>,
      ),
    );
    await act(async () => {});
    const input = "command argument ".repeat(200);
    await matterAgent.approvals([
      { id: "run", askedAt: asked(1), title: input, toolKind: "execute", input, options: [] },
    ]);
    // It reads as the conversation's own card for it: its action, then the command.
    expect(dialog()?.querySelector(".conversation-pending-title")?.textContent).toBe(
      "Run a command",
    );
    const command = input.trim();
    expect(dialog()?.textContent?.split(command)).toHaveLength(2);
    const raw = [...(dialog()?.querySelectorAll<HTMLElement>("*") ?? [])].find(
      (element) => element.children.length === 0 && element.textContent === command,
    );
    if (!raw) throw new Error("No approval input");
    const computed = getComputedStyle(raw);
    expect(computed.whiteSpace).toBe("pre-wrap");
    expect(computed.maxHeight).toBe("90px");
    expect(computed.overflow).toBe("auto");
  } finally {
    style.remove();
  }
});

test("an approval in the full card reads as the box's card: what it does over its exact thing, its arguments only under Details", async () => {
  // The conversation shows but a dialog covers it: the card holds the approval in full.
  saveArea(started(["conversation"]));
  const { bridge } = desktop();
  const matterAgent = agent();
  await act(async () =>
    root.render(
      <>
        <MatterApp bridge={bridge} agentBridge={matterAgent.bridge} />
        <ModalBackdrop onClose={() => {}}>
          <ModalPanel width="narrow" aria-label="Add marketplace">
            <p>Adding</p>
          </ModalPanel>
        </ModalBackdrop>
      </>,
    ),
  );
  await act(async () => {});
  const input = JSON.stringify({ path: "/tmp/look8-work/note.txt", content: "note" });
  await matterAgent.approvals([
    {
      id: "write",
      askedAt: asked(1),
      title: "write",
      toolKind: "edit",
      input,
      diffs: [{ path: "/tmp/look8-work/note.txt", before: null, after: "note" }],
      options: [
        { id: "yes", name: "Allow", kind: "allow_once" },
        { id: "no", name: "Decline", kind: "reject_once" },
      ],
    },
  ]);
  const card = dialog();
  expect(card?.textContent).toContain("Edit a file");
  expect(card?.textContent).toContain("note.txt");
  expect(card?.textContent).not.toContain('"content"');
  expect(buttonIn(card ?? null, "Later")).not.toBeNull();
  await press(
    [...(card?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent?.trim() === "Details",
    ) ?? null,
  );
  expect(card?.textContent).toContain("note");
});

test("a quark's agent's approval, no window of its quark in sight, is a line naming its quark and conversation once", async () => {
  const { bridge, answers } = desktop();
  const acts: unknown[] = [];
  let listener: ((waiting: QuarkAgentWaiting[]) => void) | undefined;
  const matterAgent = agent();
  const withQuarks: AgentBridge = {
    ...matterAgent.bridge,
    quarkAgents: {
      snapshot: async () => [],
      subscribe(next) {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    },
    act: async (owner, done) => {
      acts.push({ owner, done });
      return { ok: true };
    },
  };
  await start(bridge, withQuarks);
  await act(async () =>
    listener?.([
      {
        owner: { kind: "quark", installation: "inst-a", key: "c1-builder", record: "life-1" },
        quark: { id: "projects", title: "Projects" },
        name: "Builder",
        place: "My quarks / Reading list",
        approvals: [
          {
            id: "install",
            askedAt: asked(2),
            title: "Install Reading list",
            options: [
              { id: "yes", name: "Allow", kind: "allow_once" },
              { id: "no", name: "Reject", kind: "reject_once" },
            ],
          },
        ],
        questions: [],
      },
    ]),
  );
  // No window of Projects shows: one line, its quark once and its conversation, and no answers.
  expect(line()?.getAttribute("aria-label")).toBe("Projects asks: Install Reading list");
  expect(line()?.textContent).toContain("· My quarks / Reading list");
  expect(line()?.textContent).toContain("Install Reading list");
  expect(line()?.textContent).not.toContain("Builder");
  expect(buttonIn(line(), "Allow")).toBeNull();
  expect(acts).toEqual([]);
  expect(answers).toEqual([]);
});

test("while the conversation shows, the agent's cards wait there and the dialog keeps the rest", async () => {
  saveArea(started(["conversation"]));
  const { bridge, push } = desktop();
  const matterAgent = agent();
  await start(bridge, matterAgent.bridge);
  await push([request("deploy", "Deploy web-app?", 1)]);
  await matterAgent.approvals([
    {
      id: "edit",
      askedAt: asked(5),
      title: "Edit note.txt",
      toolKind: "edit",
      options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
    },
  ]);
  // The quark's request alone, shown as it is; the agent's waits on its card.
  expect(heading()).toBe("Deploy web-app?");
  expect(dialog()?.textContent).not.toContain("Edit note.txt");
  expect(document.querySelector('[aria-label="Waiting for your answer"]')).not.toBeNull();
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

test("a quark agent's question its window draws but hides stays on the card", async () => {
  // The card is drawn, but hidden: in a collapsed panel, or a tab behind another.
  class Sizes {
    constructor(private resized: () => void) {}
    observe() {
      this.resized();
    }
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", Sizes);
  HTMLElement.prototype.checkVisibility = () => false;
  onTestFinished(() => {
    vi.unstubAllGlobals();
    delete (HTMLElement.prototype as Partial<HTMLElement>).checkVisibility;
  });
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
  expect(document.querySelector('[aria-label="Waiting for your answer"]')).not.toBeNull();
  expect(dialog()?.textContent).toContain("Which theme?");
});

test("while a dialog covers all of Matter, the conversation's cards wait on the card too", async () => {
  saveArea(started(["conversation"]));
  const { bridge } = desktop();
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
  await matterAgent.approvals([
    {
      id: "edit",
      askedAt: asked(5),
      title: "Edit note.txt",
      toolKind: "edit",
      options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
    },
  ]);
  expect(dialog()).toBeNull();
  await act(async () => root.render(<Page covered />));
  expect(dialog()?.textContent).toContain("Edit note.txt");
});

test("what agents ask waits until the first open ends, then shows", async () => {
  saveArea(started(["conversation"]));
  const { bridge } = desktop();
  bridge.onboarding = { ...bridge.onboarding, snapshot: { ...ONBOARDED, step: "agent" } };
  const matterAgent = agent();
  await start(bridge, matterAgent.bridge);
  await matterAgent.approvals([
    {
      id: "edit",
      askedAt: asked(5),
      title: "Edit note.txt",
      toolKind: "edit",
      options: [{ id: "yes", name: "Allow", kind: "allow_once" }],
    },
  ]);
  const onScreen = () =>
    [...container.querySelectorAll("*")].some(
      (each) =>
        each.children.length === 0 &&
        each.textContent?.includes("Edit note.txt") &&
        !each.closest("[hidden]"),
    );
  expect(dialog()).toBeNull();
  expect(onScreen()).toBe(false);
  // The agent card's Later ends it, and Matter's conversation, under it till now, asks it.
  await press(buttonIn(container, "Later"));
  expect(onScreen()).toBe(true);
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
            { name: "path", value: path, path: true, title: "Save to" },
            { name: "document", value: "Launch", title: "Document" },
            { name: "version", value: "7f7a7300" },
          ],
        },
      },
    },
  ]);
  await armed();
  const said = [...(dialog()?.querySelectorAll("*") ?? [])].map((each) => each.textContent);
  // The call's one line by keys, the path left out of it, and the path whole,
  // by its key with the quark's title beside it.
  expect(said).toContain("Export a document · document: Launch · version: 7f7a7300");
  expect(said).toContain(`path (Save to): ${path}`);
  // Under Details too, each value by its key, a title beside it.
  await press(buttonIn(dialog(), "Details "));
  const named = [...(dialog()?.querySelectorAll("dt") ?? [])].map((each) => each.textContent);
  expect(named).toEqual(["path (Save to)", "document (Document)", "version"]);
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
