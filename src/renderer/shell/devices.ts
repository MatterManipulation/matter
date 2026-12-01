import * as Atom from "effect/reactivity/Atom";
import type { DevicesView } from "../../sdk/devices.ts";
import { type Fact, type Pushes, pushed } from "./main.ts";
import { matterOn } from "./registry.tsx";

/** A computer the page holds no connection to lists no devices. */
const UNLISTED: Pushes<DevicesView> = {
  snapshot: () => new Promise(() => {}),
  subscribe: () => () => {},
};

/** The devices the person paired with a computer: asked as Settings →
 * Connections first opens, then each change it tells every page. */
export const devicesAtom = Atom.family((computer: string) =>
  pushed((get) => {
    const devices = matterOn(get, computer)?.devices;
    return devices ? { snapshot: devices.snapshot, subscribe: devices.onChange } : UNLISTED;
  }),
);

/** When the person's link stops working, by this page's clock, from how
 * long main says it has left as it is read and at each change; null while
 * there is none. One fact for every page of a computer, whichever made it. */
export const linkAtom = Atom.family(
  (computer: string): Fact<number | null> =>
    pushed((get) => {
      const devices = matterOn(get, computer)?.devices;
      if (!devices) return UNLISTED_LINK;
      const until = (left: number | null) => (left === null ? null : Date.now() + left);
      return {
        snapshot: () => devices.linkLeft().then(until),
        subscribe: (listener) => devices.onLink((left) => listener(until(left))),
      };
    }),
);
const UNLISTED_LINK: Pushes<number | null> = {
  snapshot: () => new Promise(() => {}),
  subscribe: () => () => {},
};

/** A link Matter's agent asked the person to pair a device with, and when
 * it came: Settings → Connections shows it in a sheet with nothing to
 * copy until it closes, which ends the link. Only Matter's window is sent one. */
export interface AskedLink {
  readonly link: string;
  readonly asked: number;
}
/** The link an agent asked for, by the computer that made it: Connections
 * draws it only while Settings is at that computer, and its Done, or turning
 * Settings to another, ends it there. */
export const askedLinkAtom = Atom.family((_computer: string) =>
  Atom.keepAlive(Atom.make<AskedLink | undefined>(undefined)),
);
