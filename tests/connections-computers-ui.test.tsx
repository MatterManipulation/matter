// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type {
  Computer,
  ComputersView,
  FoundView,
  ReachedComputer,
  Standing,
} from "../src/contract/computers.ts";
import { AwayWindow } from "../src/renderer/AwayWindow.tsx";
import type { Roster } from "../src/renderer/bridges.ts";
import type { Connections } from "../src/renderer/connections.ts";
import {
  addAskedAtom,
  factsAtom,
  ownNameAtom,
  reachersAtom,
} from "../src/renderer/shell/computers.ts";
import { connectionsAtom, ShellAtoms, shellValues } from "../src/renderer/shell/registry.tsx";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import type { DevicesReach, DevicesView, PairedDevice } from "../src/sdk/devices.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { keptDraft } from "../src/ui/conversation/kept-drafts.ts";
import { outboxOf, waitingOn } from "../src/ui/conversation/outbox.ts";
import { forgetConversations } from "../src/ui/conversation/per-conversation.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { reached } from "./computer-facts.ts";
import {
  ALLOW,
  accessIn,
  cardNames,
  cardOf,
  choose,
  connectionsPage,
  connectOf,
  fromMenu,
  isConnected,
  lineOf,
  moreOf,
  offered,
  pressConnect,
  REVOKE,
  saysItOpens,
} from "./connections-page.tsx";
import { HERE } from "./window-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STUDIO: ReachedComputer = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  origin: "https://studio.example.ts.net:4000",
};
const MINI: ReachedComputer = {
  ...STUDIO,
  id: "00000000-0000-4000-8000-0000000000bb",
  name: "mini",
};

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

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent === name);
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}`);
    found.click();
  });
const type = (label: string, text: string) =>
  act(async () => {
    const field = [...document.querySelectorAll("label")].find((each) => each.textContent === label)
      ?.control as HTMLInputElement | undefined;
    if (!field) throw new Error(`No field ${label}`);
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });

/** The page's cards, by their titles, in order. */
const sections = () =>
  [...container.querySelectorAll("section")].map((each) => each.getAttribute("aria-label"));
/** The first row of the card titled `title`, as a person reads it. */
const firstRow = (title: string) =>
  [...container.querySelectorAll("section")]
    .find((each) => each.getAttribute("aria-label") === title)
    ?.querySelector("fieldset")?.textContent;
/** Opens a card's menu and chooses Remove. */
const removeOf = async (name: string) => {
  await moreOf(name);
  await choose("Remove");
};

/** Settings → Connections over `computers`, each computer where `reaching` says. */
async function page(computers: DesktopBridge["computers"]) {
  const bridge = desktopBridge({ computers });
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={bridge}
        starting={[
          [
            factsAtom,
            reached({
              [STUDIO.id]: { kind: "connected" },
              [MINI.id]: { kind: "unreachable" },
            }),
          ],
        ]}
      >
        {connectionsPage(bridge)}
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
}

test("this computer comes first, then each computer added here with its name, where it stands, and Remove, which asks first", async () => {
  const removed: string[] = [];
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [STUDIO, MINI] }),
    remove: async (id) => {
      removed.push(id);
      return { there: "unpaired" };
    },
  });
  expect(sections()).toEqual(["This computer", "Computers", "Phones"]);
  expect(firstRow("This computer")).toBe("computerRename");
  expect(cardNames()).toEqual(["studio", "mini"]);
  expect(lineOf("studio")).toBe("Connected");
  expect(lineOf("mini")).toBe("Not reachable. Check Matter on mini and Tailscale on both.");
  // Remove is in the card's More, under its divider.
  const removeMini = () => removeOf("mini");
  await removeMini();
  const dialog = () => document.querySelector('[role="dialog"]');
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Remove mini?");
  expect(dialog()?.textContent).toContain(
    "mini's windows close. Adding mini again needs approval on mini.",
  );
  // Cancel has the keyboard, and only Remove is filled.
  expect(document.activeElement?.textContent).toBe("Cancel");
  expect(removed).toEqual([]);
  await press("Cancel");
  expect(dialog()).toBeNull();
  expect(removed).toEqual([]);
  await removeMini();
  await act(async () => dialog()?.querySelector<HTMLElement>(".matter-confirm-action")?.click());
  expect(removed).toEqual([MINI.id]);
  expect(dialog()).toBeNull();
});

test("this computer's name changes in place, kept on Enter, and the page's own computer takes it at once: the row says it on leaving and coming back, with no reload; an empty one keeps the old", async () => {
  const asked: string[] = [];
  const hearing = new Set<(computer: Computer) => void>();
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [] }),
      // As the server does: kept, then told to every connection.
      rename: async (name) => {
        asked.push(name);
        const renamed = { id: bridge.computer.id, name, icon: "desktop" as const };
        for (const listener of hearing) listener(renamed);
        return renamed;
      },
    },
    onComputer: (listener) => {
      hearing.add(listener);
      return () => hearing.delete(listener);
    },
  });
  /** Settings → Connections, or another Settings page in its place. */
  const draw = (shown: boolean) =>
    act(async () =>
      root.render(
        <ShellAtoms bridge={bridge}>
          <OwnName />
          {shown && connectionsPage(bridge)}
        </ShellAtoms>,
      ),
    );
  await draw(true);
  const field = () =>
    container.querySelector<HTMLInputElement>('input[aria-label="This computer\'s name"]');
  const enter = () =>
    act(async () => {
      field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  const typeName = (text: string) =>
    act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(field(), text);
      field()?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const ownRow = () => firstRow("This computer");
  expect(ownRow()).toBe("computerRename");
  await press("Rename");
  expect(document.activeElement).toBe(field());
  await typeName("   ");
  await enter();
  expect(asked).toEqual([]);
  expect(field()).toBeNull();
  await press("Rename");
  await typeName(" Tower ");
  await enter();
  expect(asked).toEqual(["Tower"]);
  expect(ownRow()).toBe("TowerRename");
  await draw(false);
  await draw(true);
  expect(ownRow()).toBe("TowerRename");
});

/** What App mounts on every page: its own computer named as it is renamed. */
function OwnName() {
  const registry = useContext(RegistryContext);
  useEffect(() => registry.mount(ownNameAtom), [registry]);
  return null;
}

test("adding takes the other computer's link, shows the code it sends to compare, and closes once paired", async () => {
  const asked: { link: string; code: string }[] = [];
  let paired: (computer: ReachedComputer) => void = () => {};
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [] }),
    add: (link, code) => {
      asked.push({ link, code });
      return new Promise((resolve) => (paired = resolve));
    },
  });
  expect(container.textContent).toContain("No other computers yet.");
  await press("Add a computer");
  // Its words say what must be on there first.
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("with Remote access on");
  expect(button("Add")?.disabled).toBe(true);
  await type("Pairing link", " https://studio.example.ts.net:4000/pair#token ");
  await press("Add");
  expect(asked).toEqual([
    {
      link: "https://studio.example.ts.net:4000/pair#token",
      code: expect.stringMatching(/^\d{4}$/),
    },
  ]);
  // The code the other computer's card shows, to compare.
  expect(document.querySelector('[aria-label="Code"]')?.textContent).toBe(asked[0]?.code);
  await act(async () => paired(STUDIO));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("Add a computer lists the person's own computers found on their Tailscale network, each asked with no link by Add, showing the code; the link's field stays under them", async () => {
  const knocked: { peer: string; code: string; ask: string | null }[] = [];
  const signals: AbortSignal[] = [];
  let tell: (view: FoundView) => void = () => {};
  let answer: (computer: ReachedComputer) => void = () => {};
  let fail: (cause: unknown) => void = () => {};
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [] }),
    found: async () => ({ kind: "looking" }),
    onFound: (listener) => {
      tell = listener;
      return () => {};
    },
    knock: (peer, code, ask, expects, signal) => {
      knocked.push({ peer, code, ask, ...(expects === null ? {} : { expects }) });
      signals.push(signal);
      return new Promise((resolve, reject) => {
        answer = resolve;
        fail = reject;
      });
    },
  });
  await press("Add a computer");
  expect(dialog()?.textContent).toContain("On your Tailscale network");
  expect(dialog()?.textContent).toContain("Looking for your computers");
  // None found: one quiet line, and the link's field with its words.
  await act(async () => tell({ kind: "found", computers: [] }));
  /** Where each of `words` is in the sheet's text, in order of reading. */
  const order = (...words: string[]) =>
    words.map((each) => dialog()?.textContent?.indexOf(each) ?? -1);
  const ascending = (at: number[]) =>
    at.every((each, i) => each >= 0 && (i === 0 || each > (at[i - 1] ?? 0)));
  // The paste comes after the list, as the other way: its heading, its words, its box.
  expect(
    ascending(
      order(
        "On your Tailscale network",
        "No other computer there runs Matter now.",
        "Or paste a pairing link",
        "press Pair a phone and copy its link",
        "Pairing link",
      ),
    ),
  ).toBe(true);
  // Tailscale signed out here: its own words, never "none", and the paste still there.
  await act(async () =>
    tell({
      kind: "failed",
      problem: { code: "TAILSCALE_OFF", message: "Open Tailscale on this computer and sign in." },
    }),
  );
  expect(dialog()?.textContent).toContain("Open Tailscale on this computer and sign in.");
  expect(dialog()?.textContent).not.toContain("No other computer there runs Matter now.");
  expect(dialog()?.textContent).toContain("Or paste a pairing link");
  await act(async () =>
    tell({ kind: "found", computers: [{ name: "tower", peer: "tower.example.ts.net" }] }),
  );
  expect(dialog()?.textContent).not.toContain("No other computer there runs Matter now.");
  expect(
    ascending(order("tower", "Or paste a pairing link", "press Pair a phone", "Pairing link")),
  ).toBe(true);
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Add tower"]')?.click());
  const first = knocked[0]?.code ?? "";
  expect(knocked).toEqual([
    { peer: "tower.example.ts.net", code: expect.stringMatching(/^\d{4}$/), ask: null },
  ]);
  expect(dialog()?.querySelector('[aria-label="Code"]')?.textContent).toBe(first);
  expect(dialog()?.textContent).toContain(
    `Check that tower shows ${first}, then press Allow there.`,
  );

  // Nobody answered there in two minutes: said, with when it may be asked
  // again; Try again waits that minute, then asks anew.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  await act(async () =>
    fail({
      [IPC_FAILURE]: true,
      code: "COMPUTER_KNOCK_UNANSWERED",
      message: "tower didn't answer in two minutes.",
      guidance: "You can ask it again in a minute.",
    }),
  );
  expect(dialog()?.textContent).toContain(
    "tower didn't answer in two minutes. You can ask it again in a minute.",
  );
  expect(button("Try again")?.disabled).toBe(true);
  await act(async () => {
    vi.advanceTimersByTime(59_000);
  });
  expect(button("Try again")?.disabled).toBe(true);
  await act(async () => {
    vi.advanceTimersByTime(1_000);
  });
  expect(button("Try again")?.disabled).toBe(false);
  vi.useRealTimers();
  await press("Try again");
  expect(knocked).toHaveLength(2);
  // Refused there: back to the list, saying so.
  await act(async () =>
    fail({
      [IPC_FAILURE]: true,
      code: "COMPUTER_KNOCK_REFUSED",
      message: "tower didn't let this computer in.",
    }),
  );
  expect(dialog()?.textContent).toContain("tower didn't let this computer in.");
  expect(button("Try again")).toBeUndefined();
  // Cancel stops waiting; allowed, the sheet closes.
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Add tower"]')?.click());
  await press("Cancel");
  expect(signals[2]?.aborted).toBe(true);
  expect(dialog()).toBeNull();
  await press("Add a computer");
  await act(async () =>
    tell({ kind: "found", computers: [{ name: "tower", peer: "tower.example.ts.net" }] }),
  );
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Add tower"]')?.click());
  await act(async () => answer(STUDIO));
  expect(dialog()).toBeNull();
});

test("Pair again is its card's, its Connect: its sheet names that computer and asks for its link alone, and an agent's ask doesn't take it", async () => {
  const asked: { link: string; ask: string | null; pairs: string | null }[] = [];
  const told: string[] = [];
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO, MINI] }),
      add: (link, _code, ask, pairs) => {
        asked.push({ link, ask, pairs });
        return new Promise(() => {});
      },
      addDeclined: async (ask, why) => void told.push(`declined ${ask} ${why}`),
    },
  });
  const registry = AtomRegistry.make({
    initialValues: [
      ...shellValues(bridge),
      [factsAtom, reached({ [STUDIO.id]: { kind: "unpaired" }, [MINI.id]: { kind: "connected" } })],
    ],
  });
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        {connectionsPage(bridge)}
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => {});
  // Unpaired there, it reads Connect until paired again.
  expect(isConnected("studio")).toBe(false);
  await pressConnect("studio");
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Pair studio again");
  // An agent's ask meanwhile: the person is pairing studio already.
  await act(async () => registry.set(addAskedAtom, { ask: ASK_A, live: true }));
  expect(told).toEqual([`declined ${ASK_A} busy`]);
  await type("Pairing link", "https://mini.example.ts.net:4000/pair#token");
  await press("Pair");
  expect(asked).toEqual([
    { link: "https://mini.example.ts.net:4000/pair#token", ask: null, pairs: STUDIO.id },
  ]);
});

test("a link that fails says what to do and keeps the link for another try; Cancel stops waiting", async () => {
  const signals: AbortSignal[] = [];
  let tries = 0;
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [] }),
    add: async (_link, _code, _ask, _pairs, signal) => {
      signals.push(signal);
      tries += 1;
      if (tries === 1)
        throw {
          [IPC_FAILURE]: true,
          code: "COMPUTER_LINK_REFUSED",
          message: "That link no longer works, or the other computer refused this one.",
          guidance: "Make a new link there, then add it again.",
        };
      return new Promise(() => {});
    },
  });
  await press("Add a computer");
  await type("Pairing link", "https://studio.example.ts.net:4000/pair#old");
  await press("Add");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    "That link no longer works, or the other computer refused this one.",
  );
  const field = document.querySelector<HTMLInputElement>(".computers-form input");
  expect(field?.value).toBe("https://studio.example.ts.net:4000/pair#old");
  // The field has the keyboard again: a paste lands in it, Escape closes from it.
  expect(document.activeElement).toBe(field);
  await press("Add");
  await press("Cancel");
  expect(signals[1]?.aborted).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("a word that isn't a link is said once, and the field keeps the keyboard: Escape there closes the sheet", async () => {
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [] }),
    add: async () => {
      throw {
        [IPC_FAILURE]: true,
        code: "COMPUTER_LINK_UNREADABLE",
        message: "That isn't a pairing link.",
      };
    },
  });
  await press("Add a computer");
  await type("Pairing link", "hello");
  await press("Add");
  const sheet = () => document.querySelector('[role="dialog"]');
  // The paste's heading, the field's label and the failure: no second
  // sentence of where links come from.
  expect(sheet()?.textContent?.match(/pairing link/gi)).toHaveLength(3);
  expect(sheet()?.textContent).toContain("That isn't a pairing link.");
  const field = document.querySelector<HTMLInputElement>(".computers-form input");
  expect(document.activeElement).toBe(field);
  await act(async () => {
    field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(sheet()).toBeNull();
});

test("leaving Settings while Add a computer waits ends the wait: a yes given later adds nothing", async () => {
  const signals: AbortSignal[] = [];
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [] }),
    add: (_link, _code, _ask, _pairs, signal) => {
      signals.push(signal);
      return new Promise(() => {});
    },
  });
  await press("Add a computer");
  await type("Pairing link", "https://studio.example.ts.net:4000/pair#token");
  await press("Add");
  expect(signals[0]?.aborted).toBe(false);
  await act(async () => root.render(null));
  expect(signals[0]?.aborted).toBe(true);
});

test("a window of a computer of another build says it needs an update; one asleep, that it isn't reachable; each with what to check", async () => {
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO, MINI] }),
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={bridge}
        starting={[
          [
            factsAtom,
            reached({
              [STUDIO.id]: { kind: "outdated" },
              [MINI.id]: { kind: "unreachable" },
            }),
          ],
        ]}
      >
        <AwayWindow computer={STUDIO.id} />
        <AwayWindow computer={MINI.id} />
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(container.textContent).toBe(
    "studio needs an update.Update Matter on studio or here, so both run the same version.mini isn't reachable.Check Matter there and Tailscale on both.",
  );
});

test("a computer that no longer lets this one in says what to do, and is tried again as its row changes, as when it is paired again", async () => {
  const listeners = new Set<(view: ComputersView) => void>();
  let tickets = 0;
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ticket: async () => {
        tickets += 1;
        // Ended there the first time; asked again, it is still working it out.
        if (tickets === 1)
          throw { [IPC_FAILURE]: true, code: "COMPUTER_UNPAIRED", message: "Ended there" };
        return new Promise(() => {});
      },
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  const release = registry.mount(reachersAtom);
  onTestFinished(release);
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        {connectionsPage(bridge)}
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => {});
  expect(lineOf("studio")).toBe(
    "No longer lets this computer in. Pair studio again in Settings → Connections.",
  );
  expect(isConnected("studio")).toBe(false);
  expect(tickets).toBe(1);
  // Paired again from its card: the list is told, and the stopped loop starts afresh.
  await act(async () => {
    for (const listener of listeners) listener({ ok: true, computers: [STUDIO] });
  });
  expect(tickets).toBe(2);
});

const ASK_A = "00000000-0000-4000-8000-00000000a5c1";
const ASK_B = "00000000-0000-4000-8000-00000000a5c2";
const ASKED = "An agent asked you to add a computer.";

/** Settings → Connections with no computer added, an agent's asks set by the
 * test as the window hears them, and what the page tells its server, in order. */
async function asking() {
  const told: string[] = [];
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [] }),
      add: (_link, _code, ask) => {
        told.push(`add ${ask}`);
        return new Promise(() => {});
      },
      addShown: async (ask) => void told.push(`shown ${ask}`),
      addClosed: async (ask) => void told.push(`closed ${ask}`),
      addDeclined: async (ask, why) => void told.push(`declined ${ask} ${why}`),
    },
  });
  const registry = AtomRegistry.make({ initialValues: shellValues(bridge) });
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={registry}>
        {connectionsPage(bridge)}
      </RegistryContext.Provider>,
    ),
  );
  return {
    told,
    registry,
    ask: (ask: string, live = true) => act(async () => registry.set(addAskedAtom, { ask, live })),
  };
}
const dialog = () => document.querySelector('[role="dialog"]');

test("an agent's ask opens the page's own Add a computer, saying an agent asked through the code's step, and only its sheet names it; closing it ends that ask", async () => {
  const page = await asking();
  await page.ask(ASK_A);
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Add a computer");
  expect(dialog()?.textContent).toContain(ASKED);
  await type("Pairing link", "https://studio.example.ts.net:4000/pair#token");
  await press("Add");
  // Comparing the code, it still says an agent asked.
  expect(dialog()?.querySelector("output")?.textContent).toMatch(/^[0-9]{4}$/);
  expect(dialog()?.textContent).toContain(ASKED);
  await press("Cancel");
  expect(dialog()).toBeNull();
  expect(page.told).toEqual([`shown null`, `shown ${ASK_A}`, `add ${ASK_A}`, `closed ${ASK_A}`]);
  expect(page.registry.get(addAskedAtom)).toBeUndefined();
});

test("the person's own sheet takes an ask while nothing is typed in it; one typed in, or comparing a code, stays theirs and tells the ask the person is adding one already", async () => {
  const page = await asking();
  await press("Add a computer");
  expect(dialog()?.textContent).not.toContain(ASKED);
  await page.ask(ASK_A);
  expect(dialog()?.textContent).toContain(ASKED);
  await press("Cancel");

  await press("Add a computer");
  await type("Pairing link", "https://studio.example.ts.net:4000/pair#mine");
  await page.ask(ASK_B);
  expect(dialog()?.textContent).not.toContain(ASKED);
  await press("Add");
  expect(page.told).toEqual([
    "shown null",
    `shown ${ASK_A}`,
    `closed ${ASK_A}`,
    "shown null",
    `declined ${ASK_B} busy`,
    // The person's own add names no ask.
    "add null",
  ]);
});

test("an ask ended unanswered closes its sheet while nothing is typed in it, and one typed in stays the person's own; leaving the page ends an ask as closing does", async () => {
  const page = await asking();
  await page.ask(ASK_A);
  await page.ask(ASK_A, false);
  expect(dialog()).toBeNull();

  await page.ask(ASK_B);
  await type("Pairing link", "https://studio.example.ts.net:4000/pair#token");
  await page.ask(ASK_B, false);
  expect(dialog()?.textContent).not.toContain(ASKED);
  expect(dialog()?.querySelector("input")?.value).toBe(
    "https://studio.example.ts.net:4000/pair#token",
  );
  await press("Add");
  await press("Cancel");

  await page.ask(ASK_A);
  await act(async () => root.render(null));
  expect(page.told).toEqual([
    "shown null",
    `shown ${ASK_A}`,
    `closed ${ASK_A}`,
    "shown null",
    `shown ${ASK_B}`,
    // Ended, its sheet is the person's: their add and close name no ask.
    "add null",
    "closed null",
    "shown null",
    `shown ${ASK_A}`,
    `closed ${ASK_A}`,
  ]);
  expect(page.registry.get(addAskedAtom)).toBeUndefined();
});

test("Remove says first what of the person's waits for that computer, and puts it back into its box, unsent, before removing", async () => {
  forgetConversations();
  outboxOf(MINI.id, { kind: "matter" }).add({
    message: { id: "w1", text: "Ship it" },
    at: 1,
    standing: { state: "waiting" },
  });
  const removed: string[] = [];
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [STUDIO, MINI] }),
    remove: async (id) => {
      removed.push(id);
      return { there: "unpaired" };
    },
  });
  // Remove is in the row's More.
  await removeOf("mini");
  const dialog = () => document.querySelector('[role="dialog"]');
  expect(dialog()?.textContent).toContain(
    "Its message waiting to send goes back into its box, not sent.",
  );
  await act(async () => dialog()?.querySelector<HTMLElement>(".matter-confirm-action")?.click());
  expect(removed).toEqual([MINI.id]);
  expect(keptDraft(MINI.id, { kind: "matter" }).text).toBe("Ship it");
  expect(waitingOn(MINI.id)).toBe(0);
  forgetConversations();
});

test("Remove that got no answer says whether it still lists this one isn't known, and where to look", async () => {
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [STUDIO, MINI] }),
    remove: async () => ({ there: "unconfirmed" }),
  });
  await removeOf("mini");
  await act(async () =>
    document
      .querySelector('[role="dialog"]')
      ?.querySelector<HTMLElement>(".matter-confirm-action")
      ?.click(),
  );
  expect(container.textContent).toContain(
    "mini didn't answer, so whether it still lists this computer in its Settings → Connections isn't known: look there.",
  );
});

test("a computer's row says the name its connection says now, as search and window heads do, before its record takes it; its Remove asks and reports by it", async () => {
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO, MINI] }),
      remove: async () => ({ there: "unconfirmed" }),
    },
  });
  const renamed = { ...STUDIO, name: "studio in the back room" } as unknown as Computer;
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={bridge}
        starting={[
          [
            factsAtom,
            reached({ [STUDIO.id]: { kind: "connected" }, [MINI.id]: { kind: "unreachable" } }),
          ],
          [
            connectionsAtom,
            {
              here: null,
              all: [
                {
                  computer: renamed,
                  matter: bridge,
                  agent: undefined,
                  base: `/computers/${STUDIO.id}`,
                  state: { kind: "live" },
                },
              ],
            } as unknown as Connections,
          ],
        ]}
      >
        {connectionsPage(bridge)}
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(cardNames()).toEqual(["studio in the back room", "mini"]);
  // One name, the one shown: Remove asks by it and says what came of it by it.
  await removeOf("studio in the back room");
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("Remove studio in the back room?");
  await act(async () => dialog?.querySelector<HTMLElement>(".matter-confirm-action")?.click());
  expect(container.textContent).toContain(
    "studio in the back room didn't answer, so whether it still lists this computer",
  );
});

test("Remove shows on its row at the press, with the waiting line and no act, whatever that computer says meanwhile, until it is over", async () => {
  let done: (removed: { there: "unpaired" }) => void = () => {};
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [STUDIO, MINI] }),
    remove: () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  });
  await removeOf("mini");
  await act(async () =>
    document
      .querySelector('[role="dialog"]')
      ?.querySelector<HTMLElement>(".matter-confirm-action")
      ?.click(),
  );
  // Not reachable before the press, with its switches and More: while it
  // goes, only that it is going, and nothing to press.
  expect(lineOf("mini")).toBe("Removing");
  expect(offered("mini")).toEqual([]);
  await act(async () => done({ there: "unpaired" }));
  // Over, it says where it stands again (the list here isn't told it went).
  expect(lineOf("mini")).toBe("Not reachable. Check Matter on mini and Tailscale on both.");
});

test("a Remove under way still shows on its row after the person leaves Computers and comes back, with nothing to press, until it is over", async () => {
  let done: (removed: { there: "unpaired" }) => void = () => {};
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO, MINI] }),
      remove: () =>
        new Promise((resolve) => {
          done = resolve;
        }),
    },
  });
  const shows = (page: boolean) =>
    act(async () =>
      root.render(
        <ShellAtoms
          bridge={bridge}
          starting={[
            [
              factsAtom,
              reached({ [STUDIO.id]: { kind: "connected" }, [MINI.id]: { kind: "unreachable" } }),
            ],
          ]}
        >
          {page && connectionsPage(bridge)}
        </ShellAtoms>,
      ),
    );
  await shows(true);
  await act(async () => {});
  await removeOf("mini");
  await act(async () =>
    document
      .querySelector('[role="dialog"]')
      ?.querySelector<HTMLElement>(".matter-confirm-action")
      ?.click(),
  );
  // Away from Computers while it goes, then back.
  await shows(false);
  await shows(true);
  await act(async () => {});
  expect(lineOf("mini")).toBe("Removing");
  expect(offered("mini")).toEqual([]);
  await act(async () => done({ there: "unpaired" }));
  // Over, it says where it stands again (the list here isn't told it went).
  expect(lineOf("mini")).toBe("Not reachable. Check Matter on mini and Tailscale on both.");
});

const DAY = 86_400_000;
const OFF_MINI: ReachedComputer = { ...MINI, off: true };
const GONE: ReachedComputer = {
  ...STUDIO,
  id: "00000000-0000-4000-8000-0000000000cc",
  name: "gone",
};
const OTHER: ReachedComputer = {
  ...STUDIO,
  id: "00000000-0000-4000-8000-0000000000dd",
  name: "other",
};
/** A computer only let in here: none of the roster's. */
const TOWER = "00000000-0000-4000-8000-0000000000ee";
const NAMES: Readonly<Record<string, string>> = {
  [STUDIO.id]: "studio",
  [MINI.id]: "mini",
  [GONE.id]: "gone",
  [OTHER.id]: "other",
  [TOWER]: "tower",
};
const paired = (id: string, fields: Partial<PairedDevice> = {}): PairedDevice => ({
  id,
  name: id,
  paired: Date.now(),
  connected: false,
  ...fields,
});
const PHONE = paired("iPhone, Safari", { from: "100.101.102.103", connected: true });
const confirm = () =>
  act(async () => dialog()?.querySelector<HTMLElement>(".matter-confirm-action")?.click());
/** The rows of the card titled `title`, as a person reads each. */
const rowsOf = (title: string) =>
  [
    ...([...container.querySelectorAll("section")]
      .find((each) => each.getAttribute("aria-label") === title)
      ?.querySelectorAll("fieldset") ?? []),
  ].map((row) => row.textContent);

/** The page's connections: its own computer's, through `bridge`, and
 * `other`'s, through the same bridge; a phone's, which has no own (`phone`),
 * `other`'s alone. */
const heldWith = (bridge: DesktopBridge, other: ReachedComputer, phone: boolean) => {
  const of = (computer: { id: string; name: string }) => ({
    computer,
    matter: bridge,
    agent: undefined,
    base: `/computers/${computer.id}`,
    state: { kind: "live" },
  });
  const here = of(bridge.computer);
  return (phone
    ? { here: null, all: [of(other)] }
    : { here, all: [here, of(other)] }) as unknown as Connections;
};

/** Settings → Connections in Matter's window (or with a phone's roster,
 * `phone`) over the roster's `records`, where `reaching` says, and the page's
 * computer's paired `devices`; every call it makes recorded, in order, by
 * names. `tell` changes the paired devices as the server tells them. */
async function connections({
  records = [],
  devices = [],
  reaching = {},
  helpers,
  reach,
  unreadable = false,
  phone = false,
  removing,
  at,
  on = null,
  letInFails = false,
}: {
  records?: readonly ReachedComputer[];
  devices?: readonly PairedDevice[];
  reaching?: Readonly<Record<string, Standing>>;
  helpers?: Readonly<Record<string, number>>;
  reach?: DevicesReach;
  unreadable?: boolean;
  phone?: boolean;
  /** Remove's answer, when the test holds it. */
  removing?: Promise<{ there: "unpaired" }>;
  /** Settings at another computer the page holds, by its ID, whose paired
   * devices are `devices`: the page's own computer is "computer". */
  at?: ReachedComputer;
  /** The paired device the page is on there, by its ID. */
  on?: string | null;
  /** Whether a computer handed this one's link fails to add it back. */
  letInFails?: boolean;
}) {
  const calls: string[] = [];
  const heard = new Set<(view: DevicesView) => void>();
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: records, ...(helpers ? { helpers } : {}) }),
      turn: async (id, on) => void calls.push(`turn ${NAMES[id]} ${on ? "on" : "off"}`),
      knock: (peer, code, _ask, expects) => {
        calls.push(`knock ${peer} ${code.length} ${expects === null ? "" : NAMES[expects]}`);
        return new Promise(() => {});
      },
      // The card's address is held now by whoever Tailscale says.
      knockAt: async (peer) => ({ peer: `held-${peer}.example.ts.net`, name: `held-${peer}` }),
      letIn: async (id) => {
        calls.push(`letIn ${NAMES[id]}`);
        if (letInFails)
          throw {
            [IPC_FAILURE]: true,
            code: "COMPUTER_LET_IN_FAILED",
            message: `${NAMES[id]} couldn't add this computer.`,
          };
      },
      remove: async (id) => {
        calls.push(`remove ${NAMES[id]}`);
        return removing ?? { there: "unpaired" };
      },
    },
    devices: {
      ...desktopBridge().devices,
      here: on,
      snapshot: async () =>
        unreadable
          ? { ok: false, problem: { message: "Matter couldn't read its devices." } }
          : { ok: true, devices },
      onChange: (listener) => {
        heard.add(listener);
        return () => heard.delete(listener);
      },
      ...(reach ? { reach: async () => reach } : {}),
      unpair: async (id) => void calls.push(`unpair ${id}`),
      rename: async (id, name) => void calls.push(`rename ${id} ${name}`),
      link: async () => {
        calls.push("link");
        return "https://computer.example.ts.net:4000/pair#token";
      },
    },
  });
  const roster: Roster | undefined = phone
    ? {
        kind: "pairing",
        snapshot: bridge.computers.snapshot,
        onChange: bridge.computers.onChange,
        remove: bridge.computers.remove,
        ticket: bridge.computers.ticket,
        pair: async () => void calls.push("pair"),
        refresh: async () => {},
      }
    : undefined;
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={bridge}
        starting={[
          [factsAtom, reached(reaching)],
          ...(at ? [[connectionsAtom, heldWith(bridge, at, phone)] as const] : []),
        ]}
      >
        {connectionsPage(bridge, { ...(roster ? { roster } : {}), ...(at ? { at: at.id } : {}) })}
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  return {
    calls,
    tell: (now: readonly PairedDevice[]) =>
      act(async () => {
        for (const listener of heard) listener({ ok: true, devices: now });
      }),
  };
}

test("a computer only added here says where it stands as its roster does, its host on its name's hover, reads Disconnect, isn't let in, and its menu holds Allow access, then Remove", async () => {
  await connections({ records: [STUDIO], reaching: { [STUDIO.id]: { kind: "connected" } } });
  expect(cardNames()).toEqual(["studio"]);
  expect(lineOf("studio")).toBe("Connected");
  expect(isConnected("studio")).toBe(true);
  expect(offered("studio")).toEqual(["Disconnect studio", "More for studio"]);
  expect(await moreOf("studio")).toEqual([[ALLOW, "Remove"]]);
});

test("a computer only let in here is named by its pairing, reads Not connected and Connect, is let in, and its menu holds Block, then Remove: it is renamed on that computer", async () => {
  const now = Date.now();
  const used = paired("tower-1", {
    name: "Matter on tower",
    computer: TOWER,
    paired: now - 10 * DAY,
    used: now - 3 * DAY,
  });
  const older = paired("tower-2", {
    name: "Matter on tower",
    computer: TOWER,
    paired: now - 20 * DAY,
  });
  const page = await connections({ devices: [older, used] });
  // Its pairing goes by "Matter on tower": the card says the computer's own name.
  expect(cardNames()).toEqual(["tower"]);
  expect(cardOf("tower")?.textContent?.startsWith("TOtower")).toBe(true);
  // Not opened from here, whatever its pairing here does.
  expect(lineOf("tower")).toBe("Not connected");
  expect(isConnected("tower")).toBe(false);
  // A computer let in isn't a phone.
  expect(rowsOf("Phones")).toEqual([]);
  expect(container.textContent).toContain("No phones yet.");
  await page.tell([older, { ...used, connected: true }]);
  expect(lineOf("tower")).toBe("Not connected");
  await page.tell([older, used]);
  expect(await moreOf("tower")).toEqual([[REVOKE, "Remove"]]);
});

test("a computer both added here and let in is one card: its roster's words, Disconnect, and Block, then Remove in its menu", async () => {
  await connections({
    records: [STUDIO],
    devices: [
      paired("studio-1", { name: "Matter on studio", computer: STUDIO.id, connected: true }),
    ],
    reaching: { [STUDIO.id]: { kind: "unreachable" } },
  });
  expect(cardNames()).toEqual(["studio"]);
  expect(lineOf("studio")).toBe("Not reachable. Check Matter on studio and Tailscale on both.");
  expect(isConnected("studio")).toBe(true);
  expect(await moreOf("studio")).toEqual([[REVOKE, "Remove"]]);
  expect(rowsOf("Phones")).toEqual([]);
});

test("a card says its computer can open this one while it is let in here, whatever its own line says, and nothing otherwise", async () => {
  const page = await connections({
    records: [STUDIO, MINI],
    devices: [
      paired("studio-1", { name: "Matter on studio", computer: STUDIO.id }),
      paired("tower-1", { name: "Matter on tower", computer: TOWER }),
    ],
    reaching: { [STUDIO.id]: { kind: "connected" }, [MINI.id]: { kind: "connected" } },
  });
  const says = () => cardNames().map((name) => [name, saysItOpens(name ?? "")]);
  expect(says()).toEqual([
    ["studio", true],
    ["mini", false],
    ["tower", true],
  ]);
  // Let in from its menu, then revoked: the line goes with its access.
  await page.tell([paired("mini-1", { name: "Matter on mini", computer: MINI.id })]);
  expect(says()).toEqual([
    ["studio", false],
    ["mini", true],
  ]);
});

test("in Matter's window, Disconnect turns the computer off here; Connect turns on one off here, pairs again one that no longer lets this one in or where another answers, and adds one only let in", async () => {
  const page = await connections({
    records: [STUDIO, OFF_MINI, GONE, OTHER],
    devices: [paired("tower-1", { name: "Matter on tower", computer: TOWER })],
    reaching: {
      [STUDIO.id]: { kind: "connected" },
      [GONE.id]: { kind: "unpaired" },
      [OTHER.id]: { kind: "another" },
    },
  });
  expect(lineOf("mini")).toBe("Not connected");
  // Its words say why Connect pairs again.
  expect(lineOf("gone")).toMatch(/^No longer lets this computer in\./);
  expect(cardNames().map((name) => [name, isConnected(name ?? "")])).toEqual([
    ["studio", true],
    ["mini", false],
    ["gone", false],
    ["other", false],
    ["tower", false],
  ]);
  await pressConnect("studio");
  await pressConnect("mini");
  expect(page.calls).toEqual(["turn studio off", "turn mini on"]);
  await pressConnect("gone");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Pair gone again");
  await press("Cancel");
  await pressConnect("other");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Pair other again");
  await press("Cancel");
  await pressConnect("tower");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Add a computer");
  // None of these turns: the sheet's pairing does.
  expect(page.calls).toEqual(["turn studio off", "turn mini on"]);
});

test("in Matter's window, Connect for a computer only let in asks, with no link, whoever holds its address now, named as Tailscale names it, for that card's computer alone", async () => {
  const page = await connections({
    devices: [paired("tower-1", { name: "Matter on tower", computer: TOWER, from: "100.70.0.2" })],
  });
  await pressConnect("tower");
  // At its name on the network now, for the Tower alone.
  expect(page.calls).toEqual(["knock held-100.70.0.2.example.ts.net 4 tower"]);
  const code = dialog()?.querySelector('[aria-label="Code"]')?.textContent ?? "";
  expect(code).toMatch(/^\d{4}$/);
  // Named as its card there will name it, not as this card kept it.
  expect(dialog()?.textContent).toContain(
    `Check that held-100.70.0.2 shows ${code}, then press Allow there.`,
  );
  // No list and no link: its own ask alone.
  expect(dialog()?.textContent).not.toContain("On your Tailscale network");
  expect(dialog()?.querySelector("input")).toBeNull();
});

test("with a phone's roster, Connect opens the app's pairing screen, and Disconnect asks Remove's question and removes the computer from the phone's roster alone", async () => {
  const page = await connections({
    phone: true,
    records: [STUDIO, GONE],
    devices: [
      paired("studio-1", { name: "Matter on studio", computer: STUDIO.id }),
      paired("tower-1", { name: "Matter on tower", computer: TOWER }),
    ],
    reaching: { [STUDIO.id]: { kind: "connected" }, [GONE.id]: { kind: "unpaired" } },
  });
  expect(container.querySelector('[aria-label="Computers"]')?.textContent).toContain(
    "Add a computer",
  );
  await pressConnect("tower");
  await pressConnect("gone");
  expect(page.calls).toEqual(["pair", "pair"]);
  expect(dialog()).toBeNull();
  await pressConnect("studio");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Remove studio?");
  expect(dialog()?.textContent).toContain(
    "studio's windows close. Pairing studio again needs a new code from studio.",
  );
  await confirm();
  // Its pairing at the page's computer stays: only the phone's roster lets it go.
  expect(page.calls).toEqual(["pair", "pair", "remove studio"]);
});

test("Revoke access asks today's question, then unpairs each of its pairings; Allow access for one opened from here hands that computer this one's link, with no sheet", async () => {
  const page = await connections({
    records: [STUDIO, MINI],
    devices: [
      paired("studio-1", { name: "Matter on studio", computer: STUDIO.id }),
      paired("studio-2", { name: "Matter on studio", computer: STUDIO.id }),
    ],
    reaching: { [STUDIO.id]: { kind: "connected" }, [MINI.id]: { kind: "connected" } },
  });
  await fromMenu("studio", REVOKE);
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Revoke studio's access?");
  expect(dialog()?.textContent).toContain(
    "studio can't open Matter on computer until paired again.",
  );
  await press("Cancel");
  expect(page.calls).toEqual([]);
  await fromMenu("studio", REVOKE);
  await confirm();
  expect(page.calls).toEqual(["unpair studio-1", "unpair studio-2"]);
  await fromMenu("mini", ALLOW);
  expect(page.calls).toEqual(["unpair studio-1", "unpair studio-2", "letIn mini"]);
  expect(dialog()).toBeNull();
});

test("where two computers have one name, what asks of one says its host too, or its ID where it has none; where none shares it, its name alone", async () => {
  const TWIN: ReachedComputer = {
    ...STUDIO,
    id: "00000000-0000-4000-8000-0000000000cc",
    origin: "https://studio-2.example.ts.net:4000",
  };
  const page = await connections({
    records: [STUDIO, TWIN, MINI],
    devices: [
      paired("twin-1", { name: "Matter on studio", computer: TWIN.id }),
      paired("mini-1", { name: "Matter on mini", computer: MINI.id }),
    ],
    reaching: { [STUDIO.id]: { kind: "connected" }, [TWIN.id]: { kind: "connected" } },
  });
  const title = () => dialog()?.querySelector("h2")?.textContent;
  await fromMenu("studio", REVOKE, 1);
  expect(title()).toBe("Revoke access for studio (studio-2.example.ts.net)?");
  await confirm();
  expect(page.calls).toEqual(["unpair twin-1"]);
  await fromMenu("studio", "Remove", 0);
  expect(title()).toBe("Remove studio (studio.example.ts.net)?");
  await press("Cancel");
  await fromMenu("mini", REVOKE);
  expect(title()).toBe("Revoke mini's access?");
});

test("two computers of one name only let in, one of no address, are told apart by its ID", async () => {
  const [one, other] = [
    "00000000-0000-4000-8000-0000000000dd",
    "00000000-0000-4000-8000-0000000000ee",
  ];
  await connections({
    devices: [
      paired("one", { name: "Matter on attic", computer: one, from: "100.64.0.7" }),
      paired("two", { name: "Matter on attic", computer: other }),
    ],
  });
  const title = () => dialog()?.querySelector("h2")?.textContent;
  await fromMenu("attic", REVOKE, 0);
  expect(title()).toBe("Revoke access for attic (100.64.0.7)?");
  await press("Cancel");
  await fromMenu("attic", REVOKE, 1);
  expect(title()).toBe(`Revoke access for attic (${other})?`);
});

test("Allow access that the computer couldn't act on says why, and its menu still offers it", async () => {
  const page = await connections({
    records: [MINI],
    reaching: { [MINI.id]: { kind: "connected" } },
    letInFails: true,
  });
  await fromMenu("mini", ALLOW);
  expect(page.calls).toEqual(["letIn mini"]);
  expect(container.textContent).toContain("mini couldn't add this computer.");
  expect(await accessIn("mini")).toBe(ALLOW);
  expect(dialog()).toBeNull();
});

test("Allow access and Pair a phone are unavailable while Remote access isn't on, nor while the paired devices can't be read", async () => {
  const pairPhone = () => button("Pair a phone");
  /** What the Phones card says of why Pair a phone is off. */
  const why = "Turn on Remote access to pair a phone.";
  const unavailable = `${ALLOW}Turn on Remote access first.`;
  await connections({ records: [MINI] });
  expect(await accessIn("mini")).toBe(ALLOW);
  expect(pairPhone()?.disabled).toBe(false);
  expect(container.textContent).not.toContain(why);
  await act(async () => root.unmount());
  root = createRoot(container);
  await connections({ records: [MINI], reach: { kind: "step", step: "install" } });
  expect(await accessIn("mini")).toBe(unavailable);
  expect(pairPhone()?.disabled).toBe(true);
  expect(container.textContent).toContain(why);
  await act(async () => root.unmount());
  root = createRoot(container);
  await connections({
    records: [MINI],
    reach: {
      kind: "command",
      address: "https://computer.example.ts.net",
      command: "tailscale serve",
    },
  });
  expect(pairPhone()?.disabled).toBe(true);
  expect(container.textContent).toContain(why);
  await act(async () => root.unmount());
  root = createRoot(container);
  await connections({ records: [MINI], unreadable: true });
  expect(await accessIn("mini")).toBe(unavailable);
  expect(pairPhone()?.disabled).toBe(true);
  expect(container.textContent).toContain("Matter couldn't read its devices.");
});

test("each phone is a row with its name, what it is now and where it came from, and Remove, which asks and unpairs it; Pair a phone shows its link", async () => {
  const now = Date.now();
  const ipad = paired("iPad", { paired: now - 10 * DAY, used: now - 3 * DAY });
  const page = await connections({ devices: [PHONE, ipad] });
  expect(rowsOf("Phones")).toEqual([
    "iPhone, SafariConnected · 100.101.102.103Remove",
    "iPadLast used 3 days agoRemove",
  ]);
  // Remove alone: no Rename, no Unpair all.
  const phones = container.querySelector('[aria-label="Phones"]');
  expect(
    [...(phones?.querySelectorAll("button") ?? [])].map(
      (each) => each.getAttribute("aria-label") ?? each.textContent,
    ),
  ).toEqual(["Pair a phone", "Remove iPhone, Safari", "Remove iPad"]);
  await act(async () =>
    container.querySelector<HTMLElement>('[aria-label="Remove iPhone, Safari"]')?.click(),
  );
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Remove iPhone, Safari?");
  await confirm();
  expect(page.calls).toEqual(["unpair iPhone, Safari"]);
  await press("Pair a phone");
  expect(page.calls).toEqual(["unpair iPhone, Safari", "link"]);
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Pair a phone");
});

test("with nothing paired or added, the page says so: no other computers in Matter's window, no computers on a phone, and no phones", async () => {
  await connections({});
  expect(container.textContent).toContain("No other computers yet.");
  expect(container.textContent).toContain("No phones yet.");
  expect(cardNames()).toEqual([]);
  await act(async () => root.unmount());
  root = createRoot(container);
  await connections({ phone: true });
  expect(container.textContent).toContain("No computers yet.");
  expect(container.textContent).not.toContain("No other computers yet.");
});

test("an old pairing that says no computer shows as a phone, and joins its computer's card once its device says it", async () => {
  const old = paired("studio-1", { name: "Matter on studio" });
  const page = await connections({
    records: [STUDIO],
    devices: [old],
    reaching: { [STUDIO.id]: { kind: "connected" } },
  });
  expect(rowsOf("Phones")).toEqual(["Matter on studioPaired todayRemove"]);
  expect(await accessIn("studio")).toBe(ALLOW);
  await page.tell([{ ...old, computer: STUDIO.id }]);
  expect(rowsOf("Phones")).toEqual([]);
  expect(container.textContent).toContain("No phones yet.");
  expect(cardNames()).toEqual(["studio"]);
  expect(await accessIn("studio")).toBe(REVOKE);
});

test("Remove of a computer only let in asks with the unpair line and unpairs each of its pairings, asking the roster nothing", async () => {
  const page = await connections({
    devices: [
      paired("tower-1", { name: "Matter on tower", computer: TOWER }),
      paired("tower-2", { name: "Matter on tower", computer: TOWER }),
    ],
  });
  await removeOf("tower");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Remove tower?");
  expect(dialog()?.textContent).toBe(
    "Remove tower?tower can't open Matter on computer until paired again.CancelRemove",
  );
  await confirm();
  expect(page.calls).toEqual(["unpair tower-1", "unpair tower-2"]);
});

test("Remove of a computer added here and let in asks with today's words and its helpers, then removes it from the roster and unpairs it here; under way its card says so and nothing can be turned", async () => {
  let done: (removed: { there: "unpaired" }) => void = () => {};
  const page = await connections({
    records: [STUDIO],
    devices: [paired("studio-1", { name: "Matter on studio", computer: STUDIO.id })],
    reaching: { [STUDIO.id]: { kind: "connected" } },
    helpers: { [STUDIO.id]: 2 },
    removing: new Promise((resolve) => {
      done = resolve;
    }),
  });
  await removeOf("studio");
  expect(dialog()?.textContent).toContain(
    "studio's windows close. Adding studio again needs approval on studio. 2 subagents this computer started work there, and are asked to stop first.",
  );
  await confirm();
  expect(page.calls).toEqual(["remove studio", "unpair studio-1"]);
  expect(lineOf("studio")).toBe("Removing");
  expect(saysItOpens("studio")).toBe(false);
  expect(offered("studio")).toEqual([]);
  expect(connectOf("studio")?.disabled).toBe(true);
  await act(async () => done({ there: "unpaired" }));
  expect(lineOf("studio")).toBe("Connected");
  expect(saysItOpens("studio")).toBe(true);
});

/** Ends the open name field with `key`. */
const endName = (label: string, key: "Enter" | "Escape") =>
  act(async () => {
    container
      .querySelector(`input[aria-label="${label}"]`)
      ?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });

test("this computer's Rename ended by Enter or Escape gives the keyboard back to its button", async () => {
  await page({
    ...desktopBridge().computers,
    snapshot: async () => ({ ok: true, computers: [] }),
  });
  for (const key of ["Enter", "Escape"] as const) {
    await press("Rename");
    await endName("This computer's name", key);
    expect(document.activeElement, key).toBe(button("Rename"));
  }
});

/** What was let in to studio: the Mac the person sits at, a computer paired
 * twice, and a phone. */
const LET_IN_THERE = [
  paired("own-1", { name: "Matter on computer", computer: HERE, connected: true }),
  paired("tower-1", { name: "Matter on tower", computer: TOWER, connected: true }),
  paired("tower-2", { name: "Matter on tower", computer: TOWER }),
  PHONE,
];
/** A Devices row's Remove, by its device's shown name. */
const removeRow = (name: string) =>
  act(async () => document.querySelector<HTMLElement>(`[aria-label="Remove ${name}"]`)?.click());

test("with Settings at another computer, the page is that computer's alone: its Remote access, named for it, and every device let into it, computers among them; no Computers, Connect or Allow access", async () => {
  await connections({
    at: STUDIO,
    on: "own-1",
    records: [STUDIO, MINI],
    devices: LET_IN_THERE,
    reaching: { [STUDIO.id]: { kind: "connected" }, [MINI.id]: { kind: "connected" } },
  });
  expect(sections()).toEqual(["studio", "Devices"]);
  expect(cardNames()).toEqual([]);
  expect(container.textContent).not.toContain("Add a computer");
  expect(firstRow("studio")).toContain("Use Matter on studio from your phone or another computer.");
  // The person's own computer says so, with no Remove: it would cut the page off.
  expect(rowsOf("Devices")).toEqual([
    "computerThis computer",
    "towerConnectedRemove",
    "iPhone, SafariConnected · 100.101.102.103Remove",
  ]);
  expect(button("Pair a phone")).toBeDefined();
});

test("with Settings at another computer, Remove of a computer let in there asks, by that computer's name, what ends, then unpairs each of its pairings there", async () => {
  const page = await connections({
    at: STUDIO,
    on: "own-1",
    records: [STUDIO],
    devices: LET_IN_THERE,
    reaching: { [STUDIO.id]: { kind: "connected" } },
  });
  await removeRow("tower");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Remove tower?");
  expect(dialog()?.textContent).toContain("tower can't open Matter on studio until paired again.");
  await press("Cancel");
  expect(page.calls).toEqual([]);
  await removeRow("tower");
  await confirm();
  expect(page.calls).toEqual(["unpair tower-1", "unpair tower-2"]);
});

test("another pairing that says the ID of the computer the person sits at is listed with Remove: only the one the page is on has none", async () => {
  const page = await connections({
    at: STUDIO,
    on: "own-1",
    devices: [
      paired("own-1", { name: "Matter on computer", computer: HERE, connected: true }),
      paired("claims-1", { name: "Matter on computer", computer: HERE }),
    ],
  });
  expect(rowsOf("Devices")).toEqual(["computerThis computer", "computerPaired todayRemove"]);
  await removeRow("computer");
  await confirm();
  expect(page.calls).toEqual(["unpair claims-1"]);
});

test("from a phone, the computers let into the computer Settings is at are listed and removed there, beside the phone's own roster; this phone's own row has Remove as any phone's", async () => {
  const page = await connections({
    phone: true,
    at: STUDIO,
    on: PHONE.id,
    records: [STUDIO],
    devices: LET_IN_THERE,
    reaching: { [STUDIO.id]: { kind: "connected" } },
  });
  expect(sections()).toEqual(["studio", "Computers", "Devices"]);
  expect(cardNames()).toEqual(["studio"]);
  expect(rowsOf("Devices")).toEqual([
    "computerConnectedRemove",
    "towerConnectedRemove",
    "iPhone, SafariThis device · 100.101.102.103Remove",
  ]);
  await removeRow("tower");
  expect(dialog()?.textContent).toContain("tower can't open Matter on studio until paired again.");
  await confirm();
  expect(page.calls).toEqual(["unpair tower-1", "unpair tower-2"]);
  await removeRow("iPhone, Safari");
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Remove iPhone, Safari?");
  expect(dialog()?.textContent).toContain("the next time it tries studio, or after seven days.");
  await confirm();
  expect(page.calls.at(-1)).toBe("unpair iPhone, Safari");
});

test("at the computer the person sits at, a computer let in is its card alone and a phone its row alone: nothing is listed twice", async () => {
  await connections({ records: [STUDIO], devices: LET_IN_THERE.slice(1) });
  expect(sections()).toEqual(["This computer", "Computers", "Phones"]);
  expect(cardNames()).toEqual(["studio", "tower"]);
  expect(rowsOf("Phones")).toEqual(["iPhone, SafariConnected · 100.101.102.103Remove"]);
});

test("Remove of a computer both added here and let in says it can no longer open this computer, and of one only added, nothing of it", async () => {
  await connections({
    records: [STUDIO, MINI],
    devices: [paired("studio-1", { name: "Matter on studio", computer: STUDIO.id })],
    reaching: { [STUDIO.id]: { kind: "connected" }, [MINI.id]: { kind: "connected" } },
  });
  await removeOf("studio");
  expect(dialog()?.textContent).toContain("studio can no longer open computer.");
  await press("Cancel");
  await removeOf("mini");
  expect(dialog()?.textContent).not.toContain("can no longer open");
});

test("with Settings at another computer, a phone's Remove question names that computer", async () => {
  await connections({ at: STUDIO, records: [STUDIO], devices: [PHONE] });
  await act(async () =>
    document.querySelector<HTMLElement>('[aria-label="Remove iPhone, Safari"]')?.click(),
  );
  expect(dialog()?.textContent).toContain("the next time it tries studio, or after seven days.");
});

test("Revoke access and Remove name both computers instead of saying here or this computer", async () => {
  await connections({
    records: [STUDIO],
    devices: [paired("studio-1", { name: "Matter on studio", computer: STUDIO.id })],
    reaching: { [STUDIO.id]: { kind: "connected" } },
  });
  await fromMenu("studio", REVOKE);
  expect(dialog()?.textContent).toContain(
    "studio can't open Matter on computer until paired again.",
  );
  await press("Cancel");
  await removeOf("studio");
  expect(dialog()?.textContent).toContain(
    "studio's windows close. Adding studio again needs approval on studio.",
  );
  expect(dialog()?.textContent).toContain("studio can no longer open computer.");
});
