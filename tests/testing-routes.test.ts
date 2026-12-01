import { defineService, publicInterface } from "@matter/sdk";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { servedBy } from "../src/testing/hosted-calls.ts";

const members = { v1: { read: { output: Schema.Int } } };
const CounterA = publicInterface({ provider: "provider-a", name: "counter" }, members);
const CounterB = publicInterface({ provider: "provider-b", name: "counter" }, members);
const Own = defineService("own", { read: { output: Schema.Int } });
const Tools = defineService("tools", { read: { output: Schema.Int } });

const quark = (id: string, ...routes: string[]) => ({
  manifest: { id, services: Object.fromEntries(routes.map((route) => [route, {}])) },
});
const tally = quark("tally", "tally.own");
const a = quark("provider-a", "provider-a.counter@1", "provider-a.tools");
const b = quark("provider-b", "provider-b.counter@1");
const served = (ref: { service: string; provider?: string }, installed = [tally, a, b]) =>
  servedBy(tally as never, installed as never, ref);

test("a contract version's ref reaches its own provider, whichever quark was installed first", () => {
  expect(served(CounterA.v1.read)).toEqual({ quark: "provider-a", route: "provider-a.counter@1" });
  expect(served(CounterB.v1.read)).toEqual({ quark: "provider-b", route: "provider-b.counter@1" });
  expect(served(CounterB.v1.read, [tally, b, a]).quark).toBe("provider-b");
  expect(() => served(CounterB.v1.read, [tally, a])).toThrow(/provider-b isn't in this test/);
});

test("a quark's own service's ref is the quark's under test, or the one beside it that serves it", () => {
  expect(served(Own.read)).toEqual({ quark: "tally", route: "tally.own" });
  expect(served(Tools.read)).toEqual({ quark: "provider-a", route: "provider-a.tools" });
  const also = quark("provider-c", "provider-c.tools");
  expect(() => served(Tools.read, [tally, a, also])).toThrow(/provider-a and provider-c/);
});
