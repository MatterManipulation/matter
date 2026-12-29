import { onTestFinished } from "vitest";
import type { Computer } from "../src/contract/computers.ts";
import { deviceOf, type ReachingDevice } from "../src/renderer/bridges.ts";
import type { Connection } from "../src/renderer/connections.ts";
import { type ReachLife, reach } from "../src/renderer/reach.ts";
import { desktopBridge } from "./bridge-fixture.ts";
import type { served } from "./served-door.ts";

/** The page reaching `computer` through the door `door` gives at each try,
 * `connection` hearing what it holds. Nothing it waits for ends by itself but
 * what `after` runs; while `asleep`, no ticket comes, nor a refusal. */
export function reached(
  computer: Computer,
  door: () => Awaited<ReturnType<typeof served>>,
  connection: (now: Connection | null) => void,
  {
    asleep = () => false,
    lost,
    after = () => () => {},
  }: {
    asleep?: () => boolean;
    lost?: (...said: unknown[]) => Promise<void>;
    after?: ReachLife["after"];
  } = {},
) {
  const own = deviceOf(desktopBridge(), undefined);
  if (own.computers.kind !== "link") throw new Error("Not Matter's window");
  const device: ReachingDevice = {
    ...own,
    computers: {
      ...own.computers,
      ticket: async () => {
        if (asleep()) return new Promise<never>(() => {});
        const { door: at, ticket } = door().start();
        return { door: at, ticket };
      },
      ...(lost ? { lost } : {}),
    },
  };
  const reaching = reach(
    { ...computer, origin: `https://${computer.name}.example.ts.net:4000` },
    device,
    "this-build",
    { state: () => {}, connection, trying: () => {} },
    {
      after,
      shows: () => true,
      focused: () => true,
      onPresence: () => () => {},
      onNetwork: () => () => {},
      random: () => 0,
    },
  );
  onTestFinished(reaching.stop);
  return reaching;
}
