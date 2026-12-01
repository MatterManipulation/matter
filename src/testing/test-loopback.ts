// A test double for Matter's loopback carrier (`LoopbackContext`): what
// `<LoopbackView>` and `useLoopbackPort` reach for when showing another
// computer's localhost page or forwarded port, without touching
// `@matter/ui/host`. Every operation rejects unless explicitly configured so an
// unreachable remote page never looks open by default.
import { LoopbackContext, type LoopbackHost } from "@matter/ui/host";
import { createElement, type ReactElement, type ReactNode } from "react";

/** One active loopback port forward returned by `testLoopback`'s `forward`. */
export interface TestLoopbackForward {
  readonly port: number;
  end(): void;
}

export interface TestLoopbackOptions {
  /** Partition for a remote computer's `<LoopbackView>`; rejects unless stated. */
  readonly show?: (computer: string) => Promise<string>;
  /** Reachability check for a remote loopback URL; rejects unless stated. */
  readonly check?: (computer: string, url: string) => Promise<void>;
  /** Called when `<LoopbackView>` releases a computer's session. */
  readonly hide?: (computer: string) => void;
  /** Carries a remote quark's offered port to a local port (`useLoopbackPort`); rejects unless stated. */
  readonly forward?: (
    computer: string,
    installation: string,
    port: number,
    ended: (why: unknown) => void,
  ) => Promise<TestLoopbackForward>;
}

/**
 * Stand-in for Matter's loopback host in a window test: `wrap(children)`
 * decorates views using `<LoopbackView>` or `useLoopbackPort`. `show`, `check`
 * and `forward` reject unless explicitly configured; omit the wrapper to test
 * a device that carries no loopback (such as a phone).
 */
export function testLoopback(options: TestLoopbackOptions = {}) {
  const host: LoopbackHost = {
    show:
      options.show ??
      ((computer) =>
        Promise.reject(
          new Error(`Loopback session for ${computer} is not configured in this test.`),
        )),
    check:
      options.check ??
      ((computer, url) =>
        Promise.reject(
          new Error(`Loopback check for ${computer} (${url}) is not configured in this test.`),
        )),
    hide: options.hide ?? (() => {}),
    forward:
      options.forward ??
      ((computer, _installation, port) =>
        Promise.reject(
          new Error(
            `Loopback port forwarding for ${computer}:${port} is not configured in this test.`,
          ),
        )),
  };
  return {
    /** Decorates `children` with this loopback host. */
    wrap: (children: ReactNode): ReactElement =>
      createElement(LoopbackContext.Provider, { value: host }, children),
  };
}
