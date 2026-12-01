// @vitest-environment jsdom

import {
  LoopbackContext,
  type LoopbackHost,
  type QuarkPeers,
  QuarkPeersContext,
  type QuarkRuns,
  QuarkRunsContext,
  QuarkWindowContext,
  type QuarkWindowPort,
  type WindowFrame,
  WindowFrameContext,
} from "@matter/ui/host";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { matterFailure } from "../src/sdk/coded-error.ts";
import { type LoopbackPort, useLoopbackPort } from "../src/sdk/loopback-port.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

class LoopbackNothing extends matterFailure<LoopbackNothing>()("LOOPBACK_NOTHING", {
  message: "Nothing on studio",
}) {}

const STUDIO = "0f9a3c1e-2b4d-4e6f-8a1b-3c5d7e9f1a2b";
const RUN = {} as QuarkWindowPort;

let root: Root;
let asked: string[];
/** Each forward as the host answers it, in order. */
let forwards: {
  answer: (port: number) => Promise<void>;
  refuse: (why: unknown) => Promise<void>;
  ends: (why: unknown) => Promise<void>;
}[];
let seen: LoopbackPort;
let reached: boolean;
let hear: () => void;

const host: LoopbackHost = {
  show: () => Promise.reject(new Error("No views here")),
  check: async () => {},
  hide: () => {},
  forward: (computer, installation, port, ended) => {
    asked.push(`forward ${computer} ${installation} ${port}`);
    return new Promise((resolve, reject) => {
      forwards.push({
        answer: (local) =>
          act(async () => resolve({ port: local, end: () => void asked.push(`end ${local}`) })),
        refuse: (why) => act(async () => reject(why)),
        ends: (why) => act(async () => ended(why)),
      });
    });
  },
};

beforeEach(() => {
  root = createRoot(document.createElement("div"));
  asked = [];
  forwards = [];
  reached = true;
  hear = () => {};
});
afterEach(() => act(() => root.unmount()));

const runs: QuarkRuns = {
  nameOf: () => "studio",
  runOf: () =>
    reached ? { kind: "reached", port: RUN, revision: "1" } : { kind: "waiting", revision: "1" },
  subscribe: (changed) => {
    hear = changed;
    return () => {};
  },
};

/** A part of studio's quark, drawn where the person is (`here`) or away. */
function Part({ port }: { port: number | undefined }) {
  seen = useLoopbackPort(port);
  return null;
}
const draw = (
  port: number | undefined,
  its: {
    here?: boolean;
    host?: LoopbackHost | null;
    inSight?: boolean;
    run?: QuarkWindowPort;
  } = {},
) => {
  const around = (children: ReactNode) => (
    <QuarkRunsContext value={runs}>
      <QuarkPeersContext
        value={
          {
            owner: {
              on: "studio-run",
              computer: STUDIO,
              name: "studio",
              icon: "desktop",
              installation: "devices-1",
              here: its.here ?? false,
            },
            all: [],
            unreached: [],
          } as unknown as QuarkPeers
        }
      >
        <QuarkWindowContext value={its.run ?? RUN}>
          <WindowFrameContext value={{ inSight: its.inSight ?? true } as WindowFrame}>
            <LoopbackContext value={its.host === undefined ? host : its.host}>
              {children}
            </LoopbackContext>
          </WindowFrameContext>
        </QuarkWindowContext>
      </QuarkPeersContext>
    </QuarkRunsContext>
  );
  return act(async () => root.render(around(<Part port={port} />)));
};

test("at the computer its own port is reached as it is, and nothing is asked", async () => {
  await draw(4100, { here: true });
  expect(seen).toEqual({ kind: "open", url: "http://127.0.0.1:4100" });
  await draw(undefined, { here: true });
  expect(seen).toEqual({ kind: "none" });
  expect(asked).toEqual([]);
});

test("where this device carries none (a phone, a browser elsewhere), it says so and asks nothing", async () => {
  await draw(4100, { host: null });
  expect(seen).toEqual({ kind: "unavailable" });
  expect(asked).toEqual([]);
});

test("away, it opens at a port here, for the window's computer, and is let go with the part", async () => {
  await draw(4100);
  expect(seen).toEqual({ kind: "opening" });
  expect(asked).toEqual([`forward ${STUDIO} devices-1 4100`]);
  await forwards[0]?.answer(5200);
  expect(seen).toEqual({ kind: "open", url: "http://127.0.0.1:5200" });
  act(() => root.unmount());
  expect(asked).toEqual([`forward ${STUDIO} devices-1 4100`, "end 5200"]);
  root = createRoot(document.createElement("div"));
});

test("answered after the part went, it is let go at once", async () => {
  await draw(4100);
  await draw(undefined);
  expect(seen).toEqual({ kind: "none" });
  await forwards[0]?.answer(5200);
  expect(asked).toEqual([`forward ${STUDIO} devices-1 4100`, "end 5200"]);
  expect(seen).toEqual({ kind: "none" });
});

test("another port, or another run, is carried anew, and the last one's address is shown no more", async () => {
  await draw(4100);
  await forwards[0]?.answer(5200);
  await draw(4101);
  expect(seen).toEqual({ kind: "opening" });
  expect(asked).toEqual([
    `forward ${STUDIO} devices-1 4100`,
    "end 5200",
    `forward ${STUDIO} devices-1 4101`,
  ]);
  await forwards[1]?.answer(5201);
  expect(seen).toEqual({ kind: "open", url: "http://127.0.0.1:5201" });
  await draw(4101, { run: {} as QuarkWindowPort });
  expect(seen).toEqual({ kind: "opening" });
  expect(asked.slice(3)).toEqual(["end 5201", `forward ${STUDIO} devices-1 4101`]);
});

test("it is let go while its run isn't reached, as its quark is turned off or its computer away, and opens again", async () => {
  await draw(4100);
  await forwards[0]?.answer(5200);
  await act(async () => {
    reached = false;
    hear();
  });
  expect(seen).toEqual({ kind: "opening" });
  expect(asked).toEqual([`forward ${STUDIO} devices-1 4100`, "end 5200"]);
  await act(async () => {
    reached = true;
    hear();
  });
  expect(asked.slice(2)).toEqual([`forward ${STUDIO} devices-1 4100`]);
});

test("it is let go while its window isn't in sight", async () => {
  await draw(4100);
  await forwards[0]?.answer(5200);
  await draw(4100, { inSight: false });
  expect(seen).toEqual({ kind: "none" });
  expect(asked).toEqual([`forward ${STUDIO} devices-1 4100`, "end 5200"]);
});

test("one that can't open, or ends by itself, says why, and again asks anew", async () => {
  await draw(4100);
  await forwards[0]?.refuse(new LoopbackNothing());
  const failed = seen;
  if (failed.kind !== "failed") throw new Error(`It is ${failed.kind}`);
  expect(failed.problem).toMatchObject({ code: "LOOPBACK_NOTHING", message: "Nothing on studio" });
  await act(async () => failed.again());
  expect(seen).toEqual({ kind: "opening" });
  await forwards[1]?.answer(5200);
  await forwards[1]?.ends(new LoopbackNothing());
  expect(seen.kind).toBe("failed");
  // Let go as well: nothing is left here of one that ended.
  expect(asked).toEqual([`forward ${STUDIO} devices-1 4100`, `forward ${STUDIO} devices-1 4100`]);
  act(() => root.unmount());
  expect(asked.at(-1)).toBe("end 5200");
  root = createRoot(document.createElement("div"));
});
