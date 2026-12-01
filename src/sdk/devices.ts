import type { Problem } from "./problems.ts";

/** How long a pairing link works once it is made: five minutes. */
export const PAIRING_LINK_MS = 5 * 60 * 1000;

/** How long a paired device stays paired unused: 400 days from when a page
 * of it was last let in, or from its pairing, the most Chromium keeps a
 * cookie. Past it, the device is refused and unpaired. */
export const DEVICE_UNUSED_MS = 400 * 24 * 60 * 60 * 1000;

/** A device the person paired, as Settings → Connections lists it. */
export interface PairedDevice {
  readonly id: string;
  /** Its browser's name for it as it paired ("iPhone, Safari"), or the
   * person's since. */
  readonly name: string;
  /** When it paired, in milliseconds since 1970. */
  readonly paired: number;
  /** When a page of it was first let in on the last day one was; none
   * while it hasn't been since it paired. */
  readonly used?: number;
  /** The address it last came from, as Tailscale Serve said it
   * ("100.101.102.103"); none when nothing said one. */
  readonly from?: string;
  /** Another computer's Matter, by the ID it said it has as it paired or
   * bought a ticket since; none for a phone. Self-said: it groups that
   * computer's rows and lets nothing in. */
  readonly computer?: string;
  /** Whether a page of it is open now. */
  readonly connected: boolean;
}

/** The devices the person paired: none can be listed, let in or paired
 * while their record can't be read. */
export type DevicesView =
  | { readonly ok: true; readonly devices: readonly PairedDevice[] }
  | { readonly ok: false; readonly problem: Problem };

/** What the person does on the computer before Tailscale can carry devices
 * to Matter: install it, sign in to it, turn on its HTTPS addresses, or
 * restart it when it doesn't answer. */
export type ReachStep = "install" | "signIn" | "https" | "restart";

/** Whether the person's devices can reach Matter, as Tailscale says it when
 * Settings → Connections asks: a step first; ready, with Serve not
 * forwarding Matter's address to it; Funnel on for that address; that
 * address forwarded elsewhere on this computer; or on.
 * Each but a step carries the address devices open Matter at once it is
 * on, and `command`, what a terminal on the computer runs: Funnel off, or
 * the forward turned the other way. */
export type DevicesReach =
  | { readonly kind: "step"; readonly step: ReachStep }
  /** Tailscale Funnel is on for Matter's address: open to the internet, so
   * nothing pairs; `command` turns Funnel off there. */
  | { readonly kind: "funnel"; readonly address: string; readonly command: string }
  /** Serve sends Matter's address to another Matter on this computer, or
   * (with `command`, which frees it) another program: Matter neither takes
   * it nor turns it off. */
  | { readonly kind: "taken"; readonly command?: string }
  /** What Serve does with Matter's address couldn't be read, or is
   * something Matter doesn't read (a file, text, another host, a plain TCP
   * forward): Matter turns nothing of it, and the page offers to read again. */
  | { readonly kind: "unknown" }
  | {
      readonly kind: "command";
      readonly address: string;
      readonly command: string;
      /** The switch is on, and Tailscale refused the forward as Matter started. */
      readonly refused?: true;
    }
  | { readonly kind: "address"; readonly address: string; readonly command: string };
