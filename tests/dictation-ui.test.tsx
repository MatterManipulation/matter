import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { DictationLayer, useRecording } from "../src/renderer/dictation/DictationLayer.tsx";
import { DictationSettings } from "../src/renderer/dictation/DictationSettings.tsx";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { DictationState } from "../src/sdk/dictation.ts";
import { ConversationComposer } from "../src/ui/conversation/Composer.tsx";
import { ConversationHostContext } from "../src/ui/conversation/host.ts";
import { conversationHost, desktopBridge, quietDictation } from "./bridge-fixture.ts";
import { drafted } from "./message-box-fixture.ts";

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

/** Dictation's bridge, with every request it was asked kept by name. */
function dictation() {
  const asked: unknown[][] = [];
  const keep =
    (name: string) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
    };
  const bridge: DesktopBridge["dictation"] = {
    ...quietDictation,
    download: keep("download"),
    cancelDownload: keep("cancelDownload"),
    removeModel: keep("removeModel"),
    setKey: keep("setKey"),
    dismiss: keep("dismiss"),
    toggle: keep("toggle"),
    openMicrophoneSettings: keep("openMicrophoneSettings"),
    recorded: keep("recorded"),
    recordingFailed: keep("recordingFailed"),
    preview: keep("preview"),
  };
  return { bridge, asked };
}

const state = (more: Partial<DictationState>): DictationState => ({
  card: { kind: "none" },
  model: { kind: "absent" },
  key: { choice: "either" },
  available: true,
  ...more,
});

/** The layer as Matter's window holds it: recording through `useRecording`. */
function Layer({ bridge, state: shown }: { bridge: DesktopBridge; state: DictationState }) {
  const recording = useRecording(bridge.dictation, shown.card);
  return <DictationLayer recording={recording} />;
}

let page = 0;
async function layer(shown: DictationState, platform: NodeJS.Platform = "darwin") {
  const { bridge, asked } = dictation();
  await act(async () =>
    root.render(
      <ShellAtoms
        key={++page}
        bridge={desktopBridge({ platform, dictation: { ...bridge, snapshot: async () => shown } })}
      >
        <Layer bridge={desktopBridge({ platform, dictation: bridge })} state={shown} />
      </ShellAtoms>,
    ),
  );
  return asked;
}

const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name,
  );
const card = () => container.querySelector("[role=status], [role=alert]");

test("the first hold offers the model, and its download shows how far it is with Cancel", async () => {
  let asked = await layer(state({ card: { kind: "model" } }));
  expect(card()?.textContent).toContain("Dictation needs a speech model");
  expect(card()?.textContent).toContain("486 MB");
  await act(async () => button("Download")?.click());
  await act(async () => button("Not now")?.click());
  expect(asked).toEqual([["download"], ["dismiss"]]);

  asked = await layer(
    state({ card: { kind: "model" }, model: { kind: "downloading", received: 243_140_048 } }),
  );
  expect(container.querySelector("[role=progressbar]")?.getAttribute("aria-valuenow")).toBe("50");
  await act(async () => button("Cancel")?.click());
  expect(asked).toEqual([["cancelDownload"]]);

  await layer(state({ card: { kind: "model" }, model: { kind: "present" } }));
  expect(card()?.textContent).toContain("Dictation is ready");
  expect(card()?.textContent).toContain("Hold ⌥ in a text field");
});

test("listening says how to write and cancel, with the key's name on each system", async () => {
  await layer(state({ card: { kind: "listening", take: "a", handsFree: false } }));
  // jsdom has no microphone: until one opens, the card doesn't claim to listen.
  expect(card()?.textContent).toContain("Opening the microphone…");
  expect(card()?.textContent).toContain("Let go of ⌥ to write");
  expect(card()?.textContent).toContain("Esc cancels");
  await layer(state({ card: { kind: "listening", take: "b", handsFree: true } }), "win32");
  expect(card()?.textContent).toContain("Press Alt to write");
});

test("a microphone the window can't open is told to main for that take", async () => {
  // jsdom has no microphone.
  const asked = await layer(state({ card: { kind: "listening", take: "c", handsFree: false } }));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(asked).toEqual([["recordingFailed", "c", "failed"]]);
});

test("what wasn't written shows, and Copy puts it on the clipboard", async () => {
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => void copied.push(text) },
  });
  const asked = await layer(
    state({ card: { kind: "unwritten", text: "fix the login test", why: "moved" } }),
  );
  expect(card()?.textContent).toContain("You left the field");
  expect(card()?.textContent).toContain("fix the login test");
  await act(async () => button("Copy")?.click());
  expect(copied).toEqual(["fix the login test"]);
  expect(asked).toEqual([["dismiss"]]);
});

test("a refused microphone says so and opens the system's settings", async () => {
  const asked = await layer(
    state({
      card: {
        kind: "failed",
        problem: {
          code: "DICTATION_MICROPHONE_REFUSED",
          message: "Matter isn't allowed to use the microphone.",
        },
      },
    }),
  );
  expect(container.querySelector("[role=alert]")?.textContent).toContain(
    "Matter isn't allowed to use the microphone.",
  );
  await act(async () => button("Open System Settings")?.click());
  await act(async () => button("Close")?.click());
  expect(asked).toEqual([["openMicrophoneSettings"], ["dismiss"]]);
});

test("Settings chooses the key and downloads or removes the model", async () => {
  const { bridge, asked } = dictation();
  const render = (shown: DictationState) =>
    act(async () =>
      root.render(
        // In Matter's own window on the computer, whose dictation it is.
        <ShellAtoms bridge={desktopBridge()}>
          <DictationSettings bridge={bridge} state={shown} platform="linux" />
        </ShellAtoms>,
      ),
    );
  await render(state({}));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click(),
  );
  const options = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  expect(options.map((option) => option.textContent)).toEqual([
    "Either Alt key",
    "Left Alt",
    "Right Alt",
    "Off",
  ]);
  await act(async () => options[1]?.click());
  // The model's size is on the button that downloads it.
  await act(async () => button("Download · 486 MB")?.click());
  await render(state({ model: { kind: "present" } }));
  expect(container.textContent).toContain("Downloaded");
  await act(async () => button("Remove")?.click());
  expect(asked).toEqual([["setKey", "left"], ["download"], ["removeModel"]]);
});

test("the message box's mic dictates into the box, and while it listens there, writes", async () => {
  // One object per state, as the store keeps it: React compares snapshots by identity.
  let now = { on: true, listening: false, writing: false };
  let changed = () => {};
  const presses: boolean[] = [];
  const host = conversationHost({
    dictation: {
      subscribe: (listener) => {
        changed = listener;
        return () => {};
      },
      state: () => now,
      toggle: async () => {
        // Where the caret is when main is asked: the take writes there.
        presses.push(document.activeElement === container.querySelector("textarea"));
      },
    },
  });
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider value={host}>
        <ConversationComposer
          conversation="one"
          draft={drafted("")}
          onDraftChange={() => {}}
          running={false}
          availability={{ kind: "ready" }}
          onSend={async () => {}}
          onStop={async () => {}}
        />
      </ConversationHostContext.Provider>,
    ),
  );
  // A take that began in another field leaves this box's mic as it was.
  await act(async () => {
    now = { on: true, listening: true, writing: false };
    changed();
  });
  expect(button("Dictate")).toBeDefined();
  await act(async () => {
    now = { on: true, listening: false, writing: false };
    changed();
  });
  await act(async () => button("Dictate")?.click());
  expect(presses).toEqual([true]);
  await act(async () => {
    now = { on: true, listening: true, writing: false };
    changed();
  });
  expect(button("Write what you said")).toBeDefined();
  await act(async () => button("Write what you said")?.click());
  expect(presses).toEqual([true, true]);
  // While what was heard is written, the mic waits.
  await act(async () => {
    now = { on: true, listening: false, writing: true };
    changed();
  });
  expect(button("Dictate")?.disabled).toBe(true);
  // Off is all of dictation: no mic.
  await act(async () => {
    now = { on: false, listening: false, writing: false };
    changed();
  });
  expect(button("Dictate")).toBeUndefined();
});

test("the words so far show on the listening card, their end when they run long", async () => {
  await layer(
    state({
      card: { kind: "listening", take: "a", handsFree: false, heard: "fix the login test" },
    }),
  );
  expect(card()?.textContent).toContain("fix the login test");
  const long = `${"a ".repeat(200)}the end`;
  await layer(state({ card: { kind: "listening", take: "b", handsFree: false, heard: long } }));
  expect(card()?.textContent).toContain("…");
  expect(card()?.textContent).toContain("the end");
});

test("the dictation card follows main's pushes after its first value", async () => {
  const initial = state({});
  let push = (_: DictationState) => {};
  const bridge = desktopBridge({
    dictation: {
      ...quietDictation,
      snapshot: async () => initial,
      subscribe: (listener) => {
        push = listener;
        return () => {};
      },
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge}>
        <Layer bridge={bridge} state={initial} />
      </ShellAtoms>,
    ),
  );
  await act(async () => push(state({ card: { kind: "note", note: "heard-nothing" } })));
  expect(container.querySelector('[role="status"]')?.textContent).toContain("Heard nothing");
});
