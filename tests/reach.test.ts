import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { expect, onTestFinished, test } from "vitest";
import type { Standing } from "../src/contract/computers.ts";
import { type Shape, written } from "../src/contract/frames.ts";
import { BUILD_CLOSE } from "../src/contract/start.ts";
import type { ReachingDevice } from "../src/renderer/bridges.ts";
import { PROBE_LIMIT_MS, TAILNET_PROBE_LIMIT_MS } from "../src/renderer/come-back.ts";
import {
  COMPUTER_RETRY_CAP_MS,
  NETWORK_TRY_GAP_MS,
  RECONNECTING_FOR_MS,
  type ReachLife,
  reach,
} from "../src/renderer/reach.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { resolvesToLoopback } from "./loopback-name.ts";

const STUDIO = {
  id: "6f1d2c1e-8a4b-4c55-9d0e-2b7a3f4c5d6e",
  name: "studio",
  origin: "https://studio.example.ts.net:4000",
};
const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

/** A door on loopback that takes a socket's upgrade and then does `then` to
 * it: sends nothing, or closes it with a code. */
async function door(then: (socket: Socket) => void) {
  const server = createServer();
  const sockets = new Set<Socket>();
  server.on("upgrade", (request, socket: Socket) => {
    sockets.add(socket);
    const key = request.headers["sec-websocket-key"] ?? "";
    const accept = createHash("sha1").update(`${key}${GUID}`).digest("base64");
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    then(socket);
  });
  await new Promise<void>((listening) => server.listen(0, "127.0.0.1", listening));
  onTestFinished(
    () =>
      new Promise<void>((closed) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => closed());
      }),
  );
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  return `ws://127.0.0.1:${address.port}/`;
}

/** A close frame of `code`, unmasked, as a server sends it. */
const closeFrame = (code: number) => Buffer.from([0x88, 0x02, code >> 8, code & 0xff]);

/** Each change the page made: a state it said, a wait it began. */
let changed: (() => void) | undefined;
const change = () => {
  changed?.();
  changed = undefined;
};
/** Waits for `holds`, which each change reads again. */
const until = async (holds: () => boolean) => {
  while (!holds()) await new Promise<void>((resolve) => (changed = resolve));
};

/** A page's life the test steps: nothing waits by itself; the page shows,
 * with the focus, until the test says otherwise. */
function steppedLife(random = 0) {
  const waiting: { ms: number; then: () => void }[] = [];
  const page = { shows: true, focused: true };
  const heard = new Set<() => void>();
  const network = new Set<() => void>();
  /** The page showing or focused as `next` says, as its browser tells it. */
  const become = (next: Partial<typeof page>) => {
    Object.assign(page, next);
    for (const each of [...heard]) each();
  };
  const life: ReachLife = {
    after: (ms, then) => {
      const entry = { ms, then };
      waiting.push(entry);
      change();
      return () => {
        const at = waiting.indexOf(entry);
        if (at >= 0) waiting.splice(at, 1);
      };
    },
    shows: () => page.shows,
    focused: () => page.focused,
    onPresence: (each) => {
      heard.add(each);
      return () => void heard.delete(each);
    },
    onNetwork: (each) => {
      network.add(each);
      return () => void network.delete(each);
    },
    random: () => random,
  };
  /** The network comes back, as the browser tells it. */
  const networkBack = () => {
    for (const each of [...network]) each();
  };
  /** Ends the wait of `ms` now, as its time had come. */
  const step = (ms: (each: number) => boolean) => {
    const next = waiting.find((each) => ms(each.ms));
    if (!next) throw new Error("Nothing waits so");
    waiting.splice(waiting.indexOf(next), 1);
    next.then();
  };
  /** The waits before a try again: none of a probe's. */
  // No page here connects, so no presence is paced: what isn't a first
  // frame's limit or the network's floor is a try again.
  const retries = () =>
    waiting.filter(({ ms }) => ms !== PROBE_LIMIT_MS && ms !== NETWORK_TRY_GAP_MS);
  return { life, waiting, step, retries, become, networkBack };
}

/** The page's reaching of `door`, by tickets this computer's server sells. */
function reaching(
  at: string,
  life: ReachLife,
  ticket: () => Promise<{ door: string; ticket: string }> = async () => ({ door: at, ticket: "t" }),
) {
  const states: Standing["kind"][] = [];
  const tickets: number[] = [];
  /** Each time it said a try began (true) or ended (false). */
  const trying: boolean[] = [];
  const own = {
    computers: {
      ticket: () => {
        tickets.push(tickets.length + 1);
        change();
        return ticket();
      },
    },
    served: { files: "", apps: "" },
    windowState: { fullScreen: false },
    platform: "linux",
    pathOf: () => null,
    inApp: true,
    openExternal: async () => {},
    keepDrafts: async () => {},
  } as unknown as ReachingDevice;
  const reacher = reach(
    STUDIO,
    own,
    "build",
    {
      state: (state) => {
        states.push(state.kind);
        change();
      },
      connection: () => {},
      trying: (now) => {
        trying.push(now);
        change();
      },
    },
    life,
  );
  onTestFinished(reacher.stop);
  return { states, tickets, trying, tryNow: reacher.tryNow };
}

test("a socket that opens and never sends its first frame is given up at a probe's limit, as not reachable, and tried again", async () => {
  const at = await door(() => {});
  const { life, waiting, step, retries } = steppedLife();
  const page = reaching(at, life);
  await until(() => waiting.some(({ ms }) => ms === PROBE_LIMIT_MS));
  expect(page.states).toEqual(["connecting"]);
  step((ms) => ms === PROBE_LIMIT_MS);
  expect(page.states).toEqual(["connecting", "unreachable"]);
  expect(retries()).toHaveLength(1);
});

test("a computer over the person's Tailscale network may take fifteen seconds to send its first frame", async () => {
  const at = await door(() => {});
  const name = "studio.example.ts.net";
  resolvesToLoopback(name);
  const { life, waiting } = steppedLife();
  reaching(at.replace("127.0.0.1", name), life);
  await until(() => waiting.length > 0);
  expect(waiting.map(({ ms }) => ms)).toEqual([TAILNET_PROBE_LIMIT_MS]);
});

test("a computer of another build reads as needing an update, and is tried again a minute on", async () => {
  const at = await door((socket) => socket.end(closeFrame(BUILD_CLOSE)));
  const { life, step, retries } = steppedLife();
  const page = reaching(at, life);
  await until(() => page.states.includes("outdated"));
  // At the cap from the first: half of it, with this test's jitter of none.
  expect(retries().map(({ ms }) => ms)).toEqual([COMPUTER_RETRY_CAP_MS / 2]);
  step((ms) => ms === COMPUTER_RETRY_CAP_MS / 2);
  await until(() => page.tickets.length === 2);
  // Tried again, it doesn't flicker back to Connecting.
  expect(page.states.filter((kind) => kind === "connecting")).toHaveLength(1);
});

/** A ticket this computer's server can't get: the other computer is asleep. */
const asleep = () =>
  Promise.reject({ [IPC_FAILURE]: true, code: "COMPUTER_UNREACHABLE", message: "No answer" });

test("another computer that stays unreachable is asked again doubling to five seconds while the page is in front, and to twenty while it is hidden, never more often", async () => {
  /** The waits of nine tries, each at its ceiling (the most jitter there
   * is): set while the page is in front, or, `hidden`, while it is hidden,
   * as it is from each try until it shows again and so tries the next. */
  const waitsOf = async (hidden: boolean) => {
    const { life, retries, step, become } = steppedLife(1);
    const page = reaching("ws://127.0.0.1:1/", life, () => {
      if (hidden) become({ shows: false, focused: false });
      return asleep();
    });
    const waits: number[] = [];
    for (let tries = 1; tries <= 9; tries++) {
      await until(() => page.tickets.length === tries && retries().length === 1);
      const [wait] = retries();
      waits.push(wait?.ms ?? 0);
      if (hidden) become({ shows: true, focused: true });
      else step((ms) => ms === wait?.ms);
    }
    return waits;
  };
  expect(await waitsOf(false)).toEqual([1000, 2000, 4000, 5000, 5000, 5000, 5000, 5000, 5000]);
  expect(await waitsOf(true)).toEqual([1000, 2000, 4000, 8000, 16000, 20000, 20000, 20000, 20000]);
});

test("the page coming back to the front tries a waiting computer at once, once per return", async () => {
  const { life, retries, become } = steppedLife();
  const page = reaching("ws://127.0.0.1:1/", life, () =>
    page.tickets.length === 1 ? asleep() : new Promise(() => {}),
  );
  await until(() => retries().length === 1);
  // Its focus going and coming back: tried now, not a minute on.
  become({ focused: false });
  expect(page.tickets).toHaveLength(1);
  become({ focused: true });
  expect(page.tickets).toHaveLength(2);
  // A second return while that try is out starts no second one.
  become({ shows: false, focused: false });
  become({ shows: true, focused: true });
  expect(page.tickets).toHaveLength(2);
});

test("hidden, a computer whose wait is over is tried then, the page showing or not", async () => {
  const { life, step, retries, become } = steppedLife();
  const page = reaching("ws://127.0.0.1:1/", life, asleep);
  await until(() => retries().length === 1);
  become({ shows: false, focused: false });
  const [wait] = retries();
  step((ms) => ms === wait?.ms);
  await until(() => page.tickets.length === 2);
  expect(page.tickets).toHaveLength(2);
});

test("a ticket refused as another computer's reads so, and waits for the person, not the timer", async () => {
  const { life, retries } = steppedLife();
  const page = reaching("ws://127.0.0.1:1/", life, () =>
    Promise.reject({ [IPC_FAILURE]: true, code: "COMPUTER_NOT_THE_SAME", message: "Refused" }),
  );
  await until(() => page.states.includes("another"));
  expect(page.states).toEqual(["connecting", "another"]);
  expect(retries()).toEqual([]);
  expect(page.tickets).toHaveLength(1);
});

test("what doesn't answer as Matter, as a gateway answers for a Matter that ended with its forward up, is not reachable and asked again in seconds", async () => {
  const { life, retries } = steppedLife();
  const page = reaching("ws://127.0.0.1:1/", life, () =>
    Promise.reject({ [IPC_FAILURE]: true, code: "COMPUTER_ANSWERED_WRONG", message: "Refused" }),
  );
  await until(() => page.states.includes("unreachable"));
  expect(page.states).toEqual(["connecting", "unreachable"]);
  expect(retries()).toHaveLength(1);
  expect(retries()[0]?.ms).toBeLessThan(COMPUTER_RETRY_CAP_MS / 2);
  expect(page.tickets).toHaveLength(1);
});

test("each try is said while under way, its own or asked; Try now ends the wait at once, starts no second, and leaves the backoff where it was", async () => {
  const { life, step, retries } = steppedLife();
  const page = reaching("ws://127.0.0.1:1/", life, asleep);
  await until(() => page.tickets.length === 1 && retries().length === 1);
  expect(page.trying).toEqual([true, false]);
  const first = retries()[0]?.ms ?? 0;
  // Its own try again, after its wait, is said too.
  step((ms) => ms === first);
  await until(() => page.tickets.length === 2 && retries().length === 1);
  expect(page.trying).toEqual([true, false, true, false]);
  const second = retries()[0]?.ms ?? 0;
  page.tryNow();
  expect(page.tickets).toHaveLength(3);
  expect(page.trying.at(-1)).toBe(true);
  // Where it stands doesn't flicker: the try says it is under way.
  expect(page.states).toEqual(["connecting", "unreachable", "unreachable"]);
  // While that try is under way, Try now starts no second one.
  page.tryNow();
  expect(page.tickets).toHaveLength(3);
  // The wait after it is the next of the backoff, not its start.
  await until(() => page.trying.at(-1) === false && retries().length === 1);
  expect([first, second, retries()[0]?.ms]).toEqual([first, first * 2, first * 4]);
});

test("a try refused because the computer was removed here ends as under way no longer", async () => {
  const { life, retries } = steppedLife();
  const page = reaching("ws://127.0.0.1:1/", life, () =>
    Promise.reject({ [IPC_FAILURE]: true, code: "COMPUTER_NOT_ADDED", message: "Removed" }),
  );
  await until(() => page.tickets.length === 1);
  // Its refusal settles before the next turn of the page.
  await new Promise<void>((settled) => setTimeout(settled, 0));
  expect(page.trying).toEqual([true, false]);
  expect(page.states).toEqual(["connecting"]);
  expect(retries()).toEqual([]);
});

test("a network that comes and goes ends a computer's wait once; a return inside ten seconds tries at their end, the backoff kept", async () => {
  const { life, step, retries, networkBack } = steppedLife();
  const page = reaching("ws://127.0.0.1:1/", life, asleep);
  await until(() => retries().length === 1);
  const [first] = retries();
  networkBack();
  await until(() => page.tickets.length === 2);
  await until(() => retries().length === 1);
  // Its ladder kept: the next wait is longer than the first.
  const [second] = retries();
  expect(second?.ms).toBeGreaterThan(first?.ms ?? 0);
  networkBack();
  networkBack();
  expect(page.tickets).toHaveLength(2);
  step((ms) => ms === NETWORK_TRY_GAP_MS);
  await until(() => page.tickets.length === 3);
  expect(page.tickets).toHaveLength(3);
});

test("a network wake aborts a hung handshake and retries immediately; going offline pauses retries until the network returns", async () => {
  const at = await door(() => {});
  const { life, waiting, networkBack } = steppedLife();
  const states: Standing["kind"][] = [];
  let tickets = 0;
  const own = {
    computers: {
      ticket: async () => {
        tickets += 1;
        return { door: at, ticket: `t${tickets}` };
      },
    },
  } as unknown as ReachingDevice;
  const reacher = reach(
    STUDIO,
    own,
    "build",
    {
      state: (state) => {
        states.push(state.kind);
        change();
      },
      connection: () => {},
      trying: () => {},
    },
    life,
  );
  onTestFinished(reacher.stop);
  await until(() => waiting.some(({ ms }) => ms === PROBE_LIMIT_MS));
  expect(tickets).toBe(1);
  // Network changes while firstFrame is still hung: aborts stale handshake and starts a fresh try.
  networkBack();
  await until(() => tickets === 2);
  expect(tickets).toBe(2);
  // Going offline retires the in-flight attempt and pauses retries without arming timers.
  reacher.networkOffline();
  expect(states.at(-1)).toBe("unreachable");
  expect(waiting).toEqual([]);
  // Explicit Try now still attempts while offline (e.g. local LAN without public internet).
  reacher.tryNow();
  await until(() => tickets === 3);
  expect(tickets).toBe(3);
  // Going offline again and coming back online resumes immediately.
  reacher.networkOffline();
  reacher.networkWake();
  await until(() => tickets === 4);
  expect(tickets).toBe(4);
});

/** Wraps a binary payload as a single unmasked server WebSocket frame. */
const binaryFrame = (payload: Uint8Array) => {
  const len = payload.byteLength;
  const header =
    len < 126 ? Buffer.from([0x82, len]) : Buffer.from([0x82, 126, (len >> 8) & 0xff, len & 0xff]);
  return Buffer.concat([header, payload]);
};

test("a live connection that drops caps retries at two seconds while reconnecting in front, then returns to five seconds", async () => {
  const shape: Shape = [
    { global: "matter", path: ["presence"], kind: "request" },
    { global: "matter", path: ["onComputer"], kind: "push" },
  ];
  let drop: (() => void) | undefined;
  const at = await door((socket) => {
    socket.write(
      binaryFrame(
        written({
          type: "snapshot",
          shape,
          reads: { "matter.computer": { id: STUDIO.id, name: STUDIO.name, icon: "desktop" } },
        }),
      ),
    );
    drop = () => socket.end(closeFrame(1001));
  });
  const { life, waiting, step, retries } = steppedLife(1);
  let tries = 0;
  const page = reaching(at, life, () => {
    tries += 1;
    if (tries === 1) return Promise.resolve({ door: at, ticket: "t1" });
    return asleep();
  });
  await until(() => page.states.includes("connected"));
  drop?.();
  // Wait for each retry scheduled while reconnecting (capped at 2 s).
  const reconnectingWaits: number[] = [];
  for (let n = 0; n < 4; n++) {
    await until(() => retries().some(({ ms }) => ms <= 5_000));
    const wait = retries().find(({ ms }) => ms <= 5_000);
    if (!wait) throw new Error("Expected a retry timer");
    reconnectingWaits.push(wait.ms);
    step((ms) => ms === wait.ms);
  }
  expect(reconnectingWaits).toEqual([1000, 2000, 2000, 2000]);
  // Once the reconnecting window expires, backoff resumes the normal 5 s visible cap.
  await until(() => waiting.some(({ ms }) => ms === RECONNECTING_FOR_MS));
  step((ms) => ms === RECONNECTING_FOR_MS);
  await until(() => retries().some(({ ms }) => ms <= 5_000));
  step((ms) => ms <= 5_000);
  await until(() => retries().some(({ ms }) => ms === 5_000));
  expect(retries().some(({ ms }) => ms === 5_000)).toBe(true);
});
