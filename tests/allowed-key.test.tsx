// @vitest-environment jsdom

import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { ConversationHostContext } from "@matter/ui/host";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, test } from "vitest";
import { AllowedActionsPage, quarkActions } from "../src/renderer/AllowedActions.tsx";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { settingsTargetAtom } from "../src/renderer/shell/settings.ts";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import type { MatterState, QuarkDescriptor } from "../src/sdk/contracts.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { failureError } from "../src/sdk/errors.ts";
import { AllowedKey } from "../src/ui/conversation/AllowedKey.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { useOwnHost } from "./own-host.ts";

/** A quark with allowed actions, as main describes it. */
const quark = (
  id: string,
  title: string,
  permissions: { id: string; title: string }[],
  more: Partial<QuarkDescriptor> = {},
) =>
  ({
    installation: `${id}-1`,
    revision: `${id}-r1`,
    status: "ready",
    enabled: true,
    manifest: { id, title, operations: [], permissions },
    ...more,
  }) as unknown as QuarkDescriptor;

/** Mail runs with one action on; Code's push waits on a token it hasn't
 * got; Notes is installed but not running, one of its actions still on. */
const QUARKS = [
  quark("mail", "Mail", [
    { id: "send", title: "Send mail" },
    { id: "read", title: "Read mail" },
  ]),
  quark("code", "Code", [{ id: "push", title: "Push to GitHub" }], {
    manifest: {
      id: "code",
      title: "Code",
      operations: [],
      permissions: [{ id: "push", title: "Push to GitHub" }],
      settingRows: [{ key: "token", title: "Token" }],
    },
    setup: [{ label: "Needs a GitHub token", holds: ["push"], setting: "token" }],
  } as unknown as Partial<QuarkDescriptor>),
  quark(
    "notes",
    "Notes",
    [
      { id: "share", title: "Share notes" },
      { id: "publish", title: "Publish notes" },
    ],
    { status: "stopped" } as unknown as Partial<QuarkDescriptor>,
  ),
];
const STATE: MatterState = {
  quarks: QUARKS,
  permissions: {
    installations: { "mail-1": { send: true }, "notes-1": { share: true } },
    seeWindows: true,
  },
  hostStatus: "ready",
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** What a switch asked main for: the page's request, and Matter's own switch. */
type Asked = ["setPermission", string, string, string, boolean] | ["setSeeWindows", boolean];

/** A conversation's key in Matter's page, as main says `STATE` and then
 * what `push` says, with the requests its switches make answered by `answer`. */
async function keyWith(answer: (asked: Asked) => Promise<void> = async () => {}) {
  const asked: Asked[] = [];
  const listeners = new Set<(state: MatterState) => void>();
  const bridge: DesktopBridge = desktopBridge({
    state: async () => STATE,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setPermission: (installation, revision, id, allowed) => {
      const request: Asked = ["setPermission", installation, revision, id, allowed];
      asked.push(request);
      return answer(request);
    },
    windows: {
      setSeeWindows: (allowed) => {
        const request: Asked = ["setSeeWindows", allowed];
        asked.push(request);
        return answer(request);
      },
    },
  });
  function Key({ allowed }: { allowed: boolean }) {
    const host = useOwnHost({ bridge, allowed });
    const area = useAtomValue(windowAreaAtom);
    const target = useAtomValue(settingsTargetAtom);
    return (
      <ConversationHostContext.Provider value={host}>
        <div className="matter-conversation">
          <textarea aria-label="Message" />
          <AllowedKey onGone={() => box()?.focus()} />
        </div>
        <output aria-label="Open window">{area.active}</output>
        <output aria-label="Settings at">{JSON.stringify(target)}</output>
      </ConversationHostContext.Provider>
    );
  }
  const draw = (allowed: boolean) =>
    act(async () => {
      root.render(
        <ShellAtoms bridge={bridge}>
          <Key allowed={allowed} />
        </ShellAtoms>,
      );
      await settle();
    });
  const push = (next: MatterState) =>
    act(async () => {
      for (const listener of listeners) listener(next);
      await settle();
    });
  await draw(true);
  return { asked, draw, push };
}

/** Main's answers held until the test gives them, in the order they were asked. */
function heldAnswers() {
  const waiting: { resolve(): void; reject(error: unknown): void }[] = [];
  const next = () => {
    const first = waiting.shift();
    if (!first) throw new Error("No change is waiting");
    return first;
  };
  return {
    answer: () => new Promise<void>((resolve, reject) => waiting.push({ resolve, reject })),
    refuse: (message: string) =>
      act(async () => {
        next().reject(failureError({ code: "QUARK_CHANGED", message }));
        await settle();
      }),
  };
}

/** Mail as main says it after it read that Read mail needs an account first. */
const needingAccount = (grants: MatterState["permissions"]["installations"]): MatterState => ({
  ...STATE,
  quarks: STATE.quarks.map((each) =>
    each.manifest.id !== "mail"
      ? each
      : ({
          ...each,
          manifest: { ...each.manifest, settingRows: [{ key: "account", title: "Account" }] },
          setup: [{ label: "Needs a mail account", holds: ["read"], setting: "account" }],
        } as unknown as QuarkDescriptor),
  ),
  permissions: { ...STATE.permissions, installations: grants },
});

/** Matter's toasts' titles now. */
const toasts = () =>
  toast.getToasts().flatMap((shown) => ("title" in shown ? [String(shown.title)] : []));

/** The page's own list of the same quarks, in a page of its own, its
 * requests heard and answered by `answer`. */
async function pageWith(into: HTMLElement, answer: () => Promise<void> = async () => {}) {
  const asked: Asked[] = [];
  const page = createRoot(into);
  await act(async () =>
    page.render(
      <RegistryContext.Provider value={AtomRegistry.make()}>
        <AllowedActionsPage
          seeWindows={STATE.permissions.seeWindows}
          onSeeWindows={() => {}}
          changeLook
          onChangeLook={() => {}}
          quarks={quarkActions(STATE.quarks, STATE.permissions.installations)}
          onPermission={(installation, revision, id, on) => {
            asked.push(["setPermission", installation, revision, id, on]);
            return answer();
          }}
          onOpenQuark={() => {}}
          onQuarks={() => {}}
        />
      </RegistryContext.Provider>,
    ),
  );
  return { asked, unmount: () => act(() => page.unmount()) };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const box = () => container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
const key = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label="Allowed actions"]');
const list = () => container.querySelector('[role="dialog"][aria-label="Allowed actions"]');
const switchIn = (within: ParentNode, name: string) =>
  within.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name}"]`);
const rowOf = (within: ParentNode, name: string) => switchIn(within, name)?.closest("fieldset");
const press = (element: HTMLElement | null | undefined) =>
  act(async () => {
    if (!element) throw new Error("Nothing to press");
    element.click();
    await settle();
  });
const keyDown = (keyName: string) =>
  act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: keyName, bubbles: true, cancelable: true }),
    );
    await settle();
  });
const said = (name: string) =>
  container.querySelector(`output[aria-label="${name}"]`)?.textContent ?? "";
const focusedName = () => document.activeElement?.getAttribute("aria-label");

/** Each row of an action as a person reads it: its name, its switch's state and its line. */
const rowsIn = (within: ParentNode, names: readonly string[]) =>
  names.map((name) => {
    const toggle = switchIn(within, name);
    return {
      name,
      on: toggle?.getAttribute("aria-checked"),
      disabled: toggle?.disabled,
      line: rowOf(within, name)?.querySelector(".quark-permission-need")?.textContent,
    };
  });
const QUARK_ROWS = [
  "Send mail",
  "Read mail",
  "Push to GitHub",
  "Share notes",
  "Publish notes",
] as const;

test("the key opens the allowed actions where it is, by quark, and opens no Settings", async () => {
  await keyWith();
  await press(key());
  expect(list()).not.toBeNull();
  expect(key()?.getAttribute("aria-expanded")).toBe("true");
  expect(said("Open window")).not.toBe("settings");
  // Matter's own first, then each quark's under its name.
  expect(
    [...(list()?.querySelectorAll("section[aria-label]") ?? [])].map((group) =>
      group.getAttribute("aria-label"),
    ),
  ).toEqual(["Matter", "Mail", "Code", "Notes"]);
  // Its last row is the page, which has what the list leaves out.
  await press(
    [...(list()?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent === "Open in Settings",
    ),
  );
  expect(list()).toBeNull();
  expect(said("Open window")).toBe("settings");
  expect(said("Settings at")).toContain('"page":"allowed"');
});

test("a switch makes the request the page makes, with the same arguments, and the list stays open for the next", async () => {
  const popover = await keyWith();
  await press(key());
  await press(switchIn(container, "Read mail"));
  await press(switchIn(container, "Send mail"));
  await press(switchIn(container, "Let agents see Matter's windows"));
  expect(list()).not.toBeNull();
  expect(popover.asked).toEqual([
    ["setPermission", "mail-1", "mail-r1", "read", true],
    ["setPermission", "mail-1", "mail-r1", "send", false],
    ["setSeeWindows", false],
  ]);
  // The page's rows, pressed the same, ask the same of main.
  const elsewhere = document.createElement("div");
  const page = await pageWith(elsewhere);
  await press(switchIn(elsewhere, "Read mail"));
  await press(switchIn(elsewhere, "Send mail"));
  expect(page.asked).toEqual(popover.asked.slice(0, 2));
  page.unmount();
  // The last action turned off takes the key's lit state, not the open list.
  await popover.draw(false);
  expect(list()).not.toBeNull();
  // Closed, the key goes with nothing on, and the message box takes the keyboard.
  await keyDown("Escape");
  expect(key()).toBeNull();
  expect(document.activeElement).toBe(box());
});

test("an action held by a need and a quark that isn't running read as the page reads them", async () => {
  await keyWith();
  await press(key());
  const elsewhere = document.createElement("div");
  const page = await pageWith(elsewhere);
  const shown = rowsIn(container, QUARK_ROWS);
  expect(shown).toEqual(rowsIn(elsewhere, QUARK_ROWS));
  page.unmount();
  expect(shown).toContainEqual({
    name: "Push to GitHub",
    on: "false",
    disabled: true,
    line: "Needs a GitHub token · Settings →",
  });
  // Not running: what is on can still go off; nothing goes on.
  expect(shown).toContainEqual(expect.objectContaining({ name: "Share notes", disabled: false }));
  expect(shown).toContainEqual(expect.objectContaining({ name: "Publish notes", disabled: true }));
  // Its need leads to where it is set up, and the list closes for it.
  await press(
    [...(rowOf(container, "Push to GitHub")?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent === "Settings →",
    ),
  );
  expect(list()).toBeNull();
  expect(said("Settings at")).toContain('"quark":"code"');
  expect(said("Settings at")).toContain('"row":"token"');
});

test("a switch shows its change at once and takes no second press while it goes; refused, it goes back and says why in its row", async () => {
  const held = heldAnswers();
  const { asked } = await keyWith(held.answer);
  await press(key());
  await press(switchIn(container, "Read mail"));
  expect(switchIn(container, "Read mail")?.getAttribute("aria-checked")).toBe("true");
  expect(switchIn(container, "Read mail")?.getAttribute("aria-disabled")).toBe("true");
  await press(switchIn(container, "Read mail"));
  expect(asked).toHaveLength(1);
  await held.refuse("Mail changed since this was shown.");
  expect(switchIn(container, "Read mail")?.getAttribute("aria-checked")).toBe("false");
  expect(rowOf(container, "Read mail")?.textContent).toContain(
    "Mail changed since this was shown.",
  );
  // Only its own row says so, and nothing else does while it is on screen.
  expect(rowOf(container, "Send mail")?.textContent).not.toContain("changed");
  expect(toasts()).not.toContain("Read mail: Mail changed since this was shown.");
});

test("a refusal shows above what the action needs, with its way there, and goes once the action's state moves on", async () => {
  const held = heldAnswers();
  const main = await keyWith(held.answer);
  await press(key());
  await press(switchIn(container, "Read mail"));
  // While it goes, Mail says Read mail needs an account first.
  await main.push(needingAccount(STATE.permissions.installations));
  await held.refuse("Read mail needs a mail account first.");
  const row = () => rowOf(container, "Read mail");
  expect(row()?.textContent).toContain("Read mail needs a mail account first.");
  expect(row()?.querySelector(".quark-permission-need")?.textContent).toBe(
    "Needs a mail account · Settings →",
  );
  // Its account set up and Read mail turned on elsewhere: the refusal was about a moment that is over.
  await main.push({
    ...STATE,
    permissions: {
      ...STATE.permissions,
      installations: { ...STATE.permissions.installations, "mail-1": { send: true, read: true } },
    },
  });
  expect(switchIn(container, "Read mail")?.getAttribute("aria-checked")).toBe("true");
  expect(row()?.textContent).not.toContain("needs a mail account first");
});

test("a change refused once the key's list has closed is told in a toast, with the action's name", async () => {
  toast.dismiss();
  const held = heldAnswers();
  await keyWith(held.answer);
  await press(key());
  await press(switchIn(container, "Read mail"));
  await keyDown("Escape");
  expect(list()).toBeNull();
  await held.refuse("Mail changed since this was shown.");
  expect(toasts()).toContain("Read mail: Mail changed since this was shown.");
  // Opened again, its row is as main says, with nothing left to say.
  await press(key());
  expect(switchIn(container, "Read mail")?.getAttribute("aria-checked")).toBe("false");
  expect(rowOf(container, "Read mail")?.textContent).not.toContain("changed");
  toast.dismiss();
});

test("a change refused after Settings moved to another page is told in a toast, with the action's name", async () => {
  toast.dismiss();
  const held = heldAnswers();
  const elsewhere = document.createElement("div");
  const page = await pageWith(elsewhere, held.answer);
  await press(switchIn(elsewhere, "Read mail"));
  page.unmount();
  await held.refuse("Mail changed since this was shown.");
  expect(toasts()).toContain("Read mail: Mail changed since this was shown.");
  toast.dismiss();
});

test("the arrows move between the switches that can change, and Escape closes the list with the focus back on the key", async () => {
  await keyWith();
  key()?.focus();
  await press(key());
  expect(focusedName()).toBe("Let agents see Matter's windows");
  await keyDown("ArrowDown");
  expect(focusedName()).toBe("Change Matter's look");
  await keyDown("ArrowDown");
  expect(focusedName()).toBe("Send mail");
  await keyDown("ArrowDown");
  expect(focusedName()).toBe("Read mail");
  // Push to GitHub can't change now: the keys pass over it, to where its need is set up.
  await keyDown("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Settings →");
  await keyDown("ArrowDown");
  expect(focusedName()).toBe("Share notes");
  // Notes isn't running: nothing of it goes on, so Publish notes is passed over too.
  await keyDown("ArrowDown");
  expect(document.activeElement?.textContent).toBe("Open in Settings");
  await keyDown("End");
  expect(document.activeElement?.textContent).toBe("Open in Settings");
  await keyDown("ArrowDown");
  expect(focusedName()).toBe("Let agents see Matter's windows");
  await keyDown("Escape");
  expect(list()).toBeNull();
  expect(document.activeElement).toBe(key());
  // A press elsewhere closes it too.
  await press(key());
  await act(async () => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await settle();
  });
  expect(list()).toBeNull();
});
