// A phone app's native half (`window.matterDevice`), scripted: its roster,
// told as it changes; each computer's ticket, which opens a served door on
// 127.0.0.1 as a computer's does, or refuses with the bridge's code; and what
// the page asked of it (pairing, removing). Its page storage is a map, which
// can refuse to read or write.
import * as Effect from "effect/Effect";
import type {
  Computer,
  ComputersView,
  ComputerTicket,
  ReachedComputer,
} from "../src/contract/computers.ts";
import type { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import type { MatterDevice } from "../src/renderer/phone-device.ts";
import type { PageStorage } from "../src/renderer/phone-kept.ts";
import type { AppearanceSnapshot, ThemeRecord } from "../src/sdk/appearance.ts";
import type { Shared, Touch } from "../src/ui/hand.ts";
import { served } from "./served-door.ts";

/** A quark's theme, as a computer's catalogue gives it: a file there, which
 * a phone keeps with its palette. */
export const DUSK: ThemeRecord = {
  id: "appearance/dusk",
  name: "Dusk",
  source: "quark",
  quark: { id: "appearance", title: "Appearance" },
  palette: {
    mode: "light",
    accent: "#aa5500",
    background: "#fff8ee",
    dark_background: "#eeddcc",
    darker_background: "#ddccbb",
    lighter_background: "#ffffff",
    foreground: "#221100",
    bright_foreground: "#000000",
    red: "#cc0000",
    yellow: "#cc9900",
    green: "#008800",
    blue: "#0044cc",
    cyan: "#008888",
    magenta: "#880088",
  },
};

/** A computer on the phone's roster, and how its ticket answers. */
export interface PhoneComputer {
  readonly computer: ReachedComputer;
  readonly ticket: () => Promise<ComputerTicket>;
}

/** A computer of this name, its ID made from its name. */
export const computerNamed = (name: string, n: number): ReachedComputer & Computer => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
  name,
  icon: "desktop",
  origin: `https://${name}.example.ts.net:4000`,
});

/** `computer`'s Matter on a door at 127.0.0.1, which a ticket of its own
 * opens: who it is, its look (`look`), and the presence a page says. Of
 * another build with `build`, whose door closes a page of this one. */
export async function servedComputer(
  computer: ReachedComputer,
  look?: AppearanceSnapshot,
  build = "tests",
): Promise<PhoneComputer & { readonly close: () => Promise<void> }> {
  const door = makeDoor<Connections>(() => {});
  door.read(
    "matter.computer",
    Effect.succeed({ id: computer.id, name: computer.name, icon: "desktop" }),
  );
  if (look) door.read("matter.appearance.snapshot", Effect.succeed(look));
  door.answer("matter.presence", () => Effect.void);
  const at = await served(door, undefined, undefined, false, { build });
  return {
    computer,
    ticket: async () => {
      const { door: address, ticket } = at.start();
      return { door: address, ticket };
    },
    close: at.close,
  };
}

/** `computer`, whose ticket the bridge refuses with `code`, as its own half
 * does: a code and the computer, no words. */
export const refusing = (computer: ReachedComputer, code: string): PhoneComputer => ({
  computer,
  ticket: () => Promise.reject({ code, computer: computer.id }),
});

/** `computer`, whose ticket hasn't answered yet. */
export const answering = (computer: ReachedComputer): PhoneComputer => ({
  computer,
  ticket: () => new Promise(() => {}),
});

/** The phone's native half over `roster`, and what the page asked of it. */
export function scriptedPhone(roster: readonly PhoneComputer[] = []) {
  let now: readonly PhoneComputer[] = roster;
  let view: ComputersView | undefined;
  const listeners = new Set<(view: ComputersView) => void>();
  const asked = {
    pairs: 0,
    removed: [] as string[],
    opened: [] as string[],
    touches: [] as Touch[],
    shared: [] as Shared[],
    refreshes: 0,
  };
  /** Each refresh asked and not yet answered: the test answers it. */
  const looking: (() => void)[] = [];
  let online = true;
  const networkListeners = new Set<(online: boolean) => void>();
  const viewOf = (): ComputersView =>
    view ?? { ok: true, computers: now.map((each) => each.computer) };
  const tell = () => {
    for (const listener of listeners) listener(viewOf());
  };
  const bridge: MatterDevice = {
    kind: "phone",
    platform: "android",
    served: { files: "https://files.phone.local", apps: "https://apps.phone.local" },
    computers: {
      snapshot: async () => viewOf(),
      onChange: (listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      remove: async (id) => {
        asked.removed.push(id);
        now = now.filter((each) => each.computer.id !== id);
        tell();
      },
      ticket: (id) => {
        const found = now.find((each) => each.computer.id === id);
        return found ? found.ticket() : Promise.reject({ code: "COMPUTER_NOT_ADDED" });
      },
      pair: async () => {
        asked.pairs += 1;
      },
      refresh: () => {
        asked.refreshes += 1;
        return new Promise<void>((done) => void looking.push(done));
      },
    },
    openExternal: async (url) => {
      asked.opened.push(url);
      return url.startsWith("https:");
    },
    network: {
      online: () => online,
      onChange: (listener) => {
        networkListeners.add(listener);
        return () => void networkListeners.delete(listener);
      },
    },
    haptic: (touch) => void asked.touches.push(touch),
    share: async (what) => {
      asked.shared.push(what);
      return true;
    },
  };
  return {
    bridge,
    asked,
    /** The roster changed, as a pairing or a removal elsewhere changes it. */
    change: (next: readonly PhoneComputer[]) => {
      now = next;
      tell();
    },
    /** The phone's network comes or goes, as the shell tells it. */
    network: (next: boolean) => {
      online = next;
      for (const listener of networkListeners) listener(next);
    },
    /** The app has looked for the page its computers offer, and found none newer. */
    looked: () => {
      for (const done of looking.splice(0)) done();
    },
    /** The roster can't be read, as the bridge says it. */
    unreadable: (code: string) => {
      view = { ok: false, problem: { code, message: "", guidance: "" } };
      tell();
    },
  };
}

/** The page's storage as a map: what it holds, and whether it reads or writes. */
export function pageStorage(
  held: Record<string, string> = {},
  refuses: { read?: boolean; write?: boolean } = {},
): PageStorage & { readonly held: Record<string, string> } {
  return {
    held,
    getItem: (key) => {
      if (refuses.read) throw new Error("storage can't be read");
      return held[key] ?? null;
    },
    setItem: (key, value) => {
      if (refuses.write) throw new Error("storage is full");
      held[key] = value;
    },
    removeItem: (key) => {
      if (refuses.write) throw new Error("storage is full");
      delete held[key];
    },
  };
}
