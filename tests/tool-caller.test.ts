import * as Effect from "effect/Effect";
import { describe, expect, it } from "vitest";
import { reachableAt } from "../src/quark-host/agent-address.ts";
import {
  type Caller,
  MATTER_AGENT,
  outsideCaller,
  quarkCaller,
  requestCallerFor as requestCallerOf,
  toolCallerFor as toolCallerOf,
} from "../src/quark-host/callers.ts";

/** Who called, as a promise, as the tests read it. */
const toolCallerFor = (caller: Caller, installation: string, describe: typeof describeAgent) =>
  Effect.runPromise(toolCallerOf(caller, installation, describe));
const requestCallerFor = (caller: Caller, describe: typeof describeAgent) =>
  Effect.runPromise(requestCallerOf(caller, describe));
const record = "ab".repeat(16);
const describeAgent = () =>
  Effect.succeed({ record, quark: { id: "projects", title: "Projects" }, name: "Builder" });

describe("who called a quark's tool", () => {
  it("names the quark's own agent by key, others it can reach by address, and an outside one by kind", async () => {
    expect(
      await toolCallerFor(
        quarkCaller({ installation: "inst-a", key: "c1-builder" }, record),
        "inst-a",
        describeAgent,
      ),
    ).toEqual({ kind: "own-agent", key: "c1-builder" });
    const other = await toolCallerFor(
      quarkCaller({ installation: "inst-b", key: "c1-builder" }, record),
      "inst-a",
      describeAgent,
    );
    expect(other).toMatchObject({
      kind: "agent",
      quark: { id: "projects", title: "Projects" },
      name: "Builder",
    });
    const matter = await toolCallerFor(MATTER_AGENT, "inst-a", describeAgent);
    expect(await toolCallerFor(outsideCaller("s1"), "inst-a", describeAgent)).toEqual({
      kind: "outside",
      session: "s1",
    });
    // The address brings Matter back to the agent that called, in that life of its record.
    if (other.kind !== "agent" || matter.kind !== "matter-agent") throw new Error("unreachable");
    expect(reachableAt(other.address)).toEqual({
      kind: "quark",
      installation: "inst-b",
      key: "c1-builder",
      record,
    });
    expect(reachableAt(matter.address)).toEqual({ kind: "matter" });
    expect(() => reachableAt(`matter-branch:${"b".repeat(32)}`)).toThrow();
  });

  it("names the agent behind a request for the person: a quark's own agents by name too, in the life of the conversation that asked", async () => {
    expect(await requestCallerFor(MATTER_AGENT, describeAgent)).toEqual({ kind: "matter-agent" });
    expect(await requestCallerFor(outsideCaller("s1"), describeAgent)).toEqual({ kind: "outside" });
    expect(
      await requestCallerFor(
        quarkCaller({ installation: "inst-a", key: "c1-builder" }, record),
        describeAgent,
      ),
    ).toEqual({
      kind: "quark-agent",
      quark: "Projects",
      name: "Builder",
      conversation: { kind: "quark", installation: "inst-a", key: "c1-builder", record },
    });
  });

  it("names no one for a life that is gone: an agent made again under the key is another, and the call fails", async () => {
    const gone = quarkCaller({ installation: "inst-b", key: "c1-builder" }, "cd".repeat(16));
    const isGone = expect.objectContaining({ code: "AGENT_GONE" });
    await expect(toolCallerFor(gone, "inst-a", describeAgent)).rejects.toEqual(isGone);
    await expect(requestCallerFor(gone, describeAgent)).rejects.toEqual(isGone);
    // Its own quark hears its key, which names whichever life the quark holds now.
    expect(await toolCallerFor(gone, "inst-b", describeAgent)).toEqual({
      kind: "own-agent",
      key: "c1-builder",
    });
  });

  it.each([
    "",
    "outside",
    "quark-agent:inst-b",
    "quark-agent:inst-b/c1-builder",
    `quark-agent:inst-b/c1-builder/${"ab".repeat(16)}/more`,
    `quark-agent:../c1-builder/${"ab".repeat(16)}`,
    `quark-agent:inst-b/Not A Key/${"ab".repeat(16)}`,
    "quark-agent:inst-b/c1-builder/not-a-record",
  ])("refuses %j, which Matter never gave", (address) => {
    expect(() => reachableAt(address)).toThrow(expect.objectContaining({ code: "INVALID_INPUT" }));
  });
});
