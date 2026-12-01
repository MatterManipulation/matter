// An answer the page sends to another computer over a real socket at
// 127.0.0.1, which closes with the answer on its way: the page's request
// fails as one whose outcome is unknown, and that stays known by computer and
// request (`sendAnswer`), for whichever card draws the request next. Nothing
// sends it again. (The card itself is `lost-answers-ui.test.tsx`: jsdom's
// socket can't hold this door, so the card meets the same failure there.)
import * as Effect from "effect/Effect";
import { afterEach, expect, onTestFinished, test } from "vitest";
import type { AgentBridge } from "../src/agent/bridge.ts";
import type { Connections } from "../src/door/connections.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { deviceOf, type ReachingDevice } from "../src/renderer/bridges.ts";
import type { Connection } from "../src/renderer/connections.ts";
import { type ReachLife, reach } from "../src/renderer/reach.ts";
import type { DesktopBridge } from "../src/sdk/desktop.ts";
import { forgetLostAnswers, lostAnswer, sendAnswer } from "../src/ui/conversation/lost-answers.ts";
import { COMPUTER_DIDNT_ANSWER } from "../src/ui/conversation/unknown-outcome.ts";
import type { ShownAsk } from "../src/ui/frame.tsx";
import { desktopBridge } from "./bridge-fixture.ts";
import { served } from "./served-door.ts";

const STUDIO = {
  id: "00000000-0000-4000-8000-0000000000aa",
  name: "studio",
  icon: "desktop" as const,
};
/** Where the page sends the Studio's answers. */
const TO_STUDIO = { computer: STUDIO.id, name: STUDIO.name };
const BUILDER = {
  kind: "quark",
  installation: "board-studio",
  key: "builder",
  record: "a".repeat(32),
} as const;

/** A page's life that waits for nothing by itself: no probe runs out, no try comes again. */
const stillLife: ReachLife = {
  after: () => () => {},
  shows: () => true,
  focused: () => true,
  onPresence: () => () => {},
  onNetwork: () => () => {},
  random: () => 0,
};

afterEach(forgetLostAnswers);

/** The Studio's door on loopback, reached as the page reaches another
 * computer: each answer arrives (`arrived`) and is never replied to. */
async function theStudio() {
  const arrived: string[] = [];
  const door = makeDoor<Connections>(() => {});
  door.read("matter.computer", Effect.succeed(STUDIO));
  door.answer("matter.presence", () => Effect.void);
  const takes = (channel: string) => () =>
    Effect.sync(() => void arrived.push(channel)).pipe(Effect.andThen(Effect.never));
  door.answer("matter.confirmations.resolve", takes("resolve"));
  door.answer("matterAgent.act", takes("act"));
  const studio = await served(door);
  const own = deviceOf(desktopBridge(), undefined);
  if (own.computers.kind === "none") throw new Error("This device reaches no computer");
  const device: ReachingDevice = {
    ...own,
    computers: {
      ...own.computers,
      ticket: async () => {
        const given = studio.start();
        if (given.kind !== "app") throw new Error("Not an app's start");
        return { door: given.door, ticket: given.ticket };
      },
    },
  };
  const connection = await new Promise<Connection>((connected) => {
    const { stop } = reach(
      { ...STUDIO, origin: "https://studio.example.ts.net:4000" },
      device,
      "this-build",
      { state: () => {}, connection: (now) => now && connected(now), trying: () => {} },
      stillLife,
    );
    onTestFinished(stop);
  });
  /** Until the door has taken an answer. */
  const taken = async () => {
    while (arrived.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  };
  return { connection, arrived, taken, close: studio.close };
}

/** `send` to the Studio over its socket, which closes once the answer is there. */
async function lostOnTheWay(
  ask: ShownAsk,
  sent: Parameters<typeof sendAnswer>[2],
  send: (bridges: { matter: DesktopBridge; agent: AgentBridge }) => Promise<{ ok: boolean }>,
) {
  const studio = await theStudio();
  const { matter, agent } = studio.connection;
  if (!agent) throw new Error("The Studio's connection has no agents");
  const answered = sendAnswer(TO_STUDIO, ask, sent, () => send({ matter, agent }));
  // Taken by the door, or refused before it: the door's refusal ends the wait.
  await Promise.race([studio.taken(), answered]);
  expect(studio.arrived).toHaveLength(1);
  await studio.close();
  return { result: await answered, arrived: studio.arrived };
}

test("a confirmation's answer the socket closes on is kept as sent, its outcome unknown, and sent once", async () => {
  const ask = { kind: "confirmation", id: "deploy" } as const;
  const resolution = { id: "deploy", decision: "confirmed" } as const;
  const { result, arrived } = await lostOnTheWay(
    ask,
    { kind: "confirmation", resolution },
    ({ matter }) => matter.confirmations.resolve(resolution),
  );
  expect(result).toMatchObject({ ok: false, problem: { code: COMPUTER_DIDNT_ANSWER } });
  expect(lostAnswer(STUDIO.id, ask)).toEqual({
    sent: { kind: "confirmation", resolution },
    name: "studio",
  });
  // Another computer's request of the same ID is its own.
  expect(lostAnswer("another", ask)).toBeUndefined();
  expect(arrived).toEqual(["resolve"]);
});

test("an approval's answer the socket closes on is kept as sent, its outcome unknown, and sent once", async () => {
  const ask = { owner: BUILDER, kind: "approval", id: "run" } as const;
  const { result, arrived } = await lostOnTheWay(
    ask,
    { kind: "approval", option: "yes" },
    ({ agent }) => agent.act(BUILDER, { op: "answer", approval: "run", option: "yes" }),
  );
  expect(result).toMatchObject({ ok: false, problem: { code: COMPUTER_DIDNT_ANSWER } });
  expect(lostAnswer(STUDIO.id, ask)?.sent).toEqual({ kind: "approval", option: "yes" });
  expect(arrived).toEqual(["act"]);
});

test("a question's answer the socket closes on is kept as sent, its outcome unknown, and sent once", async () => {
  const ask = { owner: BUILDER, kind: "question", id: "store" } as const;
  const reply = { action: "accept", content: { store: "pg" } } as const;
  const { result, arrived } = await lostOnTheWay(ask, { kind: "question", reply }, ({ agent }) =>
    agent.act(BUILDER, { op: "reply", question: "store", reply }),
  );
  expect(result).toMatchObject({ ok: false, problem: { code: COMPUTER_DIDNT_ANSWER } });
  expect(lostAnswer(STUDIO.id, ask)?.sent).toEqual({ kind: "question", reply });
  expect(arrived).toEqual(["act"]);
});

test("an answer sent again at the person's press clears what was kept, and one refused for sure keeps nothing", async () => {
  const ask = { kind: "confirmation", id: "deploy" } as const;
  const sent = {
    kind: "confirmation",
    resolution: { id: "deploy", decision: "confirmed" },
  } as const;
  await sendAnswer(TO_STUDIO, ask, sent, async () => ({
    ok: false,
    problem: { code: COMPUTER_DIDNT_ANSWER, message: "studio didn't answer." },
  }));
  expect(lostAnswer(STUDIO.id, ask)).toBeDefined();
  await sendAnswer(TO_STUDIO, ask, sent, async () => ({
    ok: false,
    problem: { code: "REQUEST_ENDED", message: "It ended." },
  }));
  expect(lostAnswer(STUDIO.id, ask)).toBeUndefined();
});
