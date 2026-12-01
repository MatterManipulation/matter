import * as Effect from "effect/Effect";
import type { Sides } from "../src/door/connection.ts";
import type { Presence } from "../src/sdk/desktop.ts";

/** How a test's own client reaches it: what it hears is kept in `heard`, and
 * its presence is what it last said, visible and focused at first. */
export function testSides(presence: Presence = { visible: true, focused: true }) {
  const heard: unknown[][] = [];
  let now = presence;
  const sides: Sides = {
    send: (path, args) => heard.push([path, ...args]) > 0,
    ask: (path) => Effect.die(new Error(`A test's client isn't asked ${path}`)),
    presence: () => now,
    report: (said) => {
      now = said;
    },
  };
  return { sides, heard };
}

/** What a connection heard on one push's path, each push's arguments. */
export const heardOn = (heard: readonly unknown[][], path: string) =>
  heard.filter(([each]) => each === path).map(([, ...args]) => args);
