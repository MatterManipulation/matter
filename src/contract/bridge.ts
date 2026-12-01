import type { Shape } from "./frames.ts";

/** How a client reaches the server: over the door's socket. */
export interface Transport {
  /** A request's reply; rejects with its failure (`IpcFailure`). An abort of
   * `signal` cancels it, which its handler answers as it says. */
  readonly request: (channel: string, args: unknown[], signal?: AbortSignal) => Promise<unknown>;
  /** A read's value now: as the connection last heard it. */
  readonly read: (channel: string) => unknown;
  /** Hears a push; the answer stops hearing it. */
  readonly listen: (channel: string, listener: (...args: unknown[]) => void) => () => void;
}

/** One global's bridge object, built from the table's shape (`IPC` in
 * `channels.ts`): what is a request, a read or a push, and by which channel,
 * is the table's to say. A request's last argument, when it is an
 * `AbortSignal`, is its caller's signal, which stays on this side. */
export function bridge(
  shape: Shape,
  global: Shape[number]["global"],
  transport: Transport,
): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const entry of shape.filter((each) => each.global === global)) {
    let at = root;
    for (const key of entry.path.slice(0, -1)) {
      at[key] ??= {};
      at = at[key] as Record<string, unknown>;
    }
    const channel = [global, ...entry.path].join(".");
    const key = entry.path.at(-1) as string;
    // A read is read anew each time: its connection keeps it current.
    if (entry.kind === "read") {
      Object.defineProperty(at, key, { enumerable: true, get: () => transport.read(channel) });
      continue;
    }
    at[key] =
      entry.kind === "request"
        ? (...args: unknown[]) => {
            const signal = args.at(-1);
            return signal instanceof AbortSignal
              ? transport.request(channel, args.slice(0, -1), signal)
              : transport.request(channel, args);
          }
        : (listener: (...args: unknown[]) => void) => transport.listen(channel, listener);
  }
  return root;
}
