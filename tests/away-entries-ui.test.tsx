// @vitest-environment jsdom
// A list read everywhere, in Matter's own page, as one of its computers goes
// away and comes back: that computer's things stay at their last read, said
// not reached, and an act on one fails with the away words; back, they read
// on with no moment empty. Removed, off here, or with another Matter or
// another computer at its address, it keeps none.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext, useLayoutEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { ComputersView, Standing } from "../src/contract/computers.ts";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import type { PhoneKept } from "../src/renderer/kept-conversations.ts";
import { notSent } from "../src/renderer/reach.ts";
import { behindFailed, factsAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { started } from "../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../src/sdk/contracts.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { defineUi } from "../src/sdk/ui.ts";
import { OnEach, useComputer, useEverywhere, useUnreached } from "../src/sdk/window/everywhere.tsx";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { QuarkWindowContext } from "../src/ui/scope.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { keeping } from "./kept-fixture.ts";
import { computer, items, reached, STUDIO, views } from "./spans-fixture.tsx";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

/** Each computer's block mounted, by its name. */
let mounted: string[] = [];

/** One computer's items, whether it is reached, and an act there. */
function Block({ list }: { list: readonly { readonly title: string }[] }) {
  const there = useComputer();
  const port = useContext(QuarkWindowContext);
  const [said, setSaid] = useState("");
  useLayoutEffect(() => void mounted.push(there?.name ?? "nowhere"), [there?.name]);
  const mark = async () => {
    const ran = await port?.call("items", "mark", {}, new AbortController().signal);
    setSaid(ran?.ok ? "marked" : (ran?.error.message ?? ""));
  };
  return (
    <section aria-label={there?.name}>
      <p>{`${list.map((item) => item.title).join()} ${there?.reached ? "reached" : "unreached"}`}</p>
      <button type="button" aria-label={`Mark on ${there?.name}`} onClick={() => void mark()}>
        Mark
      </button>
      <output>{said}</output>
    </section>
  );
}

function Board() {
  const everywhere = useEverywhere(items.items);
  const unreached = useUnreached();
  return (
    <>
      <p className="entries">
        {everywhere
          .map(({ name, read }) =>
            read.state === "ready"
              ? `${name}: ${read.value.map((item) => item.title).join()}`
              : `${name}: ${read.state}`,
          )
          .join(" | ")}
      </p>
      <p className="unreached">{unreached.map(({ name }) => name).join()}</p>
      <OnEach of={everywhere}>{({ value }) => <Block list={value} />}</OnEach>
    </>
  );
}
const code: QuarkUiModule = {
  default: defineUi({ views, components: { home: Board, item: Board } }),
};

let registry: AtomRegistry.AtomRegistry | undefined;
function Held() {
  registry = useContext(RegistryContext);
  return null;
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  localStorage.clear();
  forgetConversations();
  mounted = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const settle = async () => {
  await act(async () => {});
  await act(async () => {});
};

const STUDIO_ROW = { id: STUDIO, name: "studio", origin: "https://studio.example.ts.net:4000" };

/** The Studio's Matter over one socket, its Board's items `titles`: given up
 * (`retire`), everything asked of it is refused at once, as the reach does. */
function studioSocket(...titles: string[]) {
  const there = computer(
    STUDIO,
    "studio",
    titles.map((title, at) => ({ id: `i${at}`, title })),
  );
  const away = () => Promise.reject(notSent(STUDIO_ROW));
  return {
    connection: reached(there),
    watched: there.watched,
    seen: there.seen,
    retire: () => Object.assign(there.matter, { call: away, watch: away, state: away, seen: away }),
  };
}

/** Board's window on the Mac, with the Studio reached. */
async function boardOnTheMac(kept?: PhoneKept) {
  let listed: ComputersView = { ok: true, computers: [STUDIO_ROW] };
  const listeners = new Set<(view: ComputersView) => void>();
  const mac = computer(HERE, "mac", [{ id: "i0", title: "Mac plan" }], undefined, {
    bridge: {
      computers: {
        ...desktopBridge().computers,
        snapshot: async () => listed,
        onChange: (listener) => {
          listeners.add(listener);
          return () => void listeners.delete(listener);
        },
        // The Studio is reached only as the test says.
        ticket: () => new Promise<never>(() => {}),
      },
    },
  });
  const studio = studioSocket("Studio plan");
  const device = { ...deviceOf(mac.matter, mac.agent), ...(kept ? { kept } : {}) };
  await act(async () =>
    root.render(
      <ShellAtoms
        device={device}
        held={connections(ownConnection(mac.matter, mac.agent), [studio.connection])}
        starting={[[windowAreaAtom, started([quarkWindow("board", 1, HERE)])]]}
      >
        <Held />
        <MatterWorkspace device={device} loadQuark={async () => code} />
      </ShellAtoms>,
    ),
  );
  await settle();
  return {
    studio,
    /** The Mac's roster of other computers, as it now is. */
    roster: (computers: Extract<ComputersView, { ok: true }>["computers"]) =>
      act(async () => {
        listed = { ok: true, computers };
        for (const listener of listeners) listener(listed);
      }),
  };
}

/** What the reach tells the page as `socket` is given up, the Studio standing so. */
const goneAway = (
  socket: ReturnType<typeof studioSocket>,
  reach: Standing = { kind: "unreachable" },
) =>
  act(async () => {
    socket.retire();
    registry?.set(factsAtom, { [STUDIO]: { reach } });
    registry?.update(connectionsAtom, ({ here, all }) =>
      connections(
        here,
        all
          .filter((each) => each !== here)
          .map((each): Connection => ({ ...each, state: { kind: "away" } })),
      ),
    );
  });
/** What the reach tells the page as the Studio is back, over `socket`. */
const backOver = (socket: ReturnType<typeof studioSocket>) =>
  act(async () => {
    registry?.set(factsAtom, { [STUDIO]: { reach: { kind: "connected" } } });
    registry?.update(connectionsAtom, ({ here }) => connections(here, [socket.connection]));
  });

const ipcFailure = (code: string) => ({ [IPC_FAILURE]: true, code, message: "Refused" });
const text = (selector: string) => container.querySelector(selector)?.textContent;
const block = (name: string) => container.querySelector(`section[aria-label="${name}"]`);
const awayLines = () =>
  [...container.querySelectorAll('[role="status"]')].filter((each) =>
    each.textContent?.startsWith("Can't reach"),
  ).length;

test("a computer that goes away keeps its entry at its last read, said not reached, its block under its away line; a call made there fails with the away words", async () => {
  const { studio } = await boardOnTheMac();
  expect(text(".entries")).toBe("mac: Mac plan | studio: Studio plan");
  expect(awayLines()).toBe(0);
  await goneAway(studio);
  await settle();
  expect(text(".entries")).toBe("mac: Mac plan | studio: Studio plan");
  expect(text(".unreached")).toBe("studio");
  expect(block("studio")?.querySelector("p")?.textContent).toBe("Studio plan unreached");
  expect(block("mac")?.querySelector("p")?.textContent).toBe("Mac plan reached");
  expect(awayLines()).toBe(1);
  await act(async () =>
    container.querySelector<HTMLElement>('button[aria-label="Mark on studio"]')?.click(),
  );
  await settle();
  expect(block("studio")?.querySelector("output")?.textContent).toBe("studio isn't reachable.");
});

test("back, it reads on over its new connection: never a moment without it, nothing mounted anew, then its new value, its work held on screen there again", async () => {
  const { studio } = await boardOnTheMac();
  await goneAway(studio);
  const shown: string[] = [];
  const watching = new MutationObserver(() => shown.push(text(".entries") ?? "gone"));
  watching.observe(container, { subtree: true, childList: true, characterData: true });
  const again = studioSocket("Studio plan, done");
  await backOver(again);
  await settle();
  watching.disconnect();
  expect(text(".entries")).toBe("mac: Mac plan | studio: Studio plan, done");
  expect(block("studio")?.querySelector("p")?.textContent).toBe("Studio plan, done reached");
  expect(awayLines()).toBe(0);
  expect(text(".unreached")).toBe("");
  expect(shown.every((each) => each.includes("studio: Studio plan"))).toBe(true);
  expect(mounted).toEqual(["mac", "studio"]);
  // Followed once there, and said to be on screen over the new socket.
  expect(again.watched).toEqual(["items"]);
  expect(again.seen.at(-1)).toEqual(["board"]);
});

test("dropped and back before the page draws between, its acts reach it over its new connection", async () => {
  const { studio } = await boardOnTheMac();
  const again = studioSocket("Studio plan, done");
  await act(async () => {
    studio.retire();
    registry?.update(connectionsAtom, ({ here }) => connections(here, [again.connection]));
  });
  await settle();
  expect(text(".entries")).toBe("mac: Mac plan | studio: Studio plan, done");
  expect(again.seen.at(-1)).toEqual(["board"]);
});

test("cleared from this device while away, it keeps no entry; back, it has one again", async () => {
  const { kept } = keeping();
  await kept.load();
  const { studio } = await boardOnTheMac(kept);
  await goneAway(studio);
  await settle();
  expect(text(".entries")).toBe("mac: Mac plan | studio: Studio plan");
  await act(async () => kept.clear([STUDIO]));
  await settle();
  expect(text(".entries")).toBe("mac: Mac plan");
  await backOver(studioSocket("Studio plan, done"));
  await settle();
  expect(text(".entries")).toBe("mac: Mac plan | studio: Studio plan, done");
});

test.each([["outdated"], ["another"], ["unpaired"]] as const)(
  "away and standing %s, it keeps no entry",
  async (kind) => {
    const { studio } = await boardOnTheMac();
    await goneAway(studio, { kind });
    await settle();
    expect(text(".entries")).toBe("mac: Mac plan");
    expect(block("studio")).toBeNull();
  },
);

test.each([
  ["removed", []],
  ["turned off here", [{ ...STUDIO_ROW, off: true as const }]],
] as const)("a computer away, then %s, keeps no entry", async (_how, computers) => {
  const { studio, roster } = await boardOnTheMac();
  await goneAway(studio);
  await settle();
  expect(text(".entries")).toBe("mac: Mac plan | studio: Studio plan");
  await roster([...computers]);
  await settle();
  expect(text(".entries")).toBe("mac: Mac plan");
  expect(block("studio")).toBeNull();
});

test("its own word, as its release was asked, that it no longer lets this one in takes the connection kept away, and its entry", async () => {
  const { studio } = await boardOnTheMac();
  await goneAway(studio);
  await settle();
  expect(text(".entries")).toBe("mac: Mac plan | studio: Studio plan");
  let said: boolean | undefined;
  const away = () => registry?.get(connectionsAtom).all.map(({ computer: { id } }) => id);
  await act(async () => {
    // Any other failure leaves it as it was.
    if (registry) behindFailed(registry, STUDIO, ipcFailure("COMPUTER_UNREACHABLE"));
  });
  expect(away()).toEqual([HERE, STUDIO]);
  await act(async () => {
    if (registry) said = behindFailed(registry, STUDIO, ipcFailure("COMPUTER_UNPAIRED"));
  });
  await settle();
  expect(said).toBe(true);
  expect(away()).toEqual([HERE]);
  expect(text(".entries")).toBe("mac: Mac plan");
});
