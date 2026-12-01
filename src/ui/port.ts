// A quark's window's port, as a test builds one (`testWindowPort`): the kit's
// version follows these types, and not the context that gives the port
// (`scope.tsx`), which is Matter's page's.

import type { ComputerIcon } from "../sdk/computer-icons.ts";

/** A failure as it reached the window: a coded one's code and words, and
 * its fields; one without a code is a bug. */
export interface WindowFailure {
  message: string;
  code?: string;
  guidance?: string;
  agentGuidance?: string;
  detail?: unknown;
}

/** How a quark's window reaches the run it is bound to, as the shell
 * supplies it: plain functions, so nothing of Matter's own code crosses
 * into the quark's. Matter draws a quark's UI only while the quark runs and
 * the window is bound to that run; a new run is a new port. */
export interface QuarkWindowPort {
  /** Hears a state member of the quark's own `service`: its value now,
   * during this call where the port has it, then each new one, until the
   * returned function is called; `lost` once it can't follow it any more
   * (the run stopped, a frame went missing), after which nothing more
   * arrives. The port keeps the value, so whoever listens again hears it.
   * A state with an input is heard with its `input`, as JSON: each input
   * is its own, followed only while it has a listener. */
  live(
    service: string,
    member: string,
    listener: { value(value: unknown): void; lost(failure: WindowFailure): void },
    input?: unknown,
  ): () => void;
  /** Resolves the next time a state it follows first has a value, is lost,
   * or is let go: whoever waits on a state reads it again then. A view that
   * waits holds nothing of the port meanwhile. */
  changed(): Promise<void>;
  /** Calls a method of the quark's own `service`; never rejects. `signal`
   * ends the wait, and the call. */
  call(
    service: string,
    member: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<{ ok: true; value?: unknown } | { ok: false; error: WindowFailure }>;
  /** The run's computer, said by a port drawn where nothing else says it: a
   * test's (`testWindowPort`), at the computer the person is at. Matter's
   * own ports leave it out: Matter says it around every window, card and
   * gluon, and where it doesn't, the person isn't there. */
  readonly computer?: {
    readonly on: string;
    readonly name: string;
    readonly icon: ComputerIcon;
    readonly here: boolean;
  };
}
