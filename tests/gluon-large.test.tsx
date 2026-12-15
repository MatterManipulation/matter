// @vitest-environment jsdom

import { AgentConversation } from "@matter/ui";
import { GluonHostContext, QuarkScopeContext } from "@matter/ui/host";
import { act, useContext, useEffect } from "react";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentState } from "../src/sdk/agent-state.ts";
import { type GluonRef, gluonKey } from "../src/sdk/gluons.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { dismissTop } from "../src/ui/escape-core.ts";
import { type WindowFrame, WindowFrameContext } from "../src/ui/frame.tsx";
import { BesideContext } from "../src/ui/gluons/beside.ts";
import { GluonLarge } from "../src/ui/gluons/GluonLarge.tsx";
import type { GluonShowing } from "../src/ui/gluons/host.ts";
import { LargeContext } from "../src/ui/gluons/large.ts";
import { agentBridge, gluonHost, noConversation } from "./bridge-fixture.ts";
import { hostedRoot } from "./hosted-root.tsx";
import { layoutStubs } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const panel = { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} };

const ready: AgentState = {
  engine: "claude",
  connection: "ready",
  running: false,
  settled: true,
  options: [],
  waiting: [],
};

const screenItem = (id: string, title: string): GluonRef => ({
  quark: { id: "screens", installation: "inst-s", title: "Screens" },
  kind: "screen",
  id,
  title,
});

const alpha = screenItem("s-alpha", "Chat — Active");
const beta = screenItem("s-beta", "Matter for Desktop");

let win: HTMLDivElement;
let body: HTMLDivElement;
let sheets: HTMLDivElement;
let container: HTMLDivElement;
let root: ReturnType<typeof hostedRoot>;
let frame: WindowFrame;

beforeEach(() => {
  win = document.createElement("div");
  win.dataset.windowId = "conv-win";
  body = document.createElement("div");
  sheets = document.createElement("div");
  container = document.createElement("div");
  body.append(container);
  win.append(body, sheets);
  document.body.append(win);
  frame = {
    active: true,
    inSight: true,
    sidebar: panel,
    endPanel: panel,
    command: () => () => {},
    showActions: () => () => {},
    showAsk: () => () => {},
    dialogs: { body, layer: sheets },
  };
  root = hostedRoot(container);
  layoutStubs();
  window.matterAgent = agentBridge({
    conversation: {
      ...noConversation,
      snapshot: async (conversation) => {
        if (conversation.kind !== "quark") throw new Error("Expected quark conversation");
        return {
          ok: true,
          address: { ...conversation, record: `life-${conversation.key}` },
          snapshot: { seq: 0, state: ready, entries: [], feed: "f", last: 0, older: {} },
          asks: { approvals: [], questions: [] },
        };
      },
    },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  win.remove();
  forgetConversations();
  delete window.matterAgent;
});

/** Tracks live mounted `host.Box` instances by gluon key, and records `open` calls. */
function trackedHost(showings: Record<string, GluonShowing>) {
  const mounted = new Map<string, number>();
  const fills = new Map<string, boolean | undefined>();
  const opened: GluonRef[] = [];
  const track = (key: string, fill: boolean | undefined) => {
    mounted.set(key, (mounted.get(key) ?? 0) + 1);
    fills.set(key, fill);
    return () => {
      const next = (mounted.get(key) ?? 1) - 1;
      if (next <= 0) mounted.delete(key);
      else mounted.set(key, next);
    };
  };
  const Box = ({ gluon, fill }: { gluon: GluonRef; fill?: boolean }) => {
    const key = gluonKey(gluon);
    useEffect(() => track(key, fill), [key, fill]);
    return <p>{`Live view of ${gluon.id}`}</p>;
  };
  const host = {
    ...gluonHost(),
    watch(gluon: GluonRef, listener: (showing: GluonShowing) => void) {
      listener(showings[gluon.id] ?? { state: "opening" });
      return () => {};
    },
    Box,
    open(gluon: GluonRef) {
      opened.push(gluon);
    },
  };
  return { host, mounted, fills, opened };
}

const button = (name: string, within: ParentNode = document) =>
  [...within.querySelectorAll("button")].find(
    (each) => (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name,
  ) ?? null;

const pressEscape = (target: Element | null = document.activeElement) =>
  act(async () => {
    (target ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

/** Buttons inside the conversation that read `LargeContext` and `BesideContext`. */
function ContextTrigger({ items }: { items: readonly GluonRef[] }) {
  const large = useContext(LargeContext);
  const beside = useContext(BesideContext);
  return (
    <div>
      <output aria-label="Shown large">{large?.shown ?? ""}</output>
      {items.map((item) => (
        <div key={item.id}>
          <button type="button" onClick={() => large?.open(item)}>
            {`Trigger large ${item.id}`}
          </button>
          <button type="button" onClick={() => beside?.open(item)}>
            {`Trigger beside ${item.id}`}
          </button>
        </div>
      ))}
    </div>
  );
}

const drawConversation = (host: ReturnType<typeof trackedHost>["host"], items: GluonRef[]) =>
  act(async () =>
    root.render(
      <WindowFrameContext.Provider value={frame}>
        <GluonHostContext.Provider value={host}>
          <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
            <AgentConversation
              agent={{ key: "large-test", name: "Guide" }}
              onOpenLink={() => {}}
              empty={<ContextTrigger items={items} />}
            />
          </QuarkScopeContext.Provider>
        </GluonHostContext.Provider>
      </WindowFrameContext.Provider>,
    ),
  );

test("LargeContext opens the item in a dialog sheet over the conversation, and Escape closes it and returns focus", async () => {
  const { host, mounted, fills } = trackedHost({
    [alpha.id]: { state: "live", title: "Chat — Active", status: "Screens", needsYou: false },
  });
  await drawConversation(host, [alpha]);

  const trigger = button(`Trigger large ${alpha.id}`);
  expect(trigger).not.toBeNull();
  trigger?.focus();
  await act(async () => trigger?.click());

  const dialog = sheets.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog?.getAttribute("aria-label")).toBe("Chat — Active");
  expect(dialog?.textContent).toContain("Chat — Active");
  expect(dialog?.textContent).toContain("Screens");
  expect(dialog?.textContent).toContain(`Live view of ${alpha.id}`);
  // The chip in the head is a label, never a pressable button.
  expect(button("Chat — ActiveScreens", dialog ?? document)).toBeNull();
  expect(button("Chat — Active", dialog ?? document)).toBeNull();
  expect(fills.get(gluonKey(alpha))).toBe(true);
  expect(mounted.get(gluonKey(alpha))).toBe(1);
  expect(document.querySelector('[aria-label="Shown large"]')?.textContent).toBe(gluonKey(alpha));
  expect(document.activeElement).toBe(button("Close Chat — Active", dialog ?? document));

  await pressEscape();
  await act(async () => {});
  expect(sheets.querySelector('[role="dialog"]')).toBeNull();
  expect(mounted.get(gluonKey(alpha))).toBeUndefined();
  expect(document.querySelector('[aria-label="Shown large"]')?.textContent).toBe("");
  expect(document.activeElement).toBe(trigger);

  // Back (dismissTop) and a press outside on the scrim also close it.
  await act(async () => trigger?.click());
  expect(sheets.querySelector('[role="dialog"]')).not.toBeNull();
  let dismissed: string | undefined;
  await act(async () => {
    dismissed = dismissTop(win);
  });
  expect(dismissed).toBe("closed");
  expect(sheets.querySelector('[role="dialog"]')).toBeNull();

  await act(async () => trigger?.click());
  await act(async () => button("Close dialog", sheets)?.click());
  expect(sheets.querySelector('[role="dialog"]')).toBeNull();
});

test("head ways open beside, open in the item's quark, and close; beside is omitted without BesideContext", async () => {
  const { host, mounted, opened } = trackedHost({
    [alpha.id]: { state: "live", title: "Chat — Active", status: "Screens", needsYou: false },
  });
  await drawConversation(host, [alpha]);

  await act(async () => button(`Trigger large ${alpha.id}`)?.click());
  let dialog = sheets.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();

  // Open in quark closes the large sheet and opens the item in its quark.
  await act(async () => button("Open Chat — Active in Screens", dialog ?? document)?.click());
  expect(opened).toEqual([alpha]);
  expect(sheets.querySelector('[role="dialog"]')).toBeNull();

  // Open beside moves the item to the pane beside and closes large, keeping one mount.
  await act(async () => button(`Trigger large ${alpha.id}`)?.click());
  dialog = sheets.querySelector<HTMLElement>('[role="dialog"]');
  await act(async () => button("Open Chat — Active beside", dialog ?? document)?.click());
  expect(sheets.querySelector('[role="dialog"]')).toBeNull();
  const aside = body.querySelector<HTMLElement>('aside[aria-label="Chat — Active"]');
  expect(aside?.textContent).toContain(`Live view of ${alpha.id}`);
  expect(mounted.get(gluonKey(alpha))).toBe(1);

  // Close button closes the large sheet.
  await act(async () => button("Open Chat — Active large", aside ?? document)?.click());
  dialog = sheets.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();
  await act(async () => button("Close Chat — Active", dialog ?? document)?.click());
  expect(sheets.querySelector('[role="dialog"]')).toBeNull();

  // Without BesideContext, Open beside is not offered while Open in and Close are.
  let closedStandalone = false;
  await act(async () =>
    root.render(
      <WindowFrameContext.Provider value={frame}>
        <GluonHostContext.Provider value={host}>
          <GluonLarge gluon={alpha} onClose={() => (closedStandalone = true)} />
        </GluonHostContext.Provider>
      </WindowFrameContext.Provider>,
    ),
  );
  dialog = sheets.querySelector<HTMLElement>('[role="dialog"]');
  expect(button("Open Chat — Active beside", dialog ?? document)).toBeNull();
  expect(button("Open Chat — Active in Screens", dialog ?? document)).not.toBeNull();
  expect(button("Close Chat — Active", dialog ?? document)).not.toBeNull();
  await act(async () => button("Close Chat — Active", dialog ?? document)?.click());
  expect(closedStandalone).toBe(true);
});

test("an item open beside is not drawn twice while large and returns to the pane when large closes", async () => {
  const { host, mounted } = trackedHost({
    [alpha.id]: { state: "live", title: "Chat — Active", status: "Screens", needsYou: false },
    [beta.id]: { state: "live", title: "Matter for Desktop", status: "Waiting", needsYou: true },
  });
  await drawConversation(host, [alpha, beta]);

  // Open alpha beside first.
  await act(async () => button(`Trigger beside ${alpha.id}`)?.click());
  const aside = () => body.querySelector<HTMLElement>('aside[aria-label="Chat — Active"]');
  expect(aside()?.textContent).toContain(`Live view of ${alpha.id}`);
  expect(mounted.get(gluonKey(alpha))).toBe(1);

  // Open alpha large from the pane's head: pane drops its box while large shows it.
  await act(async () => button("Open Chat — Active large", aside() ?? document)?.click());
  const dialog = sheets.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog?.textContent).toContain(`Live view of ${alpha.id}`);
  expect(aside()?.textContent).not.toContain(`Live view of ${alpha.id}`);
  expect(mounted.get(gluonKey(alpha))).toBe(1);

  // Closing large gives alpha's box back to the pane beside.
  await pressEscape();
  expect(sheets.querySelector('[role="dialog"]')).toBeNull();
  expect(aside()?.textContent).toContain(`Live view of ${alpha.id}`);
  expect(mounted.get(gluonKey(alpha))).toBe(1);

  // Opening a different item (beta) large leaves alpha's box in the pane beside.
  await act(async () => button(`Trigger large ${beta.id}`)?.click());
  expect(sheets.querySelector('[role="dialog"]')?.textContent).toContain(`Live view of ${beta.id}`);
  expect(aside()?.textContent).toContain(`Live view of ${alpha.id}`);
  expect(mounted.get(gluonKey(alpha))).toBe(1);
  expect(mounted.get(gluonKey(beta))).toBe(1);

  // Opening beta beside from Large adds beta as a second tab and fronts it, with one mount total.
  const betaDialog = sheets.querySelector<HTMLElement>('[role="dialog"]');
  await act(async () => button("Open Matter for Desktop beside", betaDialog ?? document)?.click());
  expect(sheets.querySelector('[role="dialog"]')).toBeNull();
  const betaAside = body.querySelector<HTMLElement>('aside[aria-label="Matter for Desktop"]');
  expect(betaAside?.textContent).toContain(`Live view of ${beta.id}`);
  expect(mounted.get(gluonKey(alpha))).toBeUndefined();
  expect(mounted.get(gluonKey(beta))).toBe(1);
});

test("compact pages offer no BesideContext of their own while keeping LargeContext, and follow a window that gives one", async () => {
  const { host } = trackedHost({
    [alpha.id]: { state: "live", title: "Chat — Active", status: "Screens", needsYou: false },
  });
  let sawBeside: unknown = "unset";
  let sawLarge: unknown = "unset";
  function Probe() {
    sawBeside = useContext(BesideContext);
    sawLarge = useContext(LargeContext);
    return null;
  }
  await act(async () =>
    root.render(
      <WindowFrameContext.Provider value={{ ...frame, compact: true }}>
        <GluonHostContext.Provider value={host}>
          <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
            <AgentConversation
              agent={{ key: "compact-test", name: "Guide" }}
              onOpenLink={() => {}}
              empty={<Probe />}
            />
          </QuarkScopeContext.Provider>
        </GluonHostContext.Provider>
      </WindowFrameContext.Provider>,
    ),
  );
  expect(sawBeside).toBeNull();
  expect(sawLarge).not.toBeNull();
  // A window that gives its own place is followed there too.
  const windowBeside = { shown: undefined, open: () => {} };
  await act(async () =>
    root.render(
      <WindowFrameContext.Provider value={{ ...frame, compact: true }}>
        <GluonHostContext.Provider value={host}>
          <QuarkScopeContext.Provider value={{ id: "tour", installation: "inst-t" }}>
            <AgentConversation
              agent={{ key: "compact-test", name: "Guide" }}
              onOpenLink={() => {}}
              empty={<Probe />}
              beside={windowBeside}
            />
          </QuarkScopeContext.Provider>
        </GluonHostContext.Provider>
      </WindowFrameContext.Provider>,
    ),
  );
  expect(sawBeside).toBe(windowBeside);
});
