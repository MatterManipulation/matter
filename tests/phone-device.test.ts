import { expect, test } from "vitest";
import { removedWords } from "../src/contract/computers.ts";
import { phoneDevice } from "../src/renderer/phone-device.ts";
import { copiedLook } from "../src/renderer/phone-kept.ts";
import { type Appearance, DEFAULT_APPEARANCE, resolveTheme } from "../src/sdk/appearance.ts";
import { isIpcFailure } from "../src/sdk/ipc-failure.ts";
import {
  answering,
  computerNamed,
  DUSK,
  pageStorage,
  refusing,
  scriptedPhone,
} from "./phone-fixture.ts";

const STUDIO = computerNamed("studio", 1);
const COMPUTERS_LOOK: Appearance = {
  ...DEFAULT_APPEARANCE,
  theme: DUSK.id,
  font: "inter",
  density: "compact",
  shape: "square",
  mark: { size: 70 },
  backdrop: { quark: "appearance", name: "aurora" },
};

const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (cause) {
    return cause;
  }
  throw new Error("It didn't reject");
};

test("a bridge's code becomes the page's own failure and words, naming the computer as the roster does", async () => {
  const phone = scriptedPhone([refusing(STUDIO, "COMPUTER_UNREACHABLE")]);
  const device = phoneDevice(phone.bridge, pageStorage());
  if (device.computers.kind !== "pairing") throw new Error("A phone pairs");
  await device.computers.snapshot();
  const unreachable = await rejection(device.computers.ticket(STUDIO.id));
  expect(isIpcFailure(unreachable)).toBe(true);
  expect(unreachable).toMatchObject({
    code: "COMPUTER_UNREACHABLE",
    message: "Matter couldn't reach studio.",
  });
  expect((unreachable as { guidance: string }).guidance).toMatch(
    /^Check that Tailscale is on here/,
  );
  phone.change([refusing(STUDIO, "PHONE_SOMETHING_NEW")]);
  expect(await rejection(device.computers.ticket(STUDIO.id))).toMatchObject({
    code: "PHONE_SOMETHING_NEW",
    message: "Matter's app on this phone couldn't do that.",
  });
  phone.unreadable("COMPUTERS_UNREADABLE");
  expect(await device.computers.snapshot()).toMatchObject({
    ok: false,
    problem: { message: "This phone can't read the computers it reaches." },
  });
  // Native shells pass the computer's display name in `failure.computer`: keep it rather than falling back to "That computer".
  const namedBridge = {
    ...phone.bridge,
    computers: {
      ...phone.bridge.computers,
      ticket: async () => {
        throw { code: "COMPUTER_UNREACHABLE", computer: "Studio Mac" };
      },
    },
  };
  const namedDevice = phoneDevice(namedBridge, pageStorage());
  if (namedDevice.computers.kind !== "pairing") throw new Error("A phone pairs");
  expect(await rejection(namedDevice.computers.ticket(STUDIO.id))).toMatchObject({
    code: "COMPUTER_UNREACHABLE",
    message: "Matter couldn't reach Studio Mac.",
  });
});

test("Remove says what the computer answered the app, and anything else, an older app's nothing too, as unconfirmed", async () => {
  const phone = scriptedPhone([answering(STUDIO)]);
  let answer: unknown;
  const device = phoneDevice(
    { ...phone.bridge, computers: { ...phone.bridge.computers, remove: async () => answer } },
    pageStorage(),
  );
  if (device.computers.kind !== "pairing") throw new Error("A phone pairs");
  const { computers } = device;
  const words = async (said: unknown) => {
    answer = said;
    return removedWords(await computers.remove(STUDIO.id), STUDIO.name, "device");
  };
  expect(await words({ there: "unpaired" })).toBeUndefined();
  expect(await words({ there: "already" })).toBeUndefined();
  const unknown = removedWords({ there: "unconfirmed" }, STUDIO.name, "device");
  expect(unknown).toBe(
    "studio didn't confirm, so whether it still lists this device in its Settings → Connections isn't known: look there.",
  );
  expect(await words({ there: "unconfirmed" })).toBe(unknown);
  for (const nonsense of [
    undefined,
    null,
    "unpaired",
    {},
    { there: "notAsked" },
    { there: "gone" },
  ]) {
    expect(await words(nonsense)).toBe(unknown);
  }
});

test("a link the app won't open is said, not dropped", async () => {
  const device = phoneDevice(scriptedPhone().bridge, pageStorage());
  await device.openExternal("https://mattermanipulation.com");
  expect(await rejection(device.openExternal("file:///etc/hosts"))).toMatchObject({
    code: "PHONE_LINK_CANNOT_OPEN",
  });
});

test("a phone is one window, never full screen, with no path for a dropped file, its command key its system's", () => {
  const android = phoneDevice(scriptedPhone().bridge, pageStorage());
  expect(android.windowState).toEqual({ fullScreen: false });
  expect(android.pathOf(new File([], "a.txt"))).toBeNull();
  expect(android.inApp).toBe(false);
  expect(android.platform).toBe("android");
  const iphone = phoneDevice({ ...scriptedPhone().bridge, platform: "ios" }, pageStorage());
  expect(iphone.platform).toBe("darwin");
});

test("before it keeps a look a phone shows Matter's own theme, which comes with the page, on no background", () => {
  const { appearance } = phoneDevice(scriptedPhone().bridge, pageStorage());
  expect(appearance.snapshot.appearance).toEqual({ ...DEFAULT_APPEARANCE, backdrop: null });
  const painted = resolveTheme(appearance.snapshot, appearance.snapshot.appearance.theme);
  expect(painted).toMatchObject({ missing: false, theme: { id: "tokyo-night" } });
});

test("the chosen theme is kept with its palette: the phone opened again paints it with no computer", async () => {
  const storage = pageStorage();
  const first = phoneDevice(scriptedPhone().bridge, storage).appearance;
  if (first.keeps !== "palette") throw new Error("A phone keeps palettes");
  await first.save({ ...DEFAULT_APPEARANCE, theme: DUSK.id, backdrop: null }, DUSK, undefined);
  const again = phoneDevice(scriptedPhone().bridge, storage).appearance;
  const painted = resolveTheme(again.snapshot, again.snapshot.appearance.theme);
  expect(painted).toEqual({ theme: DUSK, missing: false });
});

test("the first computer's look is copied once, its theme with its palette and its background with it, the glass left the phone's; never again after", async () => {
  const storage = pageStorage();
  const look = phoneDevice(scriptedPhone().bridge, storage).appearance;
  if (look.keeps !== "palette") throw new Error("A phone keeps palettes");
  const told: string[] = [];
  look.onChange((snapshot) => told.push(snapshot.appearance.theme));
  await look.adopt({ ...COMPUTERS_LOOK, glass: { ...COMPUTERS_LOOK.glass, density: 0.9 } }, DUSK);
  expect(look.snapshot.appearance).toEqual(copiedLook(COMPUTERS_LOOK, DUSK).appearance);
  expect(look.snapshot.appearance).toMatchObject({
    theme: DUSK.id,
    font: "inter",
    density: "compact",
    shape: "square",
    mark: { size: 70 },
    backdrop: { quark: "appearance", name: "aurora" },
    glass: DEFAULT_APPEARANCE.glass,
  });
  // Another computer's, later or on the next open: the copy stays.
  await look.adopt({ ...COMPUTERS_LOOK, theme: "tokyo-night", density: "comfortable" }, DUSK);
  const reopened = phoneDevice(scriptedPhone().bridge, storage).appearance;
  if (reopened.keeps !== "palette") throw new Error("A phone keeps palettes");
  await reopened.adopt({ ...COMPUTERS_LOOK, shape: "rounded" }, DUSK);
  expect(reopened.snapshot.appearance.shape).toBe("square");
  expect(reopened.snapshot.appearance.density).toBe("compact");
  expect(told).toEqual([DUSK.id]);
});

test("a look the page's storage can't read shows Matter's own with a notice, and no copy goes over it", async () => {
  const storage = pageStorage({ "matter:look:v1": "{ not a look" });
  const look = phoneDevice(scriptedPhone().bridge, storage).appearance;
  if (look.keeps !== "palette") throw new Error("A phone keeps palettes");
  expect(look.snapshot.notices).toEqual([
    "This phone can't read the look you chose. Matter's own shows until you choose one here.",
  ]);
  expect(look.snapshot.appearance.theme).toBe("tokyo-night");
  await look.adopt(COMPUTERS_LOOK, DUSK);
  expect(look.snapshot.appearance.theme).toBe("tokyo-night");
  // A look the person chooses is kept over it.
  await look.save({ ...DEFAULT_APPEARANCE, theme: DUSK.id, backdrop: null }, DUSK, undefined);
  expect(look.snapshot.notices).toEqual([]);
  expect(JSON.parse(storage.held["matter:look:v1"] ?? "{}").theme.id).toBe(DUSK.id);
});

test("a look kept with a named mark size is refused as unreadable, while a width round-trips", async () => {
  const kept = { ...COMPUTERS_LOOK, backdrop: null };
  for (const size of ["small", "medium", "large"] as const) {
    const storage = pageStorage({
      "matter:look:v1": JSON.stringify({ appearance: { ...kept, mark: { size } }, theme: DUSK }),
    });
    const look = phoneDevice(scriptedPhone().bridge, storage).appearance;
    if (look.keeps !== "palette") throw new Error("A phone keeps palettes");
    expect(look.snapshot.notices).toHaveLength(1);
    expect(look.snapshot.appearance).toEqual({ ...DEFAULT_APPEARANCE, backdrop: null });
  }
  const storage = pageStorage({
    "matter:look:v1": JSON.stringify({ appearance: { ...kept, mark: { size: 52 } }, theme: DUSK }),
  });
  const look = phoneDevice(scriptedPhone().bridge, storage).appearance;
  if (look.keeps !== "palette") throw new Error("A phone keeps palettes");
  expect(look.snapshot.notices).toEqual([]);
  expect(look.snapshot.appearance).toEqual({ ...kept, mark: { size: 52 } });
});

test("storage that refuses a write says what to do, and the look shown stays the one kept", async () => {
  const look = phoneDevice(scriptedPhone().bridge, pageStorage({}, { write: true })).appearance;
  if (look.keeps !== "palette") throw new Error("A phone keeps palettes");
  expect(
    await rejection(look.save({ ...DEFAULT_APPEARANCE, theme: DUSK.id }, DUSK, undefined)),
  ).toMatchObject({
    code: "PHONE_STORAGE_WRITE_FAILED",
    message: "This phone couldn't keep the look you chose.",
    guidance: "Check that the phone has free space, then try again.",
  });
  expect(look.snapshot.appearance.theme).toBe("tokyo-night");
});

test("the view's preferences a phone can't read refuse a save until Restore defaults writes them anew", async () => {
  const storage = pageStorage({ "matter:view-preferences:v1": '{"send":5}' });
  const { viewPreferences } = phoneDevice(scriptedPhone().bridge, storage);
  expect(viewPreferences.snapshot).toEqual({
    ok: false,
    problem: { message: "This phone can't read your chat and view settings." },
  });
  expect(await rejection(viewPreferences.save({ wrapCode: true }))).toMatchObject({
    code: "PHONE_STORAGE_UNREADABLE",
  });
  expect(await viewPreferences.restoreDefaults()).toEqual({ ok: true, preferences: {} });
  await viewPreferences.save({ wrapCode: true, timeFormat: "system" });
  // Kept sparse, as a computer keeps its own: a default is left out.
  expect(viewPreferences.snapshot).toEqual({ ok: true, preferences: { wrapCode: true } });
  expect(JSON.parse(storage.held["matter:view-preferences:v1"] ?? "{}")).toEqual({
    wrapCode: true,
  });
});
