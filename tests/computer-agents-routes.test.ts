import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  COMPUTER_ASKED_MAX_BYTES,
  COMPUTER_HELPERS_PATH,
  COMPUTER_TOOL_PATH,
  type ComputerHelpersAsked,
  type ComputerToolAsked,
} from "../src/contract/computer-agents.ts";
import { saysNotPaired } from "../src/contract/computer-paths.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { ComputerAgents } from "../src/server/computer-agents.ts";
import { listenerServices, listeningWith } from "./listener-fixture.ts";

/** Another computer's agents, as the door hands them over: what each call
 * was, and from which device, answered `answer`. */
const recording = (answer: "unpaired" | "outdated" | "answered") => {
  const asked: { device: string; asked: ComputerToolAsked | ComputerHelpersAsked }[] = [];
  const said = (device: { id: string }, value: ComputerToolAsked | ComputerHelpersAsked) =>
    Effect.sync(() => {
      asked.push({ device: device.id, asked: value });
      return answer === "answered" ? { helpers: [] } : answer;
    });
  return {
    asked,
    agents: ComputerAgents.of({
      tool: (device, value) =>
        Effect.map(said(device, value), (got) =>
          typeof got === "string" ? got : { content: [{ type: "text" as const, text: "ok" }] },
        ),
      follow: (device, value) => said(device, value),
    }),
  };
};

const tool = JSON.stringify({ build: "tests", tool: "matter_engines", input: {} });
const follow = JSON.stringify({ build: "tests", helpers: [], waitMs: 0 });

it.live("only a paired session reaches the routes, as the device its session is", () =>
  Effect.gen(function* () {
    const { asked, agents } = recording("answered");
    const { send, device, origin } = yield* listeningWith(undefined, undefined, undefined, agents);
    const post = (path: string, body: string, headers: Record<string, string> = {}) =>
      Effect.promise(() => send("POST", path, headers, body));
    expect((yield* post(COMPUTER_TOOL_PATH, tool)).status).toBe(404);
    expect((yield* post(COMPUTER_HELPERS_PATH, follow)).status).toBe(404);
    expect(asked).toEqual([]);
    const paired = yield* device;
    const asDevice = { cookie: paired.cookie, origin };
    const answered = yield* post(COMPUTER_HELPERS_PATH, follow, asDevice);
    expect(answered.status).toBe(200);
    expect(JSON.parse(answered.body.toString())).toEqual({ helpers: [] });
    expect(asked.map((each) => each.device)).toEqual([paired.device.id]);
  }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "a body over its bound, cut short, not one this release reads, or a tool outside the set changes nothing",
  () =>
    Effect.gen(function* () {
      const { asked, agents } = recording("answered");
      const { send, device, origin } = yield* listeningWith(
        undefined,
        undefined,
        undefined,
        agents,
      );
      const { cookie } = yield* device;
      const post = (path: string, body: string) =>
        Effect.map(
          Effect.promise(() => send("POST", path, { cookie, origin }, body)),
          (answered) => answered.status,
        );
      const over = JSON.stringify({
        build: "tests",
        tool: "matter_engines",
        input: { pad: "x".repeat(COMPUTER_ASKED_MAX_BYTES) },
      });
      expect(yield* post(COMPUTER_TOOL_PATH, over)).toBe(400);
      expect(yield* post(COMPUTER_HELPERS_PATH, follow.slice(0, -4))).toBe(400);
      expect(
        yield* post(
          COMPUTER_TOOL_PATH,
          JSON.stringify({ build: "tests", tool: "matter_computer_add", input: {} }),
        ),
      ).toBe(400);
      expect(
        yield* post(
          COMPUTER_HELPERS_PATH,
          JSON.stringify({ build: "tests", helpers: [], waitMs: 60_000 }),
        ),
      ).toBe(400);
      expect(asked).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "another build answers 409, and an asker unpaired meanwhile Matter's own not-paired 404",
  () =>
    Effect.gen(function* () {
      for (const [answer, status] of [
        ["outdated", 409],
        ["unpaired", 404],
      ] as const) {
        const { agents } = recording(answer);
        const { send, device, origin } = yield* listeningWith(
          undefined,
          undefined,
          undefined,
          agents,
        );
        const { cookie } = yield* device;
        const answered = yield* Effect.promise(() =>
          send("POST", COMPUTER_TOOL_PATH, { cookie, origin }, tool),
        );
        expect(answered.status).toBe(status);
        expect(saysNotPaired(answered.headers)).toBe(answer === "unpaired");
      }
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "a call from another build answers 409 before its other fields are read, so its asker reads that it needs an update",
  () =>
    Effect.gen(function* () {
      const { asked, agents } = recording("answered");
      const { send, device, origin } = yield* listeningWith(
        undefined,
        undefined,
        undefined,
        agents,
      );
      const post = (path: string, body: string, headers: Record<string, string> = {}) =>
        Effect.map(
          Effect.promise(() => send("POST", path, headers, body)),
          (answered) => answered.status,
        );
      // A field this build doesn't read, as a newer build's task read may carry.
      const newer = JSON.stringify({
        build: "newer",
        tool: MATTER_TOOLS.task,
        input: { task: "t1" },
        waitMs: 1_000,
        since: 3,
      });
      const followed = JSON.stringify({ build: "newer", helpers: [], waitMs: 0, more: true });
      // Its session first: an unpaired asker hears only that.
      expect(yield* post(COMPUTER_TOOL_PATH, newer)).toBe(404);
      const { cookie } = yield* device;
      expect(yield* post(COMPUTER_TOOL_PATH, newer, { cookie, origin })).toBe(409);
      expect(yield* post(COMPUTER_HELPERS_PATH, followed, { cookie, origin })).toBe(409);
      // This build's own unreadable body is still refused as one.
      expect(
        yield* post(
          COMPUTER_TOOL_PATH,
          JSON.stringify({ build: "tests", tool: MATTER_TOOLS.task, input: {}, since: 3 }),
          { cookie, origin },
        ),
      ).toBe(400);
      expect(asked).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);

it.live(
  "with Remote access off the routes answer 503, as a computer away; turned off during a call, it is no Unpair",
  () =>
    Effect.gen(function* () {
      const seen: boolean[] = [];
      const turn: { off?: Effect.Effect<unknown> } = {};
      const agents = ComputerAgents.of({
        tool: (_device, _asked, still) =>
          Effect.gen(function* () {
            yield* turn.off ?? Effect.void;
            seen.push(yield* still);
            return { content: [{ type: "text" as const, text: "ok" }] };
          }),
        follow: () => Effect.succeed({ helpers: [] }),
      });
      const { send, device, origin, devices } = yield* listeningWith(
        undefined,
        undefined,
        undefined,
        agents,
      );
      const { cookie } = yield* device;
      const post = (path: string, body: string) =>
        Effect.map(
          Effect.promise(() => send("POST", path, { cookie, origin }, body)),
          (answered) => answered.status,
        );
      turn.off = Effect.orDie(devices.serve(false));
      expect(yield* post(COMPUTER_TOOL_PATH, tool)).toBe(503);
      // Still paired as it ran, as Unpair would not have it.
      expect(seen).toEqual([true]);
      expect(yield* post(COMPUTER_TOOL_PATH, tool)).toBe(503);
      expect(yield* post(COMPUTER_HELPERS_PATH, follow)).toBe(503);
      expect(seen).toEqual([true]);
    }).pipe(Effect.scoped, Effect.provide(listenerServices)),
);
