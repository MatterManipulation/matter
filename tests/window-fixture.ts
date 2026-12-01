import type { Reached, WindowId } from "../src/renderer/window-area.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
/** The computer the bridge fixture's page is on (`desktopBridge`): what a
 * test opens is there. A leaf, so a page fixture drawn in Chromium can use it. */
export const HERE = "00000000-0000-4000-8000-000000000001";

/** A quark's window as it opens on `computer`. */
export const quarkWindow = (quarkId: string, number = 1, computer = HERE) => ({
  quarkId,
  number,
  computer,
});

/** `quarks` as the page reaches them, all on `computer`, which is connected. */
export const reached = (quarks: readonly QuarkDescriptor[], computer = HERE): Reached => ({
  quarks: quarks.map((quark) => ({ ...quark, computer })),
  computers: new Set([computer]),
});

/** Each of `ids`' computer, for an area a test writes whole. */
export const computersOf = (ids: readonly WindowId[], computer = HERE) =>
  Object.fromEntries(ids.map((id) => [id, computer]));
