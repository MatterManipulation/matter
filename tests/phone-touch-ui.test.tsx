// @vitest-environment jsdom
// A phone's hand: touch that answers, and sharing out, through the one owner
// (`handOf`) the shared parts call, on the scripted phone (`phone-fixture.ts`).
import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, type ReactNode, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Connection, connections } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { heardWaitingAtom } from "../src/renderer/shell/facts.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { handOf, TOUCH_GAP_MS, useAskTouch } from "../src/renderer/touch.ts";
import type { AgentAttachment } from "../src/sdk/attachments.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import { ActionMenu, useActionMenu } from "../src/ui/action-menu.tsx";
import { ApprovalOptions } from "../src/ui/conversation/ApprovalOptions.tsx";
import { SentAttachments } from "../src/ui/conversation/attachments.tsx";
import { ConfirmationForm } from "../src/ui/conversation/ConfirmationForm.tsx";
import { CopyButton } from "../src/ui/conversation/CopyButton.tsx";
import { type ConversationHost, ConversationHostContext } from "../src/ui/conversation/host.ts";
import { AnswerMenu } from "../src/ui/conversation/turn-actions.tsx";
import { type Hand, HandContext } from "../src/ui/hand.ts";
import { MenuField } from "../src/ui/menu.tsx";
import { agentBridge, desktopBridge } from "./bridge-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";
import { computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  layoutStubs();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async () => {} },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

/** A phone and its hand, under a finger unless `coarse` says otherwise. */
function phoneHand(coarse = true, now: () => number = () => performance.now()) {
  const phone = scriptedPhone();
  const hand = handOf(phoneDevice(phone.bridge, pageStorage()), coarse, now);
  return { phone, hand };
}

const draw = (hand: Hand, part: ReactNode) =>
  act(async () => root.render(<HandContext value={hand}>{part}</HandContext>));
const named = (name: string) => {
  const found = [
    ...document.querySelectorAll<HTMLElement>("button, [role=menuitem], [role=option]"),
  ].find((each) => each.getAttribute("aria-label") === name || each.textContent?.trim() === name);
  if (!found) throw new Error(`No ${name}: ${document.body.textContent}`);
  return found;
};
/** A press of a mouse (or nothing at all, as a script's click is). */
const press = (name: string) => act(async () => named(name).click());
/** A press of a finger on a touch screen, as a phone's web view gives it. */
const tap = (name: string) =>
  act(async () => {
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    Object.defineProperty(click, "pointerType", { value: "touch" });
    named(name).dispatchEvent(click);
  });

test("a touch answers only under a finger, never twice within a tenth of a second", () => {
  let at = 0;
  const { phone, hand } = phoneHand(true, () => at);
  hand.touched("tap");
  at = TOUCH_GAP_MS - 1;
  hand.touched("done");
  at = TOUCH_GAP_MS;
  hand.touched("ask");
  expect(phone.asked.touches).toEqual(["tap", "ask"]);
  const fine = phoneHand(false);
  fine.hand.touched("tap");
  expect(fine.phone.asked.touches).toEqual([]);
});

test("a copy taps once it is copied", async () => {
  const { phone, hand } = phoneHand();
  await draw(hand, <CopyButton text="the answer" label="Copy the answer" />);
  await tap("Copy the answer");
  expect(phone.asked.touches).toEqual(["tap"]);
});

test("a finger's pick in a menu or of a menu's option taps; with a fine pointer neither does", async () => {
  for (const coarse of [true, false]) {
    // Each press a moment after the last, as a person's are.
    let at = 0;
    const { phone, hand } = phoneHand(coarse, () => (at += TOUCH_GAP_MS));
    function Menu() {
      const menu = useActionMenu();
      return (
        <>
          <button type="button" {...menu.button}>
            Open
          </button>
          <ActionMenu
            menu={menu}
            label="Actions"
            groups={[[{ label: "Pin", onSelect: () => {} }]]}
          />
        </>
      );
    }
    await draw(
      hand,
      <>
        <Menu />
        <MenuField
          label="Theme"
          value="dark"
          options={[
            { value: "dark", label: "Dark" },
            { value: "light", label: "Light" },
          ]}
          onChange={() => {}}
        />
      </>,
    );
    await press("Open");
    await tap("Pin");
    await press("Dark");
    await tap("Light");
    expect(phone.asked.touches).toEqual(coarse ? ["tap", "tap"] : []);
  }
});

/** A computer the phone holds whose Matter's requests the test brings, one by one. */
function reachedWithRequests(name: string, n: number, waiting: ConfirmationRequest[] = []) {
  const reached = computerNamed(name, n);
  const listeners = new Set<(requests: ConfirmationRequest[]) => void>();
  let now = waiting;
  const matter = desktopBridge({
    computer: { id: reached.id, name, icon: "desktop" },
    confirmations: {
      snapshot: async () => now,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      resolve: async () => ({ ok: true }),
    },
  });
  const connection: Connection = {
    computer: matter.computer,
    matter,
    agent: agentBridge(),
    base: `/computers/${reached.id}`,
    state: { kind: "live" },
  };
  return {
    connection,
    ask: (request: ConfirmationRequest) =>
      act(async () => {
        now = [...now, request];
        for (const listener of listeners) listener(now);
      }),
  };
}
const asking = (id: string): ConfirmationRequest =>
  ({ id, title: `Ask ${id}`, summary: "", rows: [], requester: { kind: "matter" } }) as never;

test("a card that waits arriving from a reached computer touches ask once; what a computer shows as it is first heard, or heard again, touches nothing", async () => {
  let at = 0;
  const { phone, hand } = phoneHand(true, () => (at += TOUCH_GAP_MS));
  const studio = reachedWithRequests("studio", 1, [asking("waited")]);
  let registry: AtomRegistry.AtomRegistry | undefined;
  function Asks() {
    registry = useContext(RegistryContext);
    useAskTouch(useAtomValue(heardWaitingAtom), hand);
    return null;
  }
  await act(async () =>
    root.render(
      <ShellAtoms
        device={phoneDevice(phone.bridge, pageStorage())}
        held={connections(null, [studio.connection])}
      >
        <Asks />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  // What waited before the page heard Studio has arrived already.
  expect(phone.asked.touches).toEqual([]);
  await studio.ask(asking("new"));
  expect(phone.asked.touches).toEqual(["ask"]);
  // Studio away, then back with more waiting: taken in as it comes back.
  await act(async () => registry?.set(connectionsAtom, connections(null, [])));
  const back = reachedWithRequests("studio", 1, [
    asking("waited"),
    asking("new"),
    asking("meanwhile"),
  ]);
  await act(async () => registry?.set(connectionsAtom, connections(null, [back.connection])));
  await act(async () => {});
  expect(phone.asked.touches).toEqual(["ask"]);
  // Hidden, one arriving touches nothing.
  const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await back.ask(asking("unseen"));
  hidden.mockRestore();
  expect(phone.asked.touches).toEqual(["ask"]);
});

test("a mouse's press, or a key's, makes no touch call at all", async () => {
  const touched: string[] = [];
  const hand: Hand = { touched: (touch) => void touched.push(touch), sharing: { kind: "none" } };
  function Menu() {
    const menu = useActionMenu();
    return (
      <>
        <button type="button" {...menu.button}>
          Open
        </button>
        <ActionMenu menu={menu} label="Actions" groups={[[{ label: "Pin", onSelect: () => {} }]]} />
      </>
    );
  }
  await draw(
    hand,
    <>
      <CopyButton text="the answer" label="Copy the answer" />
      <Menu />
    </>,
  );
  await press("Copy the answer");
  await press("Open");
  await press("Pin");
  expect(touched).toEqual([]);
});

const sent: AgentAttachment = { id: "a1", name: "plan.pdf" };
const host = (base: string) =>
  ({
    connection: { agent: undefined, base, confirmations: undefined },
  }) as unknown as ConversationHost;

test("Share gives the share sheet an answer's words, and a kept file by its address under the page's origin with its name", async () => {
  const { phone, hand } = phoneHand();
  await draw(
    hand,
    <ConversationHostContext.Provider value={host("/computers/studio-id")}>
      <AnswerMenu end={undefined} label="the answer" text="The answer's words" />
      <SentAttachments attachments={[sent]} />
    </ConversationHostContext.Provider>,
  );
  await press("More for the answer");
  await tap("Share");
  await press("Share plan.pdf");
  expect(phone.asked.shared).toEqual([
    { kind: "text", text: "The answer's words" },
    {
      kind: "file",
      address: `${location.origin}/computers/studio-id/attachments/a1/plan.pdf`,
      name: "plan.pdf",
    },
  ]);
});

test("where the device shares by nothing, no Share is offered", async () => {
  const computers = handOf({ haptic: () => {}, sharing: { kind: "none" } }, true);
  await draw(
    computers,
    <ConversationHostContext.Provider value={host("")}>
      <AnswerMenu end={undefined} label="the answer" text="Words" />
      <SentAttachments attachments={[sent]} />
    </ConversationHostContext.Provider>,
  );
  expect(container.querySelector('[aria-label="More for the answer"]')).toBeNull();
  expect(container.querySelector('[aria-label="Share plan.pdf"]')).toBeNull();
});

test("a share the phone refuses says its own words", async () => {
  const phone = scriptedPhone();
  phone.bridge.share = () => Promise.reject({ code: "PHONE_SHARE_FAILED" });
  const hand = handOf(phoneDevice(phone.bridge, pageStorage()), true);
  await draw(
    hand,
    <ConversationHostContext.Provider value={host("")}>
      <AnswerMenu end={undefined} label="the answer" text="Words" />
      <SentAttachments attachments={[sent]} />
    </ConversationHostContext.Provider>,
  );
  await press("More for the answer");
  await press("Share");
  await press("Share plan.pdf");
  const alerts = [...container.querySelectorAll('[role="alert"]')].map((each) => each.textContent);
  expect(alerts).toEqual([
    "Matter's app on this phone couldn't do that. Close Matter and open it again.",
    "Matter's app on this phone couldn't do that.",
  ]);
});

test("a finger's answer to an approval touches done once it is answered; one whose answer didn't reach the agent touches nothing", async () => {
  // Each press a moment after the last, as a person's are.
  let at = 0;
  const { phone, hand } = phoneHand(true, () => (at += TOUCH_GAP_MS));
  const approval = (id: string) => ({
    id,
    askedAt: 1,
    title: `Edit ${id}.txt`,
    options: [
      { id: "no", name: "Decline", kind: "reject_once" as const },
      { id: "yes", name: "Allow", kind: "allow_once" as const },
    ],
  });
  await draw(
    hand,
    <>
      <span id="stuck">Edit stuck.txt</span>
      <ApprovalOptions approval={approval("stuck")} about="stuck" answer={async () => false} />
    </>,
  );
  await tap("Allow");
  expect(phone.asked.touches).toEqual([]);
  await draw(
    hand,
    <>
      <span id="note">Edit note.txt</span>
      <ApprovalOptions approval={approval("note")} about="note" answer={async () => true} />
    </>,
  );
  await tap("Allow");
  expect(phone.asked.touches).toEqual(["done"]);
});

test("a finger's answer to a request touches done once; a mouse's touches nothing", async () => {
  let at = 0;
  const { phone, hand } = phoneHand(true, () => (at += TOUCH_GAP_MS));
  const asking = (id: string): ConfirmationRequest => ({
    id,
    askedAt: 1,
    title: "Move the plan",
    rows: [],
    confirmLabel: id === "by-finger" ? "Move" : "Keep",
    requester: { id: "board", installation: "board", title: "Board" },
  });
  const form = (id: string) => (
    <ConfirmationForm
      request={asking(id)}
      answer={async () => ({ ok: true })}
      armed
      openLink={() => {}}
    />
  );
  await draw(
    hand,
    <>
      {form("by-mouse")}
      {form("by-finger")}
    </>,
  );
  await press("Keep");
  expect(phone.asked.touches).toEqual([]);
  await tap("Move");
  expect(phone.asked.touches).toEqual(["done"]);
});
