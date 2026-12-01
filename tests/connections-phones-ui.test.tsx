// @vitest-environment jsdom
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ReachedComputer } from "../src/contract/computers.ts";
import { searchSettings } from "../src/renderer/settings/catalog.ts";
import { SET_UP_DRAFT } from "../src/renderer/settings/connections/ThisComputer.tsx";
import { askedLinkAtom } from "../src/renderer/shell/devices.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { type DevicesReach, type DevicesView, PAIRING_LINK_MS } from "../src/sdk/devices.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import { ALLOW, connectionsPage, fromMenu } from "./connections-page.tsx";
import { HERE } from "./window-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

/** A fixture's link: no test shows a real tailnet's name. */
const LINK =
  "https://computer.example.ts.net:4000/pair#c2VjcmV0LXRva2VuLWZvci1hLXRlc3Qtb25seS0xMjM";
const HOUR = 3_600_000;
/** The command as the server wrote it, for a Mac whose Tailscale is the app alone. */
const COMMAND =
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=4000 http://127.0.0.1:4000";
const ADDRESS = "https://computer.example.ts.net:4000";
/** What turns it off, as the server writes it. */
const OFF =
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --https=4000 --set-path=/ off";
/** Ready and off, as Tailscale says it. */
const OFF_READY: DevicesReach = { kind: "command", address: ADDRESS, command: COMMAND };
/** On, as Tailscale says it. */
const ON: DevicesReach = { kind: "address", address: ADDRESS, command: OFF };
const IPHONE = "0b6f2d1e-3c4a-4b5d-8e6f-7a8b9c0d1e2f";

let container: HTMLDivElement;
let root: Root;
/** What the page asked of Matter, in order. */
let asked: string[];
/** Tells the page a device opened the link, as main tells every page, and
 * that no link of the person's is left. */
let spentNow: () => void;
/** Tells the page how long the person's link has left, or that none is, as
 * main pushes it to every page and `linkAtom` keeps it. */
let linkNow: (left: number | null) => void;
/** Tells the page a turn of the forward, as main tells every page. */
let turnedNow: (reach: DevicesReach) => void;
let link: () => Promise<string>;
let reach: () => Promise<DevicesReach>;
let serve: (on: boolean) => Promise<DevicesReach>;
let endLink: () => Promise<void>;
/** The page's atoms, the agent's link among them: new for each page. */
let registry: AtomRegistry.AtomRegistry;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  asked = [];
  link = async () => LINK;
  reach = async () => ON;
  serve = async (on) => (on ? ON : OFF_READY);
  linkNow = () => {};
  // Main ends it, and tells every page so before it answers.
  endLink = async () => linkNow(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

/** The computer whose Connections page this is, which made every link here. */
const COMPUTER = HERE;

/** The computer's devices, `view` paired, the person's link `left` as the
 * page opens: on the computer's own window, or on the device `here`. */
const bridge = (
  view: DevicesView,
  here: string | null,
  left: number | null,
): DesktopBridge["devices"] => ({
  snapshot: async () => view,
  reach: () => {
    asked.push("reach");
    return reach();
  },
  here,
  onChange: () => () => {},
  onPaired: () => () => {},
  onLinkSpent: (listener) => {
    spentNow = () => {
      listener();
      linkNow(null);
    };
    return () => {};
  },
  onTurned: (listener) => {
    turnedNow = listener;
    return () => {};
  },
  onPairAsked: () => () => {},
  // Main tells every page the new link's five minutes before it answers.
  link: async () => {
    asked.push("link");
    const made = await link();
    linkNow(PAIRING_LINK_MS);
    return made;
  },
  serve: (on) => {
    asked.push(`serve ${on}`);
    return serve(on);
  },
  hideLink: async () => void asked.push("hideLink"),
  sheet: async () => {},
  endLink: () => {
    asked.push("endLink");
    return endLink();
  },
  linkLeft: async () => left,
  onLink: (listener) => {
    linkNow = listener;
    return () => {};
  },
  unpair: async (id) => void asked.push(`unpair ${id}`),
  unpairOthers: async () => 0,
  rename: async (id, name) => void asked.push(`rename ${id} ${name}`),
});
const paired: DevicesView = {
  ok: true,
  devices: [
    {
      id: IPHONE,
      name: "iPhone, Safari",
      paired: Date.now() - 72 * HOUR,
      used: Date.now() - 24 * HOUR,
      connected: false,
    },
    {
      id: "1c7f3b5f-9f8c-4d2f-8e3b-4f6a7b8c9d0e",
      name: "Mac, Firefox",
      paired: Date.now() - 10_000,
      connected: true,
    },
  ],
};

/** Keeps the page's registry, for what main sends the window alone. */
function Registry() {
  registry = useContext(RegistryContext);
  return null;
}

/** The page, on the computer or on the device `here`, once its reach is
 * read, with the person's link `left` as main says it as the page opens,
 * and `added` on the window's roster. */
async function page(
  view: DevicesView = paired,
  here: string | null = null,
  left: number | null = null,
  added: readonly ReachedComputer[] = [],
) {
  const matter = desktopBridge({
    devices: bridge(view, here, left),
    computers: {
      ...desktopBridge().computers,
      snapshot: async () => ({ ok: true, computers: [...added] }),
    },
  });
  await act(async () =>
    root.render(
      <ShellAtoms bridge={matter}>
        <Registry />
        {connectionsPage(matter, {
          openExternal: (url) => void asked.push(`open ${url}`),
          onAsk: (draft) => void asked.push(`ask ${draft}`),
        })}
      </ShellAtoms>,
    ),
  );
  await act(async () => {});
}
const button = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === name ||
      (!each.hasAttribute("aria-label") && each.textContent?.trim() === name),
  );
const click = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`No button ${name}`);
    found.click();
  });
const sheet = () => document.querySelector('[role="dialog"]');
/** The row's switch, as assistive tech reads it. */
const toggle = () => {
  const found = container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${ROW}"]`);
  if (!found) throw new Error("No switch");
  return {
    name: found.getAttribute("aria-label"),
    on: found.getAttribute("aria-checked") === "true",
    disabled: found.disabled,
    busy: found.getAttribute("aria-disabled") === "true",
  };
};
const flip = () =>
  act(async () =>
    container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${ROW}"]`)?.click(),
  );
/** The row's name and its line, before what shows under it. */
const ROW = "Remote access";
const READY = `${ROW}Use Matter on this computer from your phone or another computer.`;
/** On, the row's words: what it does, then the address, shown without its scheme. */
const ON_ROW = `${READY}${ADDRESS.replace("https://", "")}`;
const REFUSED_ON = "Tailscale didn't allow it. Run this in a terminal on this computer:";
/** What asks Matter's agent to set it up, under a step or a refusal. */
const ASK = "Ask Matter to set it up";
/** A card of the page, by its title. */
const card = (title: string) => container.querySelector(`section[aria-label="${title}"]`);
/** The rows of a card, by its title, as their words read. */
const rowsOf = (title: string) =>
  [...(card(title)?.querySelectorAll("fieldset") ?? [])].map((row) => row.textContent);
/** The reach's row: This computer's last. */
const reachRow = () => rowsOf("This computer").at(-1);
const phones = () => rowsOf("Phones");

test("on, the address is under the row's line, shown without its scheme, with a small button that copies it whole, and each phone with Remove", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const copied: string[] = [];
  Object.assign(navigator, { clipboard: { writeText: async (text: string) => copied.push(text) } });
  await page();
  expect(toggle()).toEqual({ name: ROW, on: true, disabled: false, busy: false });
  expect(reachRow()).toBe(ON_ROW);
  expect(phones()).toEqual([
    "iPhone, SafariLast used yesterdayRemove",
    "Mac, FirefoxConnectedRemove",
  ]);
  await click("Copy the address");
  expect(copied).toEqual([ADDRESS]);
  expect(button("Copied")).toBeDefined();
  await act(async () => vi.advanceTimersByTime(1500));
  expect(button("Copy the address")).toBeDefined();
  expect(searchSettings("phone", true)).toEqual(
    expect.arrayContaining([
      { kind: "page", page: "connections", label: "Connections" },
      expect.objectContaining({
        kind: "setting",
        setting: expect.objectContaining({ id: "deviceAddress" }),
      }),
    ]),
  );
});

test("a phone's Remove asks first, by the phone's name, with Unpair's words; Cancel removes nothing, and Remove unpairs it", async () => {
  await page();
  await click("Remove Mac, Firefox");
  expect(sheet()?.querySelector("h2")?.textContent).toBe("Remove Mac, Firefox?");
  expect(sheet()?.textContent).toContain(
    "It can't open Matter again until it is paired again. What Matter's phone app kept of conversations there goes the next time it tries this computer, or after seven days.",
  );
  // Cancel has the keyboard, and one press removes nothing.
  expect(document.activeElement?.textContent).toBe("Cancel");
  expect(asked).toEqual(["reach"]);
  await click("Cancel");
  expect(sheet()).toBeNull();
  expect(asked).toEqual(["reach"]);
  await click("Remove Mac, Firefox");
  await click("Remove");
  expect(sheet()).toBeNull();
  expect(asked).toEqual(["reach", `unpair ${paired.ok ? paired.devices[1]?.id : ""}`]);
});

test("Phones says none are paired yet, and lists no computer let in: that one is under Computers", async () => {
  await page({ ok: true, devices: [] });
  expect(card("Phones")?.textContent).toBe("PhonesPair a phoneNo phones yet.");
  const studio = {
    id: "5d1e9a2b-7c3f-4e8a-9b6d-2f4e6a8c0b1d",
    name: "studio",
    paired: Date.now() - 96 * HOUR,
    connected: true,
    computer: "00000000-0000-4000-8000-0000000000aa",
  };
  await act(async () => root.render(null));
  await page(paired.ok ? { ok: true, devices: [...paired.devices, studio] } : paired);
  expect(phones()).toEqual([
    "iPhone, SafariLast used yesterdayRemove",
    "Mac, FirefoxConnectedRemove",
  ]);
  expect(card("Computers")?.querySelector('[role="group"][aria-label="studio"]')).not.toBeNull();
});

test("on a paired device's own page, the row has its name and the address, and no control or words in the switch's place", async () => {
  await page(paired, IPHONE);
  // Turned off there, the forward would cut that device off.
  expect(container.querySelector(`[role="switch"][aria-label="${ROW}"]`)).toBeNull();
  expect(reachRow()).toBe(ON_ROW);
  expect(phones()).toEqual(["iPhone, SafariThis deviceRemove", "Mac, FirefoxConnectedRemove"]);
});

/** Tailscale's refusal, as the server answers it. */
const refusal = {
  [IPC_FAILURE]: true,
  code: "TAILSCALE_REFUSED",
  message: REFUSED_ON,
};

test("each state of Tailscale shows as the switch and one line, and Pair a phone waits for on", async () => {
  const cases: [DevicesReach, string, { on: boolean; disabled: boolean }, boolean][] = [
    [
      { kind: "step", step: "install" },
      `${ROW}Install Tailscale on this computer and sign in to it.Get Tailscale${ASK}`,
      { on: false, disabled: true },
      true,
    ],
    [
      { kind: "step", step: "signIn" },
      `${ROW}Open Tailscale on this computer and sign in.${ASK}`,
      { on: false, disabled: true },
      true,
    ],
    [
      { kind: "step", step: "https" },
      `${ROW}In Tailscale's admin console, under DNS, turn on MagicDNS and HTTPS Certificates.Open Tailscale's admin console${ASK}`,
      { on: false, disabled: true },
      true,
    ],
    [
      { kind: "step", step: "restart" },
      `${ROW}Tailscale on this computer didn't answer. Restart it.${ASK}`,
      { on: false, disabled: true },
      true,
    ],
    // Ready and off: nothing pairs through a forward that isn't there.
    [OFF_READY, READY, { on: false, disabled: false }, true],
    [ON, ON_ROW, { on: true, disabled: false }, false],
  ];
  for (const [said, line, state, disabled] of cases) {
    reach = async () => said;
    await page({ ok: true, devices: [] });
    expect(reachRow()).toBe(line);
    expect(toggle()).toMatchObject(state);
    expect(button("Pair a phone")?.disabled).toBe(disabled);
    await act(async () => root.render(null));
  }
});

test("the page draws at once: the row and the phones are there, and only the switch waits for Tailscale", async () => {
  let answer: (said: DevicesReach) => void = () => {};
  reach = () =>
    new Promise((resolve) => {
      answer = resolve;
    });
  await page();
  expect(reachRow()).toBe(READY);
  expect(phones()).toEqual([
    "iPhone, SafariLast used yesterdayRemove",
    "Mac, FirefoxConnectedRemove",
  ]);
  expect(toggle()).toMatchObject({ on: false, disabled: true });
  expect(button("Pair a phone")?.disabled).toBe(true);
  await act(async () => answer(ON));
  expect(toggle()).toMatchObject({ on: true, disabled: false });
  expect(reachRow()).toBe(ON_ROW);
});

test("the page reads Tailscale again as its window comes back to the front", async () => {
  reach = async () => ({ kind: "step", step: "signIn" });
  await page({ ok: true, devices: [] });
  reach = async () => ON;
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(asked).toEqual(["reach", "reach"]);
  expect(reachRow()).toContain(ON_ROW);
});

test("while the switch turns it holds where it was turned, unavailable, Pair a phone too, then shows what Tailscale says", async () => {
  reach = async () => OFF_READY;
  let turned: (said: DevicesReach) => void = () => {};
  serve = () =>
    new Promise((resolve) => {
      turned = resolve;
    });
  await page({ ok: true, devices: [] });
  await flip();
  expect(toggle()).toMatchObject({ on: true, busy: true });
  // A press meanwhile asks nothing, and a read that answers meanwhile moves nothing.
  await flip();
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toggle()).toMatchObject({ on: true, busy: true });
  expect(reachRow()).toBe(READY);
  await act(async () => turned(ON));
  expect(toggle()).toMatchObject({ on: true, busy: false });
  expect(reachRow()).toBe(ON_ROW);
  expect(button("Pair a phone")?.disabled).toBe(false);
  // Turning off: Pair a phone waits from the press.
  serve = () =>
    new Promise((resolve) => {
      turned = resolve;
    });
  await flip();
  expect(toggle()).toMatchObject({ on: false, busy: true });
  expect(button("Pair a phone")?.disabled).toBe(true);
  await act(async () => turned(OFF_READY));
  expect(toggle()).toMatchObject({ on: false, busy: false });
  expect(reachRow()).toBe(READY);
  expect(asked).toEqual(["reach", "serve true", "reach", "serve false"]);
});

test("a turn on that Tailscale refuses leaves the switch off, with the command as a failure's, until Tailscale says it forwards", async () => {
  reach = async () => OFF_READY;
  serve = () => Promise.reject(refusal);
  await page({ ok: true, devices: [] });
  await flip();
  expect(toggle()).toMatchObject({ on: false, busy: false });
  expect(reachRow()).toBe(`${READY}${REFUSED_ON}${COMMAND}${ASK}`);
  expect([...container.querySelectorAll("[role=alert]")].map((each) => each.textContent)).toEqual([
    REFUSED_ON,
  ]);
  expect(button("Copy the command")).toBeDefined();
  // Back from a terminal before running it: the command is still there.
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(reachRow()).toBe(`${READY}${REFUSED_ON}${COMMAND}${ASK}`);
  // Run there: on, and the refusal is over.
  reach = async () => ON;
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(toggle()).toMatchObject({ on: true });
  expect(reachRow()).toBe(ON_ROW);
  // Later off from elsewhere: no refusal of a turn nobody made here.
  reach = async () => OFF_READY;
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(reachRow()).toBe(READY);
});

test("a turn off that Tailscale refuses keeps the address, and says the command that turns it off", async () => {
  serve = () => Promise.reject(refusal);
  await page({ ok: true, devices: [] });
  await flip();
  expect(toggle()).toMatchObject({ on: true, busy: false });
  // No "Ask Matter to set it up" here: its draft asks to open Matter, not to close it.
  expect(reachRow()).toBe(`${ON_ROW}${REFUSED_ON}${OFF}`);
  // The next turn takes it away at once.
  serve = async () => OFF_READY;
  await flip();
  expect(reachRow()).toBe(READY);
});

test("a forward Tailscale refused as Matter started reads as a refused turn, the switch off", async () => {
  reach = async () => ({ kind: "command", address: ADDRESS, command: COMMAND, refused: true });
  await page({ ok: true, devices: [] });
  expect(toggle()).toMatchObject({ on: false, busy: false });
  // With the way to ask Matter, as after a turn on this page refused.
  expect(reachRow()).toBe(`${READY}${REFUSED_ON}${COMMAND}${ASK}`);
});

test("Funnel on for Matter's address is the row's failure, with the command that ends it; nothing pairs", async () => {
  const funnelOff = "tailscale funnel --https=4000 off";
  reach = async () => ({ kind: "funnel", address: ADDRESS, command: funnelOff });
  await page({ ok: true, devices: [] });
  expect(reachRow()).toBe(
    `${READY}Matter's address is open to the internet through Tailscale Funnel.${funnelOff}`,
  );
  expect(button("Copy the command")).toBeDefined();
  expect(toggle()).toMatchObject({ on: false, disabled: true });
  expect(button("Pair a phone")?.disabled).toBe(true);
});

test("another Matter's forward at Matter's address is the row's failure; the switch can't take it, and nothing pairs", async () => {
  reach = async () => ({ kind: "taken" });
  await page({ ok: true, devices: [] });
  expect(reachRow()).toBe(
    `${READY}Another Matter on this computer is already open to your devices. Turn off Remote access there first.`,
  );
  expect(toggle()).toMatchObject({ on: false, disabled: true });
  expect(button("Pair a phone")?.disabled).toBe(true);
});

test("a Serve set-up Matter couldn't read is the row's failure, never off: the switch can't turn it, and Try again reads it again", async () => {
  reach = async () => ({ kind: "unknown" });
  await page({ ok: true, devices: [] });
  expect(reachRow()).toBe(
    `${READY}Matter couldn't tell what Tailscale Serve does with its address on this computer, so it leaves it as it is.Try again`,
  );
  expect(toggle()).toMatchObject({ on: false, disabled: true });
  const reads = asked.filter((each) => each === "reach").length;
  await click("Try again");
  expect(asked.filter((each) => each === "reach").length).toBe(reads + 1);
});

test("another program's forward at Matter's address is the row's failure with the command that frees it", async () => {
  const free = "tailscale serve --https=7345 --set-path=/ off";
  reach = async () => ({ kind: "taken", command: free });
  await page({ ok: true, devices: [] });
  expect(reachRow()).toBe(
    `${READY}Another program on this computer uses Matter's address on your Tailscale network. To free it, run this in a terminal on this computer:${free}`,
  );
  expect(button("Copy the command")).toBeDefined();
  expect(toggle()).toMatchObject({ on: false, disabled: true });
});

test("a turn that answers but leaves the forward as it was is the refusal too", async () => {
  // Tailscale exited well and set nothing up.
  reach = async () => OFF_READY;
  serve = async () => OFF_READY;
  await page({ ok: true, devices: [] });
  await flip();
  expect(reachRow()).toBe(`${READY}${REFUSED_ON}${COMMAND}${ASK}`);
});

test("Pair a phone shows the link, what to do with it and its clock, until a device opens it", async () => {
  await page();
  await click("Pair a phone");
  expect(asked).toEqual(["reach", "link"]);
  expect(sheet()?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
    "QR code of the link",
  );
  expect(sheet()?.querySelector("path")?.getAttribute("d")).toMatch(/^M/);
  expect(sheet()?.textContent).toBe(
    `Pair a phoneScan the code with your own device, or open the link in Matter on it. Don't send it to anyone: whoever opens it can use Matter as you.${LINK}Works once, for 5:00 more.Copy linkDone`,
  );
  // The sheet gives way to the card that asks whether to pair the device.
  await act(async () => spentNow());
  expect(sheet()).toBeNull();
  // Spent already: nothing is left to hide.
  expect(asked).toEqual(["reach", "link"]);
});

test("closing the sheet only hides its link; Copied reads Copy link again", async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  Object.assign(navigator, { clipboard: { writeText: async () => {} } });
  await page();
  await click("Pair a phone");
  await click("Copy link");
  expect(button("Copied")).toBeDefined();
  await act(async () => vi.advanceTimersByTime(1500));
  expect(button("Copy link")).toBeDefined();
  await click("Done");
  expect(sheet()).toBeNull();
  expect(asked).toEqual(["reach", "link", "hideLink"]);
  await click("Pair a phone");
  await act(async () =>
    document.querySelector<HTMLElement>('[aria-label="Close Pair a phone"]')?.click(),
  );
  expect(sheet()).toBeNull();
  expect(asked).toEqual(["reach", "link", "hideLink", "link", "hideLink"]);
});

test("the clock counts down, and at its end the sheet says so in place and offers a new link", async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  await page();
  await click("Pair a phone");
  await act(async () => vi.advanceTimersByTime(61_000));
  expect(sheet()?.textContent).toContain("Works once, for 3:59 more.");
  await act(async () => vi.advanceTimersByTime(PAIRING_LINK_MS - 61_000));
  expect(sheet()?.textContent).toBe(
    // Nothing of the link stays in the page once it is over.
    "Pair a phoneThis link's five minutes are over.\u00a0New linkDone",
  );
  await click("New link");
  expect(asked).toEqual(["reach", "link", "link"]);
  expect(sheet()?.textContent).toContain("Works once, for 5:00 more.");
});

test("Done while a new link is being made gives it up: the sheet stays closed and the link that arrives is hidden", async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  await page();
  await click("Pair a phone");
  await act(async () => vi.advanceTimersByTime(PAIRING_LINK_MS));
  let made: (link: string) => void = () => {};
  link = () =>
    new Promise((resolve) => {
      made = resolve;
    });
  await click("New link");
  await click("Done");
  expect(sheet()).toBeNull();
  // Until it arrives no other is asked: no two links of a page cross.
  await click("Making a link…");
  expect(asked).toEqual(["reach", "link", "link", "hideLink"]);
  await act(async () => made(LINK));
  expect(sheet()).toBeNull();
  expect(asked).toEqual(["reach", "link", "link", "hideLink", "hideLink"]);
  link = async () => LINK;
  await click("Pair a phone");
  expect(sheet()).not.toBeNull();
});

test("leaving the page hides its link, shown or still being made, and a page that never asked hides nothing", async () => {
  await page();
  await act(async () => root.render(null));
  expect(asked).toEqual(["reach"]);

  asked = [];
  await page();
  await click("Pair a phone");
  expect(sheet()).not.toBeNull();
  // Settings closed, or another of its pages chosen, with the sheet open.
  await act(async () => root.render(null));
  expect(asked).toEqual(["reach", "link", "hideLink"]);

  // Left while "Making a link…": the link that comes after is hidden too.
  let made: (link: string) => void = () => {};
  link = () =>
    new Promise((resolve) => {
      made = resolve;
    });
  asked = [];
  await page();
  await click("Pair a phone");
  await act(async () => root.render(null));
  await act(async () => made(LINK));
  expect(asked).toEqual(["reach", "link", "hideLink", "hideLink"]);
});

test("a link Tailscale stopped since the page read it shows its step in the card, and nothing else", async () => {
  link = () =>
    Promise.reject({
      [IPC_FAILURE]: true,
      code: "TAILNET_HTTPS_OFF",
      message: "In Tailscale's admin console, under DNS, turn on MagicDNS and HTTPS Certificates.",
    });
  await page({ ok: true, devices: [] });
  reach = async () => ({ kind: "step", step: "https" });
  await click("Pair a phone");
  expect(sheet()).toBeNull();
  expect(asked).toEqual(["reach", "link", "reach"]);
  expect(reachRow()).toBe(
    `${ROW}In Tailscale's admin console, under DNS, turn on MagicDNS and HTTPS Certificates.Open Tailscale's admin console${ASK}`,
  );
  expect(container.querySelectorAll("[role=alert]")).toHaveLength(0);
  expect(button("Pair a phone")?.disabled).toBe(true);
});

test("devices that can't be read are said under Phones, and Pair a phone is unavailable though Tailscale forwards", async () => {
  await page({
    ok: false,
    problem: {
      message: "Matter can't read the list of devices you paired, so none can connect.",
      guidance:
        "Quit Matter, delete devices.json from Matter's folder, then pair your devices again.",
    },
  });
  expect(card("Phones")?.textContent).toContain(
    "Matter can't read the list of devices you paired, so none can connect.",
  );
  expect(phones()).toEqual([]);
  expect(toggle()).toMatchObject({ on: true, disabled: false });
  expect(button("Pair a phone")?.disabled).toBe(true);
});

test("a step's line offers its page where one does it, and Matter's agent asked to set it up, with a draft and nothing sent", async () => {
  const cases: [DevicesReach, string | undefined, string | undefined][] = [
    [{ kind: "step", step: "install" }, "Get Tailscale", "https://tailscale.com/download"],
    [{ kind: "step", step: "signIn" }, undefined, undefined],
    [
      { kind: "step", step: "https" },
      "Open Tailscale's admin console",
      "https://login.tailscale.com/admin/dns",
    ],
    [{ kind: "step", step: "restart" }, undefined, undefined],
  ];
  for (const [said, label, url] of cases) {
    asked = [];
    reach = async () => said;
    await page({ ok: true, devices: [] });
    const links = [...container.querySelectorAll(".devices-set-up button")].map(
      (each) => each.textContent,
    );
    expect(links).toEqual(label ? [label, ASK] : [ASK]);
    if (label) await click(label);
    await click(ASK);
    expect(asked).toEqual(["reach", ...(url ? [`open ${url}`] : []), `ask ${SET_UP_DRAFT}`]);
    await act(async () => root.render(null));
  }
  expect(SET_UP_DRAFT).toBe("Set up Matter so I can open it from my phone.");
});

test("nothing to set up shows while Tailscale is ready, off or on, nor on a paired device's page at a step", async () => {
  for (const said of [OFF_READY, ON]) {
    reach = async () => said;
    await page({ ok: true, devices: [] });
    expect(button(ASK)).toBeUndefined();
    await act(async () => root.render(null));
  }
  reach = async () => ({ kind: "step", step: "install" });
  await page(paired, IPHONE);
  expect(button(ASK)).toBeUndefined();
  expect(button("Get Tailscale")).toBeUndefined();
});

test("a turn told by main, as an agent's at the person's yes, shows at once, over a read still on its way", async () => {
  let late: (said: DevicesReach) => void = () => {};
  reach = () =>
    new Promise((resolve) => {
      late = resolve;
    });
  await page({ ok: true, devices: [] });
  await act(async () => turnedNow(ON));
  expect(reachRow()).toBe(ON_ROW);
  expect(toggle()).toMatchObject({ on: true, disabled: false });
  // The read asked before the turn answers what was before it: it moves nothing.
  await act(async () => late(OFF_READY));
  expect(toggle()).toMatchObject({ on: true });
});

/** What Matter's window is sent when its agent asks the person to pair. */
const agentAsks = () =>
  act(async () => registry.set(askedLinkAtom(COMPUTER), { link: LINK, asked: Date.now() }));
const AGENT_LINE = "Scan it with your own device. Matter's agent never needs this code.";

test("a sheet Matter's agent asked for shows the code and its clock, nothing to copy and no link, and Done ends its link", async () => {
  await page();
  await agentAsks();
  expect(sheet()?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
    "QR code of the link",
  );
  expect(sheet()?.textContent).toBe(`Pair a device${AGENT_LINE}Works once, for 5:00 more.Done`);
  expect(sheet()?.textContent).not.toContain("computer.example.ts.net");
  expect(button("Copy link")).toBeUndefined();
  await click("Done");
  expect(sheet()).toBeNull();
  expect(registry.get(askedLinkAtom(COMPUTER))).toBeUndefined();
  expect(asked).toEqual(["reach", "hideLink"]);
});

test("the agent's sheet at its five minutes says so and offers only Done, never a new link", async () => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
  await page();
  await agentAsks();
  await act(async () => vi.advanceTimersByTime(PAIRING_LINK_MS));
  expect(sheet()?.textContent).toBe("Pair a deviceThis link's five minutes are over.Done");
});

test("the agent's sheet gives way to the card when a device opens its link, and ends its link when the page is left", async () => {
  await page();
  await agentAsks();
  await act(async () => spentNow());
  expect(sheet()).toBeNull();
  expect(registry.get(askedLinkAtom(COMPUTER))).toBeUndefined();
  // Spent already: nothing is left to end.
  expect(asked).toEqual(["reach"]);

  await agentAsks();
  await act(async () => root.render(null));
  expect(registry.get(askedLinkAtom(COMPUTER))).toBeUndefined();
  expect(asked).toEqual(["reach", "hideLink"]);
});

test("the agent's sheet shows over the person's own, whose link it replaced; theirs stays closed after", async () => {
  await page();
  await click("Pair a phone");
  expect(sheet()?.textContent).toContain("Copy link");
  await agentAsks();
  expect(sheet()?.textContent).toContain(AGENT_LINE);
  await click("Done");
  expect(sheet()).toBeNull();
});

/** Three phones, one of them seen at an address. */
const three: DevicesView = {
  ok: true,
  devices: [
    ...(paired.ok ? paired.devices : []),
    {
      id: "5d1e9a2b-7c3f-4e8a-9b6d-2f4e6a8c0b1d",
      name: "Matter on Pixel 9",
      paired: Date.now() - 96 * HOUR,
      used: Date.now() - 72 * HOUR,
      from: "100.64.0.7",
      connected: false,
    },
  ],
};

test("a phone's line says the address it last came from after when, and its tooltip says both", async () => {
  await page(three);
  expect(phones()[2]).toBe("Matter on Pixel 9Last used 3 days ago · 100.64.0.7Remove");
  expect(
    card("Phones")?.querySelector('[aria-label="Last used 3 days ago · 100.64.0.7"]'),
  ).not.toBeNull();
  // Seen at no address, the line is its state alone, with no tooltip.
  expect(card("Phones")?.querySelector('[aria-label="Last used yesterday"]')).toBeNull();
});

test("the sheet is titled by what asked it: Pair a phone, or the agent's ask; a computer's Allow access here shows none", async () => {
  const studio: ReachedComputer = {
    id: "00000000-0000-4000-8000-0000000000aa",
    name: "studio",
    origin: "https://studio.example.ts.net:4000",
  };
  await page({ ok: true, devices: [] }, null, null, [studio]);
  const title = () => sheet()?.querySelector("h2")?.textContent;
  await click("Pair a phone");
  expect(title()).toBe("Pair a phone");
  await click("Done");
  // Opened from here: it is handed this computer's link, which no sheet shows.
  await fromMenu("studio", ALLOW);
  expect(sheet()).toBeNull();
  await agentAsks();
  expect(title()).toBe("Pair a device");
  expect(asked).toEqual(["reach", "link", "hideLink"]);
});

/** The line that says the person's link still works, if it shows. */
const linkLine = () => container.querySelector(".devices-link-left-line")?.textContent ?? null;
const fakeTime = () =>
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });

test("Done leaves the link good: the line under the page counts down main's time, and the sheet's clock reads the same", async () => {
  fakeTime();
  await page();
  expect(linkLine()).toBeNull();
  await click("Pair a phone");
  // While this page's sheet shows it, the line doesn't.
  expect(linkLine()).toBeNull();
  await act(async () => vi.advanceTimersByTime(108_000));
  expect(sheet()?.textContent).toContain("Works once, for 3:12 more.");
  await click("Done");
  expect(asked).toEqual(["reach", "link", "hideLink"]);
  expect(linkLine()).toBe("A pairing link is good for 3:12 more.End it");
  await act(async () => vi.advanceTimersByTime(12_000));
  expect(linkLine()).toBe("A pairing link is good for 3:00 more.End it");
});

test("a page that opens while the person's link is good, whichever page made it, shows the line by main's time, and End it ends it once main says so", async () => {
  fakeTime();
  await page(paired, IPHONE, 100_000);
  expect(linkLine()).toBe("A pairing link is good for 1:40 more.End it");
  let answer: () => void = () => {};
  endLink = () => new Promise((done) => (answer = done));
  await click("End it");
  // Until main answers, the line stays, End it busy.
  expect(asked).toEqual(["reach", "endLink"]);
  expect(button("End it")?.getAttribute("aria-busy")).toBe("true");
  await act(async () => {
    linkNow(null);
    answer();
  });
  expect(linkLine()).toBeNull();
});

test("End it refused leaves the line, says why under it, and can be pressed again", async () => {
  fakeTime();
  await page(paired, null, 100_000);
  endLink = () =>
    Promise.reject({
      [IPC_FAILURE]: true,
      code: "MATTER_UNREACHABLE",
      message: "Matter didn't answer.",
    });
  await click("End it");
  expect(linkLine()).toBe("A pairing link is good for 1:40 more.End it");
  expect(container.querySelector(".devices-link-left")?.textContent).toContain(
    "Matter didn't answer.",
  );
  expect(button("End it")?.getAttribute("aria-busy")).not.toBe("true");
});

test("the line goes as main says the link is used, replaced or ended, and at its five minutes by main's time", async () => {
  fakeTime();
  await page(paired, null, 30_000);
  // Used, or ended from another page: main says no link is left.
  await act(async () => linkNow(null));
  expect(linkLine()).toBeNull();
  // Replaced by another page's: the new one's time.
  await act(async () => linkNow(PAIRING_LINK_MS));
  expect(linkLine()).toBe("A pairing link is good for 5:00 more.End it");
  await act(async () => vi.advanceTimersByTime(PAIRING_LINK_MS - 1000));
  expect(linkLine()).toBe("A pairing link is good for 0:01 more.End it");
  await act(async () => vi.advanceTimersByTime(1000));
  expect(linkLine()).toBeNull();
});
