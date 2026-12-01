// @vitest-environment jsdom
// The window's own computer is its owner, whether its run is bound or not:
// `useHere` answers for it and `RunOn` moves its draft, never another
// computer that happens to come first. `RunOn` moves nothing while the box's
// first send is on its way, nor to a view that needs params.
import { NewConversation, RunOn } from "@matter/ui";
import { ConversationHostContext, QuarkScopeContext } from "@matter/ui/host";
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { engineChoice } from "../src/agent/engines.ts";
import { defineViews } from "../src/sdk/views.ts";
import { useHere } from "../src/sdk/window/everywhere.tsx";
import { testPeers, testWindowPort } from "../src/testing/index.ts";
import type { DraftPlace } from "../src/ui/conversation/draft-place.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { intoDraft } from "../src/ui/conversation/outbox.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { conversationHost } from "./bridge-fixture.ts";
import { layoutStubs, messageBox, press, writeIn } from "./message-box-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ONE = [engineChoice("claude")];
/** Code's start, which opens with no params, beside a place that needs one. */
const views = defineViews({
  start: { title: "New thread", params: Schema.Struct({}) },
  thread: { title: "Thread", params: Schema.Struct({ id: Schema.String }) },
});

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  layoutStubs();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  forgetConversations();
});

/** A window of Code on the Mac, whose own run isn't bound (no entry of its
 * own), or whose computer is `away` (its entry kept, its run waiting). */
const macAway = (how: "unbound" | "away" = "unbound") => {
  const computers = testPeers(
    [
      { name: "mac", port: testWindowPort(), reached: how === "away" },
      { name: "studio", port: testWindowPort() },
    ],
    { views },
  );
  if (how === "away") computers.away("mac");
  return computers;
};

function Here() {
  return <p className="here">{useHere() ? "here" : "away"}</p>;
}

const draw = async (
  computers: ReturnType<typeof testPeers>,
  view: "start" | "thread" = "start",
  send: () => Promise<void> = async () => {},
) => {
  const win = computers.window(
    <>
      <Here />
      <RunOn draft="start" />
      <NewConversation draft="start" label="New thread" onSend={send} />
    </>,
    { at: { view, params: view === "start" ? {} : { id: "t1" } } },
  );
  await act(async () =>
    root.render(
      <ConversationHostContext.Provider
        value={conversationHost({
          connection: { computer: "mac", agent: undefined, confirmations: undefined, base: "" },
          engines: () => ONE,
          engine: () => "claude",
          engineOptions: async () => ({ options: [] }),
        })}
      >
        <QuarkScopeContext.Provider value={{ id: "code", installation: "mac" }}>
          {win.element}
        </QuarkScopeContext.Provider>
      </ConversationHostContext.Provider>,
    ),
  );
  return win;
};

const place = (installation: string): DraftPlace => ({ kind: "new", installation, draft: "start" });
const runOn = () => container.querySelector<HTMLButtonElement>('button[aria-label="Run on"]');
async function chooseStudio() {
  await act(async () => runOn()?.click());
  const row = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((each) =>
    each.textContent?.startsWith("studio"),
  );
  await act(async () => row?.click());
}

test.each(["unbound", "away"] as const)(
  "the window's own computer answers useHere and gives RunOn its draft, its run %s",
  async (how) => {
    const computers = macAway(how);
    intoDraft("mac", place("mac") as never, "Tidy the inbox");
    const win = await draw(computers);
    expect(container.querySelector(".here")?.textContent).toBe("here");
    expect(runOn()?.textContent).toContain("mac");
    await chooseStudio();
    expect(keptDraft("studio", place("studio")).text).toBe("Tidy the inbox");
    expect(keptDraft("mac", place("mac")).text).toBe("");
    expect(win.navigationRequests).toEqual([
      { on: "studio", how: "navigate", view: "start", params: {} },
    ]);
  },
);

test("RunOn moves nothing while the box's first send waits on its quark", async () => {
  const computers = macAway();
  const win = await draw(computers, "start", () => new Promise(() => {}));
  const box = await messageBox(container, "New thread");
  await writeIn(box, "Make a worktree");
  await press(box, "Enter");
  expect(runOn()?.disabled).toBe(true);
  await chooseStudio();
  expect(keptDraft("studio", place("studio")).text).toBe("");
  expect(win.navigationRequests).toEqual([]);
});

test("RunOn isn't offered on a view that needs params", async () => {
  await draw(macAway(), "thread");
  expect(runOn()).toBeNull();
});
