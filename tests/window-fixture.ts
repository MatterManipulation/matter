import type { Reached, WindowId } from "../src/renderer/window-area.ts";
import type { MatterState, QuarkDescriptor, QuarkManifest } from "../src/sdk/contracts.ts";
/** The computer the bridge fixture's page is on (`desktopBridge`): what a
 * test opens is there. A leaf, so a page fixture drawn in Chromium can use it. */
export const HERE = "00000000-0000-4000-8000-000000000001";

/** A quark as Matter lists it: ready, with neither backend nor window, from a
 * folder. A test gives what it is about. */
export const quarkOf = (
  id: string,
  manifest: Partial<QuarkManifest> = {},
  more: Partial<QuarkDescriptor> = {},
) =>
  ({
    installation: id,
    revision: "r1",
    enabled: true,
    status: "ready",
    run: "none",
    source: { kind: "folder", path: `/quarks/${id}` },
    ...more,
    manifest: {
      id,
      title: id,
      version: "1.0.0",
      kit: "2026.11.30.05",
      icon: "icon.svg",
      description: id,
      operations: [],
      ...manifest,
    },
  }) as QuarkDescriptor;
/** What the manifest of a quark with a window holds beside that. */
export const WITH_WINDOW = { renderer: "ui.js", window: { width: 600, height: 400 } } as const;

/** Matter's state with these quarks: ready, and nothing decided of what they may do. */
export const stateOf = (...quarks: QuarkDescriptor[]): MatterState => ({
  quarks,
  permissions: { installations: {}, seeWindows: true },
  hostStatus: "ready",
});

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
