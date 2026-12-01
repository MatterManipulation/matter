import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import {
  type Peer,
  type Served,
  type TailnetFailure,
  type Tailscale,
  TailscaleRefused,
} from "../src/door/tailnet.ts";

/** A fixture's name: no test reads a real tailnet's. */
export const NAME = "computer.example.ts.net";

/** What `tailscale status --json` prints for a computer signed in, with
 * HTTPS on: only the keys Matter reads, beside one it doesn't. */
export const RUNNING = JSON.stringify({
  Version: "1.90.0",
  BackendState: "Running",
  Self: { DNSName: `${NAME}.`, CapMap: { https: null } },
});

/** What `tailscale serve status --json` prints once
 * `tailscale serve --bg --https=<address> http://127.0.0.1:<door>` ran, in
 * the shape Tailscale keeps it (`ipn.ServeConfig`): the port's TCP handler
 * and its site's root. */
export const served = (address: number, door: number) =>
  JSON.stringify({
    TCP: { [address]: { HTTPS: true } },
    Web: { [`${NAME}:${address}`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${door}` } } } },
  });

/** A `tailscale` in `home`'s `bin`, which Matter's PATH puts first, that
 * prints `status` for `tailscale status` and `serve` for `tailscale serve
 * status`, and writes what it was asked beside itself, in `tailscale.asked`:
 * a shell script, so not on Windows. */
export async function tailscaleIn(
  home: string,
  { status = RUNNING, serve = "null" }: { status?: string; serve?: string } = {},
) {
  await mkdir(join(home, "bin"), { recursive: true });
  const file = join(home, "bin", "tailscale");
  await writeFile(
    file,
    `#!/bin/sh\necho "$@" >> "$0.asked"\nif [ "$1" = serve ]; then\ncat <<'EOF'\n${serve}\nEOF\nelse\ncat <<'EOF'\n${status}\nEOF\nfi\n`,
  );
  await chmod(file, 0o755);
}

/** A Tailscale of the test's own: its name, or a failure, the person's own
 * computers `peers` says, and a Serve that forwards to Matter once turned
 * on, until turned off, or refuses every turn, with Funnel on for Matter's
 * address when `funnel` says. Nothing runs. */
export const fakeTailscale = (
  name: Effect.Effect<string, TailnetFailure> = Effect.succeed(NAME),
  {
    refuses = false,
    funnel = false,
    taken = false,
    peers = Effect.succeed([]),
  }: {
    refuses?: boolean;
    funnel?: boolean;
    taken?: Served["taken"];
    peers?: Effect.Effect<readonly Peer[], TailnetFailure>;
  } = {},
): Tailscale => {
  let forwarding = false;
  return {
    name,
    peers,
    serving: (address) =>
      Effect.sync(() => ({ forwards: forwarding, taken, funnel: funnel && address })),
    serve: (on) =>
      refuses
        ? Effect.fail(new TailscaleRefused())
        : Effect.sync(() => {
            forwarding = on;
          }),
  };
};
