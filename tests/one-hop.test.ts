import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { type Caller, requestCallerFor } from "../src/quark-host/callers.ts";
import { takesOn } from "../src/quark-host/matter-tools.ts";
import { hopRefused } from "../src/quark-host/one-hop.ts";
import { agentWords } from "../src/sdk/agent-stamp.ts";
import { agentFrom, MATTER_REQUESTER, requestedBy } from "../src/sdk/confirmations.ts";

const DEVICE = "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60";
const TREE = "a".repeat(32);
const throughDoor: Caller = { kind: "computer", device: DEVICE, name: "Matter on studio" };
const inATree: Caller = {
  kind: "agent",
  conversation: {
    kind: "helper",
    parent: { kind: "computer", device: DEVICE, tree: TREE },
    helper: TREE,
  },
  from: "Matter on studio",
};
const here: Caller = { kind: "agent", conversation: { kind: "matter" } };

it("a call from another computer, through the door or from a tree it started, reaches no other computer", () => {
  for (const caller of [throughDoor, inATree]) {
    for (const tool of [
      "matter_computers",
      "matter_computer_add",
      "matter_computer_remove",
      "matter_computer_update",
    ])
      expect(hopRefused(caller, tool)?.code).toBe("COMPUTER_ONE_HOP");
    expect(hopRefused(caller, "matter_subagent_start")).toBeUndefined();
  }
  // A tool's own `on` that names no computer is no hop: such a helper turns Remote access off.
  for (const caller of [throughDoor, inATree])
    expect(hopRefused(caller, "matter_remote_access_set")).toBeUndefined();
  // This computer's own agents reach the computers it added.
  expect(hopRefused(here, "matter_computer_add")).toBeUndefined();
});

it("a tool that takes a computer by the shared field is refused from another computer only when the call names one", () => {
  for (const caller of [throughDoor, inATree]) {
    for (const tool of [
      "matter_subagent_start",
      "matter_engines",
      "matter_quarks",
      "matter_quark_operations",
      "matter_quark_call",
      "matter_quark_install",
      "matter_quark_install_folder",
      "matter_screenshot",
    ]) {
      expect(hopRefused(caller, tool, { on: "Mac" }, takesOn)?.code).toBe("COMPUTER_ONE_HOP");
      expect(hopRefused(caller, tool, { engine: "codex" }, takesOn)).toBeUndefined();
    }
    // Its key's name is no declaration: Remote access's own on names no computer.
    expect(hopRefused(caller, "matter_remote_access_set", { on: true }, takesOn)).toBeUndefined();
  }
  expect(hopRefused(here, "matter_subagent_start", { on: "Mac" }, takesOn)).toBeUndefined();
});

it.effect("a card names an agent of another computer by its device's name, whole", () =>
  Effect.gen(function* () {
    const describe = () => Effect.die(new Error("No quark agent is asked"));
    for (const caller of [throughDoor, inATree]) {
      const asker = yield* requestCallerFor(caller, describe);
      expect(asker).toEqual({ kind: "computer", name: "Matter on studio", device: DEVICE });
      expect(
        requestedBy({
          requester: { id: "code", title: "Code", installation: "code-1" },
          caller: asker,
        }),
      ).toBe("Code, for an agent from Matter on studio");
      expect(requestedBy({ requester: MATTER_REQUESTER, caller: asker })).toBe(
        "Matter, for an agent from Matter on studio",
      );
    }
  }),
);

it("an agent of another computer is named one way: a card plainly, an agent's line quoted as every name is", () => {
  expect(agentWords({ kind: "computer", name: "Matter on studio" })).toBe(
    `an agent from ${'"Matter on studio"'}`,
  );
  expect(
    requestedBy({
      requester: MATTER_REQUESTER,
      caller: { kind: "computer", name: "Matter on studio", device: DEVICE },
    }),
  ).toBe(`Matter, for ${agentFrom("Matter on studio")}`);
});
