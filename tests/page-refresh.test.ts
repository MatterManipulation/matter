// @vitest-environment jsdom
// A phone's page follows a computer that updated under it: it asks its app
// for the page its computers offer now, once, and says so, then says only
// what remains true; a computer's window or a browser page says what it
// always said.
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, onTestFinished, test } from "vitest";
import { type Standing, standingWords } from "../src/contract/computers.ts";
import type { Device } from "../src/renderer/bridges.ts";
import { deviceOf } from "../src/renderer/bridges.ts";
import { present } from "../src/renderer/computer-presentation.ts";
import { connections } from "../src/renderer/connections.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { factsAtom, recordsAtom } from "../src/renderer/shell/computers.ts";
import { pageRefreshAtom } from "../src/renderer/shell/page-refresh.ts";
import { connectionsAtom, deviceAtom } from "../src/renderer/shell/registry.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { answering, computerNamed, pageStorage, scriptedPhone } from "./phone-fixture.ts";

const STUDIO = computerNamed("studio", 2);
const MINI = computerNamed("mini", 3);

/** A page on `device`, its computers standing as `facts` says, the refresh mounted. */
function page(device: Device) {
  const registry = AtomRegistry.make({
    initialValues: [
      [deviceAtom, device],
      [connectionsAtom, connections(null, [])],
    ],
  });
  onTestFinished(() => registry.dispose());
  onTestFinished(registry.mount(recordsAtom));
  onTestFinished(registry.mount(pageRefreshAtom));
  const stand = (studio: Standing, mini: Standing = { kind: "connected" }) =>
    registry.set(factsAtom, {
      ...registry.get(factsAtom),
      [STUDIO.id]: { ...registry.get(factsAtom)[STUDIO.id], reach: studio },
      [MINI.id]: { ...registry.get(factsAtom)[MINI.id], reach: mini },
    });
  /** What `computer`'s line says, as every place says it. */
  const said = (id: string, adds: "pairing" | "link") => {
    const record = registry.get(recordsAtom).find((each) => each.computer.id === id);
    if (!record) throw new Error("Not on the roster");
    const { words, waits } = present(record, { adds, online: true, link: adds === "link" }, false);
    return { ...words, waits };
  };
  return { registry, stand, said };
}

/** Lets the bridge's answers and the roster's read land. */
const settle = () => new Promise((done) => setTimeout(done, 0));

test("on a phone, an outdated computer is being got from while the app looks, then only what remains true; never the phone's app", () => {
  expect(standingWords({ kind: "outdated", getting: true }, "studio", "pairing")).toEqual({
    short: "Getting Matter…",
    said: "Getting Matter from studio…",
  });
  expect(standingWords({ kind: "outdated", beside: "mini" }, "studio", "pairing")).toEqual({
    short: "Needs an update",
    said: "studio needs an update.",
    check: "Update Matter on studio or mini, so both run the same version.",
  });
  expect(standingWords({ kind: "outdated" }, "studio", "pairing")).toEqual({
    short: "Needs an update",
    said: "studio needs an update.",
    check: "Update Matter on studio.",
  });
  // Matter's window says what it always said.
  expect(standingWords({ kind: "outdated" }, "studio", "link").check).toBe(
    "Update Matter on studio or here, so both run the same version.",
  );
});

test("a phone asks its app for the page once as a computer turns outdated, says it is getting Matter from it meanwhile, then what remains true; again only as another turns outdated or the app comes back to the front", async () => {
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  const { stand, said } = page(phoneDevice(phone.bridge, pageStorage()));
  await settle();
  stand({ kind: "outdated" });
  expect(phone.asked.refreshes).toBe(1);
  expect(said(STUDIO.id, "pairing")).toEqual({
    short: "Getting Matter…",
    said: "Getting Matter from studio…",
    waits: true,
  });
  // Its standing said again meanwhile: one ask at a time, and one per turn.
  stand({ kind: "outdated" });
  expect(phone.asked.refreshes).toBe(1);
  phone.looked();
  await settle();
  expect(said(STUDIO.id, "pairing")).toMatchObject({
    check: "Update Matter on studio or mini, so both run the same version.",
    waits: false,
  });
  stand({ kind: "outdated" });
  expect(phone.asked.refreshes).toBe(1);
  // Another computer turns outdated: asked again.
  stand({ kind: "outdated" }, { kind: "outdated" });
  expect(phone.asked.refreshes).toBe(2);
  phone.looked();
  await settle();
  expect(said(MINI.id, "pairing").check).toBe("Update Matter on mini.");
  // The app comes back to the front: asked again for what is still outdated.
  document.dispatchEvent(new Event("visibilitychange"));
  expect(phone.asked.refreshes).toBe(3);
});

test("Matter's window and a browser page ask no app for anything, and say what they always said", async () => {
  const listed = async () => ({ ok: true as const, computers: [STUDIO, MINI] });
  const window = page(
    deviceOf(
      desktopBridge({ inApp: true, computers: { ...desktopBridge().computers, snapshot: listed } }),
      undefined,
    ),
  );
  await settle();
  window.stand({ kind: "outdated" });
  expect(window.said(STUDIO.id, "link")).toMatchObject({
    check: "Update Matter on studio or here, so both run the same version.",
    waits: false,
  });
  // A browser page reaches its own computer alone: no roster, nothing to ask.
  const browser = page(deviceOf(desktopBridge({ inApp: false }), undefined));
  await settle();
  browser.stand({ kind: "outdated" });
  expect(browser.registry.get(factsAtom)[STUDIO.id]?.page).toBeUndefined();
});

/** The page's `document.visibilityState` set to `state`, as a phone's app goes behind or comes back. */
function seen(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  onTestFinished(() => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

test.each([
  ["has no refresh, as one from before it", undefined],
  [
    "throws as refresh is called",
    () => {
      throw new Error("Not here");
    },
  ],
])(
  "on a phone whose app %s, an outdated computer says what is true, never getting Matter for good",
  async (_name, refresh) => {
    const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
    const bridge = { ...phone.bridge, computers: { ...phone.bridge.computers, refresh } };
    const { stand, said } = page(
      phoneDevice(bridge as unknown as typeof phone.bridge, pageStorage()),
    );
    await settle();
    stand({ kind: "outdated" });
    await settle();
    expect(said(STUDIO.id, "pairing")).toMatchObject({
      short: "Needs an update",
      check: "Update Matter on studio or mini, so both run the same version.",
      waits: false,
    });
  },
);

test("a phone looks only while its page is in front: one due while it is behind waits for its next turn in front", async () => {
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  const { stand } = page(phoneDevice(phone.bridge, pageStorage()));
  await settle();
  stand({ kind: "outdated" });
  expect(phone.asked.refreshes).toBe(1);
  // Behind: another computer turns outdated, and the look under way ends.
  seen("hidden");
  stand({ kind: "outdated" }, { kind: "outdated" });
  phone.looked();
  await settle();
  expect(phone.asked.refreshes).toBe(1);
  // Back in front: the one due is asked now.
  seen("visible");
  expect(phone.asked.refreshes).toBe(2);
});

test("a phone whose page starts behind asks nothing until it is in front", async () => {
  seen("hidden");
  const phone = scriptedPhone([answering(STUDIO), answering(MINI)]);
  const { stand } = page(phoneDevice(phone.bridge, pageStorage()));
  await settle();
  stand({ kind: "outdated" });
  expect(phone.asked.refreshes).toBe(0);
  seen("visible");
  expect(phone.asked.refreshes).toBe(1);
});
