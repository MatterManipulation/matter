import { onTestFinished, vi } from "vitest";

/** Sockets opened to `name` go to loopback, as if the name resolved there,
 * for the test that calls it: the page still reads `name` as its host. */
export function resolvesToLoopback(name: string): void {
  const Real = globalThis.WebSocket;
  vi.stubGlobal(
    "WebSocket",
    class extends Real {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(String(url).replace(name, "127.0.0.1"), protocols);
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
}
