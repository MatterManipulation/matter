import * as Deferred from "effect/Deferred";
import type * as Fiber from "effect/Fiber";
import { describe, expect, it } from "vitest";
import {
  begun,
  idle,
  type Running,
  type Sending,
  type Standing,
  sending,
  stopped,
  type TurnPort,
} from "../src/agent/turns/state.ts";

const port = {} as TurnPort;
const timer = {} as Fiber.Fiber<void>;
const message = {
  kind: "user" as const,
  id: "m1",
  at: 1,
  text: "go",
  delivery: { state: "sending" as const, turn: "t1" },
};
const onItsWay: Sending = {
  _tag: "Sending",
  id: "t1",
  port,
  message,
  halt: Deferred.makeUnsafe<void>(),
};
const running: Running = {
  _tag: "Running",
  id: "t0",
  port,
  message: true,
  work: { _tag: "Working", waits: new Set() },
};

describe("the turn's standing", () => {
  it("a message Stop reached on its way starts as a turn being stopped", () => {
    const stopping = { _tag: "Stopping" as const, timer };
    const now: Standing = { ...idle, turn: { ...onItsWay, stopping } };
    expect(begun(now, "t1", port, false).turn).toMatchObject({
      _tag: "Running",
      id: "t1",
      message: true,
      work: stopping,
    });
  });

  it("never holds two of Matter's messages on their way", () => {
    expect(() => sending({ ...idle, turn: onItsWay }, { ...onItsWay, id: "t2" })).toThrow();
    expect(() => sending({ ...idle, turn: running }, onItsWay)).toThrow();
    expect(sending(idle, onItsWay).turn).toBe(onItsWay);
  });

  it("Stop marks what was steered into the turn it stops, and no other", () => {
    const steer = {
      held: true,
      unread: "waiting" as const,
      stopped: false,
      place: { position: [1] },
    };
    const now: Standing = {
      turn: running,
      steers: new Map([
        ["into", { ...steer, turn: "t0" }],
        ["before", { ...steer, turn: "older" }],
      ]),
    };
    const after = stopped(now, new Map([["t0", timer]]));
    expect(after.turn).toMatchObject({ work: { _tag: "Stopping", timer } });
    expect(after.steers.get("into")?.stopped).toBe(true);
    expect(after.steers.get("before")?.stopped).toBe(false);
  });
});
