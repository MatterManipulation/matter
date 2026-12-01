// @vitest-environment jsdom
// A window moved to a computer that is away, by a row of that computer's: it
// draws what was read there, as a window already there does; where the place
// reads what never was, it says when it opens and goes back to where it was.
// Never that the quark is starting, on a computer that is off.
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Schema from "effect/Schema";
import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { ComputersView, Standing } from "../src/contract/computers.ts";
import { MatterWorkspace } from "../src/renderer/App.tsx";
import { deviceOf } from "../src/renderer/bridges.ts";
import { type Connection, connections, ownConnection } from "../src/renderer/connections.ts";
import { notSent } from "../src/renderer/reach.ts";
import { factsAtom } from "../src/renderer/shell/computers.ts";
import { connectionsAtom, ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { windowAreaAtom } from "../src/renderer/use-window-area.ts";
import { shownOn, started } from "../src/renderer/window-area.ts";
import type { QuarkUiModule } from "../src/sdk/contracts.ts";
import { defineService } from "../src/sdk/service.ts";
import { defineUi, type PlaceProps } from "../src/sdk/ui.ts";
import { On, useEverywhere, useNavigate } from "../src/sdk/window/everywhere.tsx";
import { useLive } from "../src/sdk/window/hooks.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { computer, reached, STUDIO, views } from "./spans-fixture.tsx";
import { HERE, quarkWindow } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLCanvasElement.prototype.getContext = (() => null) as HTMLCanvasElement["getContext"];

const Item = Schema.Struct({ id: Schema.String, title: Schema.String });
/** Its list, and a state only an item's place reads, above its list. */
const items = defineService("items", { items: Schema.Array(Item), marks: Schema.Null });

function Row({ item }: { item: typeof Item.Type }) {
  const navigate = useNavigate<typeof views>();
  return (
    <button type="button" onClick={() => navigate("item", { id: item.id })}>
      {item.title}
    </button>
  );
}
function List() {
  return (
    <nav>
      {useEverywhere(items.items).flatMap(({ on, read }) =>
        read.state === "ready"
          ? read.value.map((item) => (
              <On key={`${on}/${item.id}`} on={on}>
                <Row item={item} />
              </On>
            ))
          : [],
      )}
    </nav>
  );
}
function ItemPlace({ params }: PlaceProps<typeof views, "item">) {
  const listed = useLive(items.items);
  useLive(items.marks);
  return (
    <>
      <List />
      <h1>{listed.find((item) => item.id === params.id)?.title}</h1>
    </>
  );
}
const code: QuarkUiModule = {
  default: defineUi({ views, components: { home: List, item: ItemPlace } }),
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
    changed: there.changed,
    retire: () => Object.assign(there.matter, { call: away, watch: away, state: away, seen: away }),
  };
}

/** Board's window on the Mac, with the Studio reached. */
async function boardOnTheMac() {
  let listed: ComputersView = { ok: true, computers: [STUDIO_ROW] };
  const listeners = new Set<(view: ComputersView) => void>();
  const mac = computer(
    HERE,
    "mac",
    [
      { id: "i0", title: "Mac plan" },
      { id: "i1", title: "Mac notes" },
    ],
    undefined,
    {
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
    },
  );
  const studio = studioSocket("Studio plan");
  const device = deviceOf(mac.matter, mac.agent);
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

/** Board's window, as the person reads it. */
const board = () => container.querySelector<HTMLElement>(".quark-window");
const heading = () => board()?.querySelector("h1")?.textContent;
const press = async (words: string) => {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent === words,
  );
  if (!found) throw new Error(`No ${words} to press`);
  await act(async () => found.click());
  await settle();
};
const visible = (words: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("nav button")].some(
    (each) => each.textContent === words && !each.closest('[style*="display: none"]'),
  );
const OPENS = "Opens when studio is back.";

test("a row of an away computer whose place was never read there says when it opens, never that the quark starts, and Back goes to where the window was, whose rows work", async () => {
  const { studio } = await boardOnTheMac();
  await press("Mac plan");
  expect(heading()).toBe("Mac plan");
  await goneAway(studio);
  await settle();
  await press("Studio plan");
  expect(container.textContent).not.toContain("Starting Board");
  expect(board()?.textContent).toContain(OPENS);
  expect(visible("Mac plan")).toBe(false);
  await press("Back");
  expect(container.textContent).not.toContain(OPENS);
  expect(heading()).toBe("Mac plan");
  expect(visible("Studio plan")).toBe(true);
  await press("Mac notes");
  expect(heading()).toBe("Mac notes");
});

test("a row of an away computer whose place was read there before draws it as last read, and a row of the computer before goes back", async () => {
  const { studio } = await boardOnTheMac();
  await press("Studio plan");
  expect(heading()).toBe("Studio plan");
  await press("Mac plan");
  await goneAway(studio);
  await settle();
  await press("Studio plan");
  expect(heading()).toBe("Studio plan");
  expect(container.textContent).not.toContain(OPENS);
  await press("Mac plan");
  expect(heading()).toBe("Mac plan");
});

test("left there, it opens by itself once the computer is back", async () => {
  const { studio } = await boardOnTheMac();
  await goneAway(studio);
  await settle();
  await press("Studio plan");
  expect(board()?.textContent).toContain(OPENS);
  await backOver(studioSocket("Studio plan, done"));
  await settle();
  expect(heading()).toBe("Studio plan, done");
  expect(container.textContent).not.toContain(OPENS);
});

test("the system's Back goes to where the window was", async () => {
  const { studio } = await boardOnTheMac();
  await goneAway(studio);
  await settle();
  await press("Studio plan");
  expect(board()?.textContent).toContain(OPENS);
  let took = false;
  await act(async () => {
    took = window.matterBack?.() ?? false;
  });
  await settle();
  expect(took).toBe(true);
  expect(visible("Mac plan")).toBe(true);
  expect(container.textContent).not.toContain(OPENS);
});

test("a window already there, gone away, back from another of its places it never read", async () => {
  const { studio } = await boardOnTheMac();
  // Its home is drawn there: the list, and nothing of an item's place.
  await act(async () =>
    registry?.update(windowAreaAtom, (area) => shownOn(area, "quark:board", STUDIO)),
  );
  await settle();
  await goneAway(studio);
  await settle();
  expect(visible("Studio plan")).toBe(true);
  await press("Studio plan");
  expect(board()?.textContent).toContain(OPENS);
  await press("Back");
  expect(visible("Studio plan")).toBe(true);
  expect(heading()).toBeUndefined();
});

test("its quark stopping there as its computer went, its row says the same, with the way back", async () => {
  const { studio } = await boardOnTheMac();
  await act(async () => studio.changed({ status: "stopping" }));
  await goneAway(studio);
  await settle();
  await act(async () =>
    registry?.update(windowAreaAtom, (area) => shownOn(area, "quark:board", STUDIO)),
  );
  await settle();
  expect(container.textContent).not.toContain("Starting Board");
  expect(board()?.textContent).toContain(OPENS);
  await press("Back");
  expect(visible("Mac plan")).toBe(true);
});
