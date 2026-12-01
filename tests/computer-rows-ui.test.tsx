// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import type {
  Behind,
  ComputersView,
  ReachedComputer,
  Standing,
} from "../src/contract/computers.ts";
import { AwayWindow } from "../src/renderer/AwayWindow.tsx";
import { type Act, actOf, present } from "../src/renderer/computer-presentation.ts";
import type { Connection } from "../src/renderer/connections.ts";
import { type ComputerFacts, factsAtom, reachersAtom } from "../src/renderer/shell/computers.ts";
import { ShellAtoms, shellValues } from "../src/renderer/shell/registry.tsx";
import type { ShownTry } from "../src/renderer/use-trying.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { WAIT_HELD_MS } from "../src/ui/shown-wait.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import {
  ALLOW,
  cardNames,
  cardOf,
  connectionsPage,
  isConnected,
  lineOf,
  moreOf,
  offered,
  pressConnect,
} from "./connections-page.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STUDIO: ReachedComputer = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  origin: "https://studio.example.ts.net:4000",
};
const HOST = "studio.example.ts.net";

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
  [...container.querySelectorAll("button")].find((each) => each.textContent === name);

/** Studio's line as every place says it, from what the page holds of it,
 * its connection saying `platform` when one is given. */
/** Its row's line, a try said or not as the drawing place's `useTrying` says. */
const presented = (facts: ComputerFacts, platform?: string, trying: ShownTry = false) =>
  present(
    {
      ...facts,
      computer: STUDIO,
      ...(platform
        ? {
            connection: {
              computer: { ...STUDIO, platform },
              state: { kind: "live" },
            } as unknown as Connection,
          }
        : {}),
    },
    { adds: "link", online: true, link: true },
    trying,
  ).line;

test("a connected computer's line says its system in a word and its host; one of a system Matter doesn't run on, or not said yet, its host alone", () => {
  const line = (platform?: string) => presented({ reach: { kind: "connected" } }, platform);
  expect(line("linux-arm64")).toBe(`Connected · Linux · ${HOST}`);
  expect(line("darwin-arm64")).toBe(`Connected · macOS · ${HOST}`);
  expect(line("win32-x64")).toBe(`Connected · Windows · ${HOST}`);
  expect(line("freebsd-x64")).toBe(`Connected · ${HOST}`);
  expect(line()).toBe(`Connected · ${HOST}`);
  // Every other state keeps its own sentence.
  const unreachable: Standing = { kind: "unreachable" };
  expect(presented({ reach: unreachable })).toBe(
    "Not reachable. Check Matter on studio and Tailscale on both.",
  );
  // A try said reads as connecting; one under way and not said yet doesn't.
  expect(presented({ reach: unreachable, trying: true }, undefined, "itself")).toBe("Connecting…");
  expect(presented({ reach: unreachable, trying: true })).toBe(
    "Not reachable. Check Matter on studio and Tailscale on both.",
  );
});

/** Settings → Computers over `computers`, studio where `reaching` says. */
async function page(computers: Partial<DesktopBridge["computers"]>, reach: Standing) {
  const bridge = desktopBridge({
    computer: {
      id: "00000000-0000-4000-8000-000000000001",
      name: "tower",
      icon: "desktop",
      platform: "linux-arm64",
    },
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      ...computers,
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={bridge}
        starting={[[factsAtom, { [STUDIO.id]: { reach } }]] as [Atom.Writable<unknown>, unknown][]}
      >
        {connectionsPage(bridge)}
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
}

test("this computer's row says its system; a computer's host is in its name's tooltip, never its card's line", async () => {
  await page({}, { kind: "connected" });
  const own = [...container.querySelectorAll("section")]
    .find((each) => each.getAttribute("aria-label") === "This computer")
    ?.querySelector("fieldset");
  expect(own?.textContent).toBe("towerLinuxRename");
  expect(lineOf("studio")).toBe("Connected");
  await act(async () => root.unmount());
  root = createRoot(container);
  await page({}, { kind: "unreachable" });
  expect(lineOf("studio")).not.toContain(HOST);
  expect(cardOf("studio")?.querySelector(`[aria-label="studio · ${HOST}"]`)?.textContent).toBe(
    "studio",
  );
});

test("Try now in a window of an away computer is the reach's own: it tries at once, its card says it connects, with the dots, at once and held the timing rule's minimum, and no Try now shows while it does", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  let tickets = 0;
  let answer: (() => void) | undefined;
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      ticket: () => {
        tickets += 1;
        return new Promise((_, refuse) => {
          answer = () =>
            refuse({ [IPC_FAILURE]: true, code: "COMPUTER_UNREACHABLE", message: "No" });
        });
      },
    },
  });
  const shell = AtomRegistry.make({ initialValues: shellValues(bridge) });
  onTestFinished(shell.mount(reachersAtom));
  await act(async () =>
    root.render(
      <RegistryContext.Provider value={shell}>
        {connectionsPage(bridge)}
        <div className="away">
          <AwayWindow computer={STUDIO.id} />
        </div>
      </RegistryContext.Provider>,
    ),
  );
  await act(async () => {});
  // Connecting is a wait: its words with Matter's dots in the ellipsis' place.
  expect(lineOf("studio")).toBe("Connecting");
  const away = "Not reachable. Check Matter on studio and Tailscale on both.";
  // Its reach's own first try, refused before it was said: nothing held.
  await act(async () => answer?.());
  expect(lineOf("studio")).toBe(away);
  expect(tickets).toBe(1);
  // Pressed: Try now in AwayWindow stays mounted and busy in place (keeping focus), held the timing rule's minimum.
  const awayTry = container.querySelector<HTMLButtonElement>(".away .away-empty-try");
  await act(async () => awayTry?.click());
  expect(tickets).toBe(2);
  expect(lineOf("studio")).toBe("Connecting");
  expect(container.querySelector(".away .away-empty-try")).toBe(awayTry);
  expect(awayTry?.getAttribute("aria-busy")).toBe("true");
  expect(awayTry?.getAttribute("aria-disabled")).toBe("true");
  await act(async () => answer?.());
  await act(async () => void vi.advanceTimersByTime(WAIT_HELD_MS - 1));
  expect(lineOf("studio")).toBe("Connecting");
  expect(awayTry?.getAttribute("aria-busy")).toBe("true");
  await act(async () => void vi.advanceTimersByTime(1));
  expect(lineOf("studio")).toBe(away);
  expect(awayTry?.getAttribute("aria-busy")).toBeNull();
});

const OFF: ReachedComputer = { ...STUDIO, off: true };
const OLDER = "2026.11.19.03";

/** Settings → Connections with studio as `listed` and where `reaching` says, its
 * reach's tries seeded (`tried`), which side is older (`behind`), and every
 * turn asked recorded. */
async function rowsPage({
  listed = STUDIO,
  reaching,
  tried = false,
  trying = false,
  behind,
}: {
  listed?: ReachedComputer;
  reaching?: Standing;
  /** A try its reach began itself is under way. */
  trying?: boolean;
  tried?: boolean;
  behind?: Behind;
}) {
  const turned: [string, boolean][] = [];
  const tries: string[] = [];
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [listed] }),
      turn: async (id, on) => void turned.push([id, on]),
    },
  });
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(
      <ShellAtoms
        bridge={bridge}
        starting={
          [
            [
              factsAtom,
              {
                [STUDIO.id]: {
                  ...(reaching ? { reach: reaching } : {}),
                  ...(behind ? { behind } : {}),
                  ...(tried ? { trying, asked: false, tryNow: () => void tries.push("now") } : {}),
                },
              },
            ],
          ] as [Atom.Writable<unknown>, unknown][]
        }
      >
        {connectionsPage(bridge)}
        <div className="away">
          <AwayWindow computer={STUDIO.id} />
        </div>
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  return { turned, tries };
}
/** What studio's card offers to press, in order, by their words or names. */
const studioButtons = () => offered("studio");
/** What studio's More holds, opened. */
const more = () => moreOf("studio");
/** What studio's card offers while this computer opens it. */
const OPENED = ["Disconnect studio", "More for studio"];
/** While unreachable with a reach retry available, Try now stands beside Disconnect. */
const OPENED_RETRY = ["Try studio now", "Disconnect studio", "More for studio"];

test("a try its reach began, still in the timing rule's delay, leaves the card as it was: its words and its controls", async () => {
  await rowsPage({ reaching: { kind: "unreachable" }, tried: true, trying: true });
  expect(studioButtons()).toEqual(OPENED_RETRY);
  expect(lineOf("studio")).toBe("Not reachable. Check Matter on studio and Tailscale on both.");
});

test("a card's More holds Update only where a press can work there, then Allow access and Remove; it reads Disconnect while it is reached or tried, and Connect while it no longer lets this one in", async () => {
  await rowsPage({ reaching: { kind: "connected" } });
  expect(studioButtons()).toEqual(OPENED);
  expect(isConnected("studio")).toBe(true);
  expect(await more()).toEqual([[ALLOW, "Remove"]]);

  await rowsPage({ reaching: { kind: "unreachable" }, tried: true });
  expect(studioButtons()).toEqual(OPENED_RETRY);
  expect(isConnected("studio")).toBe(true);
  expect(await more()).toEqual([[ALLOW, "Remove"]]);

  await rowsPage({
    reaching: { kind: "outdated" },
    tried: true,
    behind: {
      older: "there",
      here: "2026.11.21.01",
      there: OLDER,
      press: { kind: "ready", working: 0 },
    },
  });
  expect(studioButtons()).toEqual(OPENED_RETRY);
  expect(await more()).toEqual([["Update"], [ALLOW, "Remove"]]);

  await rowsPage({ reaching: { kind: "unpaired" } });
  expect(isConnected("studio")).toBe(false);
  expect(await more()).toEqual([[ALLOW, "Remove"]]);
});

test("a computer turned off here reads Not connected, its name quiet, and Connect, which turns it on; its window says why with Turn on; Disconnect asks the roster to turn it off", async () => {
  const { turned } = await rowsPage({ listed: OFF });
  expect(lineOf("studio")).toBe("Not connected");
  expect(container.querySelector(".connections-off")?.textContent).toBe("studio");
  expect(isConnected("studio")).toBe(false);
  expect(await more()).toEqual([[ALLOW, "Remove"]]);
  expect(container.querySelector(".away")?.textContent).toBe(
    "studio is off here.Matter doesn't connect to it until it is on again.Turn on",
  );
  await act(async () => container.querySelector<HTMLElement>(".away button")?.click());
  expect(turned).toEqual([[STUDIO.id, true]]);
  await pressConnect("studio");
  expect(turned).toEqual([
    [STUDIO.id, true],
    [STUDIO.id, true],
  ]);

  const on = await rowsPage({ reaching: { kind: "connected" } });
  expect(container.querySelector(".connections-off")).toBeNull();
  await pressConnect("studio");
  expect(on.turned).toEqual([[STUDIO.id, false]]);
});

test("a computer off here has no reach: nothing asks it; turned off, its reach stops; on again, it is asked afresh", async () => {
  let tickets = 0;
  const listeners = new Set<(view: ComputersView) => void>();
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [OFF] }),
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ticket: () => {
        tickets += 1;
        return new Promise(() => {});
      },
    },
  });
  const shell = AtomRegistry.make({ initialValues: shellValues(bridge) });
  onTestFinished(shell.mount(reachersAtom));
  const tell = (computer: ReachedComputer) =>
    act(async () => {
      for (const listener of listeners) listener({ ok: true, computers: [computer] });
    });
  await act(async () => {});
  expect(tickets).toBe(0);
  expect(shell.get(factsAtom)[STUDIO.id]?.reach).toBeUndefined();
  await tell(STUDIO);
  expect(tickets).toBe(1);
  expect(shell.get(factsAtom)[STUDIO.id]?.reach).toEqual({ kind: "connecting" });
  await tell(OFF);
  expect(shell.get(factsAtom)[STUDIO.id]?.reach).toBeUndefined();
  await tell(STUDIO);
  expect(tickets).toBe(2);
});

test("a row's one action is what its words say to do, in every state", () => {
  const ready: Behind = {
    older: "there",
    here: "2026.11.21.01",
    there: OLDER,
    press: { kind: "ready", working: 0 },
  };
  const blocked: Behind = { ...ready, press: { kind: "atThatComputer" } };
  const here: Behind = { older: "here", here: OLDER, there: "2026.11.21.01" };
  const rows: [string, Standing, Act][] = [
    ["connected", { kind: "connected" }, "none"],
    ["connecting", { kind: "connecting" }, "none"],
    ["unreachable", { kind: "unreachable" }, "tryNow"],
    ["outdated, the other older, a press can work", { kind: "outdated", behind: ready }, "update"],
    ["outdated, the other older, a press can't", { kind: "outdated", behind: blocked }, "tryNow"],
    ["outdated, this one older", { kind: "outdated", behind: here }, "update"],
    ["outdated, which side not read", { kind: "outdated" }, "tryNow"],
    ["unpaired", { kind: "unpaired" }, "pairAgain"],
    ["another", { kind: "another" }, "pairAgain"],
    ["off", { kind: "off" }, "turnOn"],
    ["updating", { kind: "updating" }, "none"],
    ["updated", { kind: "updated", version: "2026.11.21.01" }, "none"],
    ["still", { kind: "still", version: OLDER, to: "2026.11.21.01", why: "notReady" }, "none"],
  ];
  for (const [state, row, action] of rows)
    expect([state, actOf(row, true, true)]).toEqual([state, action]);
  // No try to offer (one under way, or none): what retries offers nothing.
  expect(actOf({ kind: "unreachable" }, true, false)).toBe("none");
  // A phone's roster neither updates nor turns on here.
  expect(actOf({ kind: "outdated", behind: ready }, false, true)).toBe("tryNow");
  expect(actOf({ kind: "off" }, false, false)).toBe("none");
});

test("a computer read as no longer letting this one in, whose kept session still lets it in, is asked again by Pair again's link: its one card leaves the unpairing for Connecting…, reading Disconnect again", async () => {
  let tickets = 0;
  const listeners = new Set<(view: ComputersView) => void>();
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ticket: () => {
        tickets += 1;
        // The first answer read as an unpairing; then a try under way.
        return tickets === 1
          ? Promise.reject({ [IPC_FAILURE]: true, code: "COMPUTER_UNPAIRED", message: "Refused" })
          : new Promise(() => {});
      },
      // As the server answers a link whose computer's kept session still
      // lets this one in (`Computers.add`): its row, told anew.
      add: async () => {
        for (const listener of listeners) listener({ ok: true, computers: [STUDIO] });
        return STUDIO;
      },
    },
  });
  function Reaching() {
    const registry = useContext(RegistryContext);
    useEffect(() => registry.mount(reachersAtom), [registry]);
    return null;
  }
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge}>
        <Reaching />
        {connectionsPage(bridge)}
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(lineOf("studio")).toContain("No longer lets this computer in");
  expect(isConnected("studio")).toBe(false);
  // Pair again's link, added: the session it kept lets it in.
  await act(async () => {
    await bridge.computers.add(
      "https://studio.example.ts.net:4000/pair#x",
      "0471",
      null,
      null,
      new AbortController().signal,
    );
  });
  expect(tickets).toBe(2);
  expect(cardNames()).toEqual(["studio"]);
  expect(lineOf("studio")).toBe("Connecting");
  expect(isConnected("studio")).toBe(true);
});

test("a computer added again whose kept session still lets this one in is tried at once, though its reach waited out a failure", async () => {
  let tickets = 0;
  const listeners = new Set<(view: ComputersView) => void>();
  const bridge = desktopBridge({
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [STUDIO] }),
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      ticket: () => {
        tickets += 1;
        // Not reachable at first, its reach waiting before the next try; then a try under way.
        return tickets === 1
          ? Promise.reject({ [IPC_FAILURE]: true, code: "COMPUTER_UNREACHABLE", message: "Away" })
          : new Promise(() => {});
      },
      // Its row, told anew, as the server answers a link whose session still works.
      add: async () => {
        for (const listener of listeners) listener({ ok: true, computers: [STUDIO] });
        return STUDIO;
      },
    },
  });
  function Reaching() {
    const registry = useContext(RegistryContext);
    useEffect(() => registry.mount(reachersAtom), [registry]);
    return null;
  }
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () =>
    root.render(
      <ShellAtoms bridge={bridge}>
        <Reaching />
        {connectionsPage(bridge)}
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
  expect(lineOf("studio")).toContain("Not reachable");
  expect(tickets).toBe(1);
  await act(async () => button("Add a computer")?.click());
  const field = document.querySelector<HTMLInputElement>('[role="dialog"] input');
  if (!field) throw new Error("No link field");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      field,
      "https://studio.example.ts.net:4000/pair#x",
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () =>
    [...document.querySelectorAll("button")].find((each) => each.textContent === "Add")?.click(),
  );
  await act(async () => {});
  expect(tickets).toBe(2);
  expect(lineOf("studio")).toBe("Connecting");
});

test("a window of a computer that is away offers Try now where its reach tries again by itself, the reach's own try", async () => {
  const awayButtons = () =>
    [...(container.querySelector(".away")?.querySelectorAll("button") ?? [])].map(
      (each) => each.textContent,
    );
  const { tries } = await rowsPage({ reaching: { kind: "unreachable" }, tried: true });
  expect(awayButtons()).toEqual(["Try now"]);
  await act(async () => container.querySelector<HTMLElement>(".away button")?.click());
  expect(tries).toEqual(["now"]);
  // Where nothing tries by itself, nothing is offered.
  await rowsPage({ reaching: { kind: "unreachable" } });
  expect(awayButtons()).toEqual([]);
});

test("a window of a computer that no longer lets this one in offers Pair again there, as its card's Connect does: the same sheet, for that computer alone", async () => {
  await rowsPage({ reaching: { kind: "unpaired" } });
  const away = container.querySelector(".away");
  expect(away?.textContent).toContain("no longer lets this computer in");
  const pair = [...(away?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent === "Pair again",
  );
  expect(pair).toBeDefined();
  await act(async () => pair?.click());
  await act(async () => {});
  expect(document.body.textContent).toContain("Pair studio again");
});
